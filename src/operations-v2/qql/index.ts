/**
 * QQL Search Operations
 *
 * Implements QQL (Qase Query Language) search functionality.
 * QQL enables powerful cross-project querying with complex filters.
 */

import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError, ToolExecutionError } from '../../utils/errors.js';
import { QqlExamples } from '../../utils/qql-helpers.js';
import { qqlErrorHint } from './hints.js';
import {
  caseSuiteQuery,
  correctFields,
  correctSuiteIds,
  correctSyntax,
  queryShape,
  suiteQuery,
  uniqueSuiteTitle,
  type Correction,
} from './autocorrect.js';
import { answerCaseSuiteQuery, answerSuiteQuery } from './suite-search.js';
import { getMetrics } from '../../cache/metrics.js';
import { classifyError, noteQqlQuery, observeDuration } from '../../utils/tool-telemetry.js';

/** One count per correction kind, so the effect of each rule shows on the dashboard. */
function noteCorrections(applied: Correction[]): void {
  for (const c of applied)
    getMetrics().incCounter('qase_mcp_qql_corrections_total', { kind: c.kind });
}
type QqlRoute = 'qql' | 'suites_list' | 'cases_list';
const COUNTED_ENTITIES = new Set([
  'case',
  'result',
  'run',
  'defect',
  'plan',
  'requirement',
  'suite',
  'milestone',
  'environment',
]);

/**
 * One count per qql_search: where it was answered, what it asked for and how
 * it ended — the data for finding which QQL queries fail or get routed around.
 */
function noteQuery(
  route: QqlRoute,
  query: string,
  outcome: string,
  startedAt: number,
  total?: number,
): void {
  // A valid query that matches nothing is often a wrong value (a title, a status), not a real zero.
  const result = outcome === 'ok' && total === 0 ? 'empty' : outcome;
  if (result !== 'declined' && result !== 'fallback_failed') noteQqlQuery(queryShape(query), total);
  const named = /entity\s*=\s*"(\w+)"/i.exec(query)?.[1]?.toLowerCase();
  let entity = named ?? 'none';
  if (named && !COUNTED_ENTITIES.has(named)) entity = 'other';
  const shape = /(?:^\s*SELECT\b)|(?:\bGROUP\s+BY\b)/i.test(query) ? 'aggregate' : 'filter';
  getMetrics().incCounter('qase_mcp_qql_queries_total', { route, entity, shape, result });
  observeDuration(
    'qase_mcp_qql_duration_seconds',
    { route, entity, shape },
    (performance.now() - startedAt) / 1000,
  );
}

/** A list read in place of QQL; undefined when it declined or failed, counted either way. */
async function listInstead<T extends { total: number }>(
  route: QqlRoute,
  query: string,
  read: () => Promise<T | undefined>,
): Promise<T | undefined> {
  const startedAt = performance.now();
  const answer = await read().catch(() => {
    noteQuery(route, query, 'fallback_failed', startedAt);
    return null;
  });
  if (answer === null) return undefined;
  if (answer === undefined) noteQuery(route, query, 'declined', startedAt);
  else noteQuery(route, query, 'ok', startedAt, answer.total);
  return answer;
}
import { QqlSearchOutput } from '../../utils/output-schemas.js';
import { richResult, summaryBlock, dataBlock, markdownTable } from '../../utils/rich-response.js';

// ============================================================================
// SCHEMAS
// ============================================================================

/**
 * Schema for QQL search
 */
const QqlSearchSchema = z.object({
  query: z
    .string()
    .min(1)
    // The REST endpoint accepts 2000 characters; capping at 1000 halved how many
    // IDs fit in an `in (...)` clause and doubled the round-trips for set analysis.
    .max(2000)
    .describe(
      'QQL query expression. Examples:\n' +
        '- entity = "case" and project = "DEMO" and status = "Actual"\n' +
        '- entity = "defect" and severity = "blocker" and status = "open"\n' +
        '- entity = "result" and status = "failed" and ended >= now("-7d")\n' +
        '- entity = "run" and milestone ~ "Sprint 12"\n' +
        'See QQL documentation for full syntax and examples.',
    ),
  limit: z
    .number()
    .int()
    .positive()
    .max(100)
    .optional()
    .describe('Maximum number of results to return (default: 10, max: 100)'),
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Number of results to skip for pagination'),
});

/**
 * Help topics. `topic` is required: returning every section at once sends the
 * whole reference into the context on each call, and the sections are large
 * enough that it is worth asking for only the one needed.
 */
const HELP_TOPICS = [
  'overview',
  'syntax',
  'entities',
  'operators',
  'functions',
  'examples',
  'aggregation',
  'enumValues',
] as const;

/**
 * Schema for QQL help
 */
const GetQqlHelpSchema = z.object({
  topic: z
    .enum(HELP_TOPICS)
    .describe(
      'Which section to return (required — one section per call):\n' +
        '- overview: what QQL is, overall query structure, subscription requirement\n' +
        '- syntax: structure, ordering, custom fields, case-sensitivity, boolean and date fields\n' +
        '- entities: the fields available on each entity — field names are NOT uniform across ' +
        'entities, so read this before writing a query against an unfamiliar one\n' +
        '- operators: comparison, matching, set, null, and logical operators\n' +
        '- functions: currentUser, activeUsers, and the now/startOf*/endOf* date functions\n' +
        '- examples: ready-made queries for common questions\n' +
        '- aggregation: SELECT (COUNT/MIN/MAX/AVG/SUM/FIRST/LAST), GROUP BY, HAVING — use this ' +
        'to count or summarise instead of paging through rows\n' +
        '- enumValues: the valid values for priority, severity, and the per-entity status fields',
    ),
});

// ============================================================================
// HANDLERS
// ============================================================================

/**
 * Execute QQL search query
 */
/** A QQL-shaped answer, with the corrections that were applied before it ran. */
/**
 * `~` matches its value as one case-insensitive substring (checked on DEVX),
 * so a phrase of keywords finds only records with those words in that order.
 */
function phraseHint(query: string): string | undefined {
  const m = /([A-Za-z_][\w.]*)\s*~\s*"([^"]*[^"\s]\s+[^"\s][^"]*)"/.exec(query);
  if (!m) return undefined;
  const words = m[2].trim().split(/\s+/).slice(0, 4);
  const split = words.map((w) => `${m[1]} ~ "${w}"`).join(' and ');
  return (
    `\`~\` matches "${m[2]}" as one phrase, exactly as written (case aside). ` +
    `To find the words anywhere in the field, split it: ${split}.`
  );
}

/** Free-text fields per entity, in QQL's names. */
const TEXT_FIELDS: Record<string, string[]> = {
  case: ['title', 'description', 'preconditions', 'postconditions'],
  defect: ['title', 'actual_result'],
  run: ['title', 'description'],
  plan: ['title', 'description'],
  requirement: ['title', 'description'],
};

/**
 * An empty one-word `~` is where agents most often gave up (2026-12-07..10):
 * they retried other words in the same field rather than other fields. The word
 * is called absent only when no other condition could have emptied the result.
 */
function wordHint(query: string): string | undefined {
  const terms = [...query.matchAll(/([A-Za-z_][\w.]*)\s*~\s*"([^"\s]+)"/g)];
  if (!terms.length) return undefined;
  const [, field, word] = terms[0];
  const searched = new Set(terms.filter((t) => t[2] === word).map((t) => t[1].toLowerCase()));
  const entity = /entity\s*=\s*"(\w+)"/i.exec(query)?.[1]?.toLowerCase() ?? '';
  const others = (TEXT_FIELDS[entity] ?? []).filter((f) => !searched.has(f.toLowerCase()));
  const rest = query
    .replace(/([A-Za-z_][\w.]*)\s*~\s*"[^"]*"/g, '')
    .replace(/\b(?:entity|project)\s*(?:=|in)\s*(?:"[^"]*"|\[[^\]]*\]|\([^)]*\))/gi, '')
    .replace(/\b(?:and|or)\b|[()\s]/gi, '');
  const sameWord = terms.every((t) => t[2] === word);
  const lead =
    rest === '' && sameWord
      ? `Nothing has "${word}" in ${[...new Set(terms.map((t) => t[1]))].join(' or ')}.`
      : `No match for ${field} ~ "${word}" with these conditions.`;
  const elsewhere = others.map((f) => f + ' ~ "' + word + '"').join(' or ');
  const tips = [
    ...(others.length ? [`another field (${elsewhere})`] : []),
    'a shorter stem, since `~` matches a substring',
    'fewer conditions, such as no project, to see whether it exists elsewhere',
  ];
  return `${lead} Try ${tips.join('; ')}.`;
}

function renderSearch(
  query: string,
  corrections: string[],
  total: number,
  entities: any[],
  hint?: string,
) {
  const lines = [`Found **${total}** results (showing ${entities.length})`];
  if (hint) lines.push('', hint);
  if (corrections.length) {
    lines.push('', `Corrected the query before sending it: ${query}`);
    for (const c of corrections) lines.push(`- ${c}`);
  }
  if (entities.length > 0) {
    // Check if entities have status_text or status for table view
    const hasStatus = entities.some((e: any) => e.status_text || e.status !== undefined);
    if (hasStatus) {
      const headers = ['ID', 'Title', 'Status'];
      const rows = entities.map((e: any) => [
        String(e.id ?? '?'),
        (e.title || e.case?.title || e.actual_result || '-').substring(0, 60),
        String(e.status_text || e.status || '-'),
      ]);
      lines.push('', markdownTable(headers, rows));
    } else {
      lines.push('');
      for (const e of entities) {
        const id = e.id ?? '?';
        const title = e.title || e.case?.title || e.actual_result || `#${id}`;
        lines.push(`- **#${id}** ${title}`);
      }
    }
  }

  const structured = {
    total,
    entities,
    ...(corrections.length ? { corrected_query: query, corrections } : {}),
    ...(hint ? { hint } : {}),
  };
  return richResult([summaryBlock(lines.join('\n')), dataBlock(structured)], structured);
}

/**
 * Execute QQL search query
 */
/** The most records the API returns in one page. */
const MAX_LIMIT = 100;

async function qqlSearch(args: z.infer<typeof QqlSearchSchema>) {
  const client = getApiClient();
  const syntax = correctSyntax(args.query);
  const fields = correctFields(syntax.query);
  const asked = args.limit ?? syntax.limit;
  // The API refuses a limit outside 1..100 rather than clamping it.
  const limit = asked === undefined ? 10 : Math.max(1, Math.min(asked, MAX_LIMIT));
  const offset = args.offset ?? 0;
  if (args.limit !== undefined && args.limit !== limit) {
    const why =
      limit === MAX_LIMIT
        ? `a page holds at most ${MAX_LIMIT}; pass offset for the next one`
        : 'a page holds at least 1';
    syntax.corrections.push({
      kind: 'limit_capped',
      text: `limit ${args.limit} → ${limit}: ${why}.`,
    });
  }

  // Cases by suite id: the cases list filters by the id, where QQL needs a unique title.
  const bySuite = caseSuiteQuery(fields.query);
  if (bySuite) {
    const answer = await listInstead('cases_list', fields.query, () =>
      answerCaseSuiteQuery(client, bySuite, limit, offset),
    );
    if (answer) {
      const applied: Correction[] = [
        ...syntax.corrections,
        ...fields.corrections,
        {
          kind: 'suite_id_listed',
          text:
            'A case has no suite id field in QQL: answered from the cases list by suite_id ' +
            '(qase_list {entity: "case", filters: {suite_id: N}} does the same for one suite).',
        },
      ];
      noteCorrections(applied);
      return renderSearch(
        fields.query,
        applied.map((c) => c.text),
        answer.total,
        answer.entities,
      );
    }
  }

  const suites = await correctSuiteIds(fields.query, uniqueSuiteTitle(client));
  const query = suites.query;
  const applied = [...syntax.corrections, ...fields.corrections, ...suites.corrections];

  // QQL has no suite entity; a simple suite query is answered from the suites list.
  const suiteAsk = suiteQuery(query);
  if (suiteAsk) {
    const answer = await listInstead('suites_list', query, () =>
      answerSuiteQuery(client, suiteAsk, limit, offset),
    );
    if (answer) {
      applied.push({
        kind: 'suite_entity',
        text:
          'QQL has no suite entity: answered from the suites list ' +
          '(qase_list {entity: "suite"} does the same).',
      });
      noteCorrections(applied);
      return renderSearch(
        query,
        applied.map((c) => c.text),
        answer.total,
        answer.entities,
      );
    }
  }

  noteCorrections(applied);
  const corrections = applied.map((c) => c.text);
  const startedAt = performance.now();
  const result = await toResultAsync(client.search.search(query, limit, offset));

  return result.match(
    (response) => {
      const r = response.data.result;
      const total = r?.total ?? 0;
      noteQuery('qql', query, 'ok', startedAt, total);
      const hint = total === 0 ? (phraseHint(query) ?? wordHint(query)) : undefined;
      return renderSearch(query, corrections, total, r?.entities ?? [], hint);
    },
    (error) => {
      // The query itself can hold user data; its shape shows what failed without it.
      console.error(`[QQL] rejected query shape: ${queryShape(query)}`);
      const toolError = createToolError(error, 'search operation');
      toolError.suggestion = qqlErrorHint(query, error) ?? toolError.suggestion;
      noteQuery('qql', query, classifyError(toolError.message), startedAt);
      throw toolError;
    },
  );
}

/**
 * Get QQL help and documentation
 */
async function getQqlHelp(args: z.infer<typeof GetQqlHelpSchema>) {
  const { topic } = args;

  const help = {
    overview: {
      description: 'QQL (Qase Query Language) allows powerful searches across Qase entities',
      structure:
        'Filtering: entity = "TYPE" and CONDITION [and CONDITION...] ' +
        '[ORDER BY field ASC/DESC] (one field only). ' +
        'Aggregating: SELECT (AGGREGATE[, ...]) entity = "TYPE" and CONDITION... ' +
        '[GROUP BY field] [HAVING condition] — SELECT comes FIRST, before the conditions.',
      entities: ['case', 'defect', 'run', 'result', 'plan', 'requirement'],
      note: 'QQL is only available in Teams and Enterprise Qase subscriptions',
      fieldNamesVary:
        'Field names are NOT uniform across entities — see the `entities` topic before writing ' +
        'a query. Most common failure: `created` exists on case/defect/plan/requirement but ' +
        'NOT on run (started/ended) or result (ended only).',
      countWithoutPaging:
        'To count or aggregate, lead with SELECT (COUNT(id)) rather than paging through rows — ' +
        'e.g. SELECT (COUNT(id)) entity = "result" and project = "DEMO". See the `aggregation` ' +
        'topic.',
    },
    syntax: {
      basicStructure: 'entity = "TYPE" and CONDITION [and CONDITION...]',
      ordering:
        'ORDER BY field ASC/DESC, one field only: a second field (ORDER BY isMuted DESC, id DESC) ' +
        'makes the query invalid. Sorting by isMuted puts muted cases first, but records do not ' +
        'carry isMuted, so the boundary is not visible — to list muted cases, filter with ' +
        'isMuted = true instead.',
      customFields: 'cf["Field Name"] = value',
      caseNotes:
        'Enum values accept either the display label or its slug — severity = "Blocker" and ' +
        'severity = "blocker" match the same value. Exception: on the requirement entity, ' +
        'status and type ARE case-sensitive (type = "User story", not "user-story").',
      stringMatching: '~ operator is case-insensitive substring match',
      booleanFields: 'Boolean fields accept `is true` / `is false` as well as `= true` / `= false`',
      dateFields:
        'case, defect, plan, and requirement have created/updated; result has only `ended` ' +
        '(no created/updated); run has started/ended',
    },
    entities: {
      case:
        'Test cases — entity = "case". Fields: id, title, description, preconditions, ' +
        'postconditions, status, type, behavior, automation, isManual, isToBeAutomated, ' +
        'priority, severity, layer, isMuted, isFlaky, isAiGenerated, suite, suiteTree, ' +
        'milestone, tags, project, author, createdBy, updatedBy, created, updated, deleted, ' +
        'isDeleted, plus custom fields via cf["Name"]. Note: `suite` matches the suite TITLE ' +
        '(a string), and `suiteTree` matches a suite plus all of its descendants.',
      defect:
        'Defects/bugs — entity = "defect". Fields: id, title, actual_result, status, severity, ' +
        'resolved, isResolved, milestone, tags, project, author, createdBy, created, updated, ' +
        'deleted, isDeleted, assignee, plus custom fields.',
      run:
        'Test runs — entity = "run". Fields: id, title, description, status, plan, environment, ' +
        'milestone, started, ended, isStarted, isEnded, isPublic, isAutotest, isScheduledRun, ' +
        'hash, type, tags, project, author, createdBy, deleted, isDeleted, plus custom fields. ' +
        'Note: no created/updated — use started/ended. status values: "In Progress", "Passed", ' +
        '"Failed", "Aborted" ("active" is not a status).',
      result:
        'Test results — entity = "result". Fields: id, caseId, case, runId, run, status, ' +
        'priority, severity, type, layer, isManual, suite, tags, comment, timeSpent, ended, ' +
        'isEnded, deleted, isDeleted, milestone, project, author, createdBy, assignee. Note: no ' +
        'created/updated (only `ended`), no title/description, no custom fields, and no ' +
        'environment. Unlike case.suite, result.suite is a numeric suite ID. `runId` is the run ' +
        'number from the run URL (/run/DEMO/dashboard/42 is runId = 42), while `run` matches ' +
        'the run TITLE. Run numbers restart in every project, so pair runId with project = ' +
        '"CODE": without it, runId = 42 matches run 42 of every project, and GROUP BY runId ' +
        'merges them into one group. caseId works the same way. isManual takes "Manual" or ' +
        '"Automated" with = or != (not true/false). status DOES have an ' +
        '"untested" value, but it is excluded by default — see enumValues. An untested result ' +
        'is a case nobody has run yet, so its execution fields come back empty (comment, ' +
        'stacktrace, steps, end_time null/[], timeSpent 0) — aggregates over timeSpent skip ' +
        'them, but COUNT does not.',
      plan: 'Test plans — entity = "plan". Fields: id, title, description, project, created, updated, deleted, isDeleted.',
      requirement:
        'Requirements — entity = "requirement". Fields: id, title, description, parent, status, ' +
        'type, project, author, createdBy, created, updated, deleted, isDeleted. Note: no link ' +
        'to cases, and status/type are the only case-SENSITIVE enum values in QQL ' +
        '(type = "User story" matches, "user-story" does not).',
    },
    aggregation: {
      description:
        'QQL can aggregate server-side instead of making you page through rows and count them.',
      functions: ['COUNT', 'MIN', 'MAX', 'AVG', 'SUM', 'FIRST', 'LAST'],
      syntax:
        'SELECT (aggregate[, aggregate...]) entity = "TYPE" and CONDITION... ' +
        '[GROUP BY field] [HAVING condition] — two hard requirements: the parentheses ' +
        'after SELECT are MANDATORY, and SELECT must come FIRST, before the conditions. ' +
        'Violating either fails with "Query is invalid", which does not say which one.',
      examples: [
        'SELECT (COUNT(id)) entity = "result" and project = "DEMO" and status = "failed"',
        'SELECT (status, COUNT(id)) entity = "result" and project = "DEMO" GROUP BY status',
        'SELECT (status, COUNT(id)) entity = "result" and project = "DEMO" and runId = 42 GROUP BY status',
        'SELECT (COUNT(id)) entity = "case" and project = "DEMO" GROUP BY suite HAVING COUNT(id) > 10',
        'SELECT (AVG(timeSpent), MAX(timeSpent)) entity = "result" and project = "DEMO"',
      ],
      groupedFieldMustBeInSelect:
        'GROUP BY alone does not return the field it groups by — SELECT (COUNT(id)) ... ' +
        'GROUP BY status comes back as bare {count_id} rows with nothing to tell them apart. ' +
        'Put the field in SELECT too: SELECT (status, COUNT(id)) ... GROUP BY status.',
      enumsComeBackAsNumbers:
        'In aggregate results, enum fields are returned as their numeric IDs, not labels: ' +
        'result.status 0 = Untested, 1 = Passed, 2 = Failed, 3 = Blocked, 4 = Retest, ' +
        '5 = Skipped, 6 = Deleted, 7 = In progress, 8 = Invalid — those nine are built in and ' +
        'fixed, but any ID above them is a workspace-defined status whose meaning differs per ' +
        'workspace, so do not map those from a table: list them with qase_list (entity "system_field") ' +
        'and use the `result_status` options. automation 0 = Manual, 1 = To be automated, ' +
        '2 = Automated. Map them before reporting.',
      groupByAddsTitleSuffix:
        'Grouping by a string field returns it with a _title suffix — GROUP BY suite yields ' +
        'a `suite_title` key in the response, not `suite`.',
    },
    operators: {
      comparison: ['=', '!=', '<', '<=', '>', '>='],
      string: ['~', '!~', 'is', 'is not'],
      array: ['in', 'not in'],
      null: ['is empty', 'is not empty'],
      logical: ['and', 'or', 'not'],
    },
    enumValues: {
      priority:
        '"Not set", "High", "Medium", "Low" — there is NO "critical" priority; ' +
        'priority = "critical" fails. Critical belongs to severity.',
      severity: '"Not set", "Blocker", "Critical", "Major", "Normal", "Minor", "Trivial"',
      caseStatus: '"Actual", "Draft", "Deprecated"',
      caseAutomation: '"Manual" (a.k.a. "Not automated"), "To be automated", "Automated"',
      defectStatus: '"Open", "In progress", "Resolved", "Invalid"',
      runStatus: '"In Progress", "Passed", "Failed", "Aborted"',
      resultStatus:
        'Built-in: "untested", "passed", "failed", "blocked", "retest", "skipped", "deleted", ' +
        '"in_progress", "invalid". A workspace can add its own statuses on top, so this list is ' +
        'not the whole set for a given workspace — list them with qase_list (entity "system_field") and ' +
        'take the `result_status` field for that (its options carry read_only: true for the ' +
        "built-ins above, false for the workspace's own). Either the title or the slug works, " +
        'case-insensitively: "not ready" and "not_ready" are the same value. ' +
        '"untested" results are EXCLUDED BY DEFAULT (to preserve old query behavior). ANY ' +
        'condition on status lifts that exclusion, but they only show up if the condition ' +
        'actually matches them: status != "passed" and status is not empty include them, ' +
        'status = "failed" and status in ["passed", "failed"] do not. To filter on status and ' +
        'still keep them out, exclude them: status != "passed" and status != "untested".',
    },
    functions: {
      currentUser: 'currentUser() - Returns current user ID',
      activeUsers: 'activeUsers() - Returns all active user IDs',
      now: 'now("+/-Nd/w/m") - Current timestamp with optional offset (d=days, w=weeks, m=months; hours and years are NOT supported)',
      startOfDay: 'startOfDay("YYYY-MM-DD") - Start of specified day (also accepts an offset)',
      endOfDay: 'endOfDay("YYYY-MM-DD") - End of specified day (also accepts an offset)',
      startOfWeek: 'startOfWeek("YYYY-MM-DD") - Start of specified week (also accepts an offset)',
      endOfWeek: 'endOfWeek("YYYY-MM-DD") - End of specified week (also accepts an offset)',
      startOfMonth:
        'startOfMonth("YYYY-MM-DD") - Start of specified month (also accepts an offset)',
      endOfMonth: 'endOfMonth("YYYY-MM-DD") - End of specified month (also accepts an offset)',
    },
    // QqlExamples holds builder functions, which JSON serialization drops —
    // render them to query strings or the topic comes back as {}.
    examples: {
      recentFailures: QqlExamples.recentFailures('DEMO'),
      blockerDefects: QqlExamples.blockerDefects('DEMO'),
      flakyTests: QqlExamples.flakyTests('DEMO'),
      mutedCases: QqlExamples.mutedCases('DEMO'),
      sortByMuted: QqlExamples.sortByMuted('DEMO'),
      notAutomated: QqlExamples.notAutomated('DEMO'),
      byAuthor: QqlExamples.byAuthor('DEMO', 'Jane Doe'),
      activeRuns: QqlExamples.activeRuns('DEMO'),
      byMilestone: QqlExamples.byMilestone('DEMO', 'Release 1.0'),
    },
  };

  // Required in the schema, but raw arguments are not validated and agents often
  // call it bare: answer with the overview rather than an error.
  const chosen = topic ?? 'overview';
  if (!(chosen in help)) {
    throw new ToolExecutionError(
      `Unknown help topic "${chosen}". Pass one of: ${HELP_TOPICS.join(', ')}.`,
    );
  }

  return { topic: chosen, content: help[chosen] };
}

// ============================================================================
// TOOL REGISTRATION
// ============================================================================

toolRegistry.register({
  name: 'qql_search',
  title: 'Search with QQL',
  description:
    'Search any entity with Qase Query Language — filtering, cross-project, sorting, aggregation — and the right way to fetch many records at once instead of looping over qase_get. Call qql_help first for syntax, fields and enum values. Use qase_get when you already know the one ID you want. Cost: one API call, 0.5-0.9s per page; ten records here cost 1.2s against 5.3s as ten qase_get calls.',
  help:
    'Search any entity with Qase Query Language: filtering, cross-project queries, sorting, and ' +
    'aggregation. This is the right tool for every question that is not "give me this one record ' +
    'by ID" — "cases without automation", "results that failed this week", "open blockers across ' +
    'projects" — and the right way to fetch many records at once instead of looping over ' +
    'qase_get. Call qql_help first for the syntax, the fields available per entity, and the enum ' +
    'values; a query naming an unknown attribute is rejected outright. A few unambiguous ' +
    'mistakes are corrected before sending — run_id or run.id on a result becomes runId, tag ' +
    'becomes tags, tags ~ becomes tags =, a suite id on a case becomes the suite title when ' +
    'no other suite shares it, and SQL forms (SELECT … FROM … WHERE, a trailing LIMIT) become ' +
    'QQL — and the response names each correction and the query it ran. QQL has no suite ' +
    'entity: a simple suite query (project, title, id, parent) is answered from the suites list. ' +
    'Use qase_get instead when ' +
    'you already know the entity and its ID and want just that one. Cost: one API call. 0.5-0.9s ' +
    'for pages up to 50 records; a page of 100 measured 0.9-2.8s depending on how much each ' +
    'record carries. Prefer one search over N single fetches: the same ten records cost 1.2s here ' +
    'against 5.3s as ten qase_get calls.',
  schema: QqlSearchSchema,
  handler: qqlSearch,
  effect: 'read',
  outputSchema: QqlSearchOutput,
});

toolRegistry.register({
  name: 'qql_help',
  title: 'QQL syntax help',
  description:
    'Read the QQL reference before writing a query. Pass a `topic`: overview, syntax, entities, operators, functions, examples, aggregation or enumValues. Field names differ per entity and from the write tools, and a query naming an unknown attribute is rejected — read `entities` first. Cost: no API call, about 2ms; cheaper than one rejected qql_search.',
  help:
    'Read the QQL reference before writing a query. Pass a `topic`: overview, syntax, entities, ' +
    'operators, functions, examples, aggregation, or enumValues. `entities` lists the fields each ' +
    'entity actually exposes, and `enumValues` gives the accepted values for status, priority, ' +
    'severity and the rest — both matter, because QQL rejects a query naming an attribute that ' +
    'does not exist on the entity rather than ignoring it, and the field names differ from those ' +
    'in the write tools. Read this once per session before the first qql_search rather than ' +
    'guessing and retrying. Cost: no API call, static text, about 2ms. Free to call, and cheaper ' +
    'than one rejected query.',
  schema: GetQqlHelpSchema,
  handler: getQqlHelp,
  effect: 'read',
});
