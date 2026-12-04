/**
 * A targeted hint for a query the Qase API rejected. The API names the problem
 * ("unavailable attribute: run_id") but not the fix; agents rarely read qql_help
 * before a query, so the fix travels with the error instead.
 */

/** Fields per entity, as qql_help lists them. */
export const QQL_FIELDS: Record<string, string[]> = {
  case: [
    'id',
    'title',
    'description',
    'preconditions',
    'postconditions',
    'status',
    'type',
    'behavior',
    'automation',
    'isManual',
    'isToBeAutomated',
    'priority',
    'severity',
    'layer',
    'isMuted',
    'isFlaky',
    'isAiGenerated',
    'suite',
    'suiteTree',
    'milestone',
    'tags',
    'project',
    'author',
    'createdBy',
    'updatedBy',
    'created',
    'updated',
    'deleted',
    'isDeleted',
  ],
  defect: [
    'id',
    'title',
    'actual_result',
    'status',
    'severity',
    'resolved',
    'isResolved',
    'milestone',
    'tags',
    'project',
    'author',
    'createdBy',
    'created',
    'updated',
    'deleted',
    'isDeleted',
    'assignee',
  ],
  run: [
    'id',
    'title',
    'description',
    'status',
    'plan',
    'environment',
    'milestone',
    'started',
    'ended',
    'isStarted',
    'isEnded',
    'isPublic',
    'isAutotest',
    'isScheduledRun',
    'hash',
    'type',
    'tags',
    'project',
    'author',
    'createdBy',
    'deleted',
    'isDeleted',
  ],
  result: [
    'id',
    'caseId',
    'case',
    'runId',
    'run',
    'status',
    'priority',
    'severity',
    'type',
    'layer',
    'isManual',
    'suite',
    'tags',
    'comment',
    'timeSpent',
    'ended',
    'isEnded',
    'deleted',
    'isDeleted',
    'milestone',
    'project',
    'author',
    'createdBy',
    'assignee',
  ],
  plan: ['id', 'title', 'description', 'project', 'created', 'updated', 'deleted', 'isDeleted'],
  requirement: [
    'id',
    'title',
    'description',
    'parent',
    'status',
    'type',
    'project',
    'author',
    'createdBy',
    'created',
    'updated',
    'deleted',
    'isDeleted',
  ],
};

const BY_SUITE_ID =
  'To list cases by suite id use qase_list {entity: "case", filters: {suite_id: N}}.';
const CASE_SUITE =
  'A case has no suite id field: `suite` matches the suite title, `suiteTree` a suite and ' +
  `everything under it. ${BY_SUITE_ID}`;

/** Names agents reach for, normalised (lower case, no "_" or "."), per entity. */
const ALIASES: Record<string, Record<string, string>> = {
  result: {
    runid: 'Use `runId` — the run number from the run URL; `run` matches the run title.',
    caseid: 'Use `caseId` — the case number; `case` matches the case title.',
    created: 'A result has no created/updated: use `ended`.',
    updated: 'A result has no created/updated: use `ended`.',
    suiteid: 'Use `suite` — on a result it is the numeric suite id.',
  },
  run: {
    created: 'A run has no created/updated: use `started` or `ended`.',
    updated: 'A run has no created/updated: use `started` or `ended`.',
  },
  case: {
    suiteid: CASE_SUITE,
    suitetitle: 'Use `suite` — on a case it matches the suite title.',
    steps: 'Steps are not searchable: search title or description with ~.',
    text: 'There is no free-text field: search title or description with ~.',
    search: 'There is no free-text field: search title or description with ~.',
  },
};

/** Fields that match a title, not an id, per entity. */
const TITLE_FIELDS: Record<string, string[]> = {
  case: ['suite', 'suitetree', 'milestone'],
  result: ['run', 'case', 'milestone'],
  run: ['milestone', 'plan', 'environment'],
  defect: ['milestone'],
};

const PRIORITY = '"Not set", "High", "Medium", "Low"';
const SEVERITY = '"Not set", "Blocker", "Critical", "Major", "Normal", "Minor", "Trivial"';
const ENUMS: Record<string, Record<string, string>> = {
  case: {
    status: '"Actual", "Draft", "Deprecated"',
    automation: '"Manual", "To be automated", "Automated"',
    priority: PRIORITY,
    severity: SEVERITY,
  },
  defect: { status: '"Open", "In progress", "Resolved", "Invalid"', severity: SEVERITY },
  run: { status: '"In Progress", "Passed", "Failed", "Aborted"' },
  result: {
    status:
      '"passed", "failed", "blocked", "skipped", "retest", "in_progress", "invalid", ' +
      '"untested", plus any status the workspace added (qase_list entity "system_field")',
    priority: PRIORITY,
    severity: SEVERITY,
  },
};

const SEARCHABLE = 'case, defect, run, result, plan and requirement';
const LISTABLE_ELSEWHERE = ['suite', 'milestone', 'environment', 'shared_step', 'configuration'];

const normalise = (name: string) => name.toLowerCase().replace(/[_.]/g, '');

function entityOf(query: string): string | undefined {
  return /entity\s*=\s*"(\w+)"/i.exec(query)?.[1]?.toLowerCase();
}

/** The field a value at `at` is compared to: `suite = 109` → "suite". */
function fieldBefore(query: string, at: number): string | undefined {
  const m = /([A-Za-z_][\w.]*)\s*(?:!=|>=|<=|!~|=|~|>|<|not\s+in|in)\s*$/i.exec(query.slice(0, at));
  return m?.[1];
}

/** Where the rejected value sits: the reported offset, else its first occurrence. */
function valueAt(query: string, value: string, offset?: number): number {
  if (offset !== undefined) return offset;
  const quoted = query.indexOf(`"${value}"`);
  return quoted >= 0 ? quoted : query.indexOf(value);
}

function fieldsLine(entity: string | undefined): string {
  const fields = entity && QQL_FIELDS[entity];
  return fields ? ` Fields on ${entity}: ${fields.join(', ')}.` : '';
}

function unknownField(query: string, attr: string): string {
  const entity = entityOf(query);
  if (!entity) {
    const guess = /^(?:runid|caseid)$/.test(normalise(attr)) ? 'result' : 'case';
    return (
      `Fields depend on the entity, and the query names none: start it with entity = "${guess}" ` +
      `(QQL searches ${SEARCHABLE}).`
    );
  }
  const key = normalise(attr);
  const alias = entity ? ALIASES[entity]?.[key] : undefined;
  const exact = entity && QQL_FIELDS[entity]?.find((f) => normalise(f) === key);
  const advice = alias ?? (exact ? `Use \`${exact}\`.` : `\`${attr}\` is not a QQL field.`);
  return `${advice}${fieldsLine(entity)}`;
}

function invalidValue(query: string, value: string, offset?: number): string | undefined {
  const entity = entityOf(query);
  if (!entity) return undefined;
  const at = valueAt(query, value, offset);
  const field = at >= 0 ? fieldBefore(query, at) : undefined;
  if (!field) return undefined;
  const key = field.toLowerCase();
  const enumValues = ENUMS[entity]?.[key];
  if (enumValues) return `\`${field}\` on ${entity} takes ${enumValues}.`;
  if (TITLE_FIELDS[entity]?.includes(key) && /^[([]?\s*\d/.test(value)) {
    const tail = entity === 'case' && key.startsWith('suite') ? ` ${BY_SUITE_ID}` : '';
    return `\`${field}\` on ${entity} matches the title (a string), not an id.${tail}`;
  }
  return undefined;
}

const RESULT_LIST =
  'qase_list {entity: "result", code: "CODE", filters: {run: [N], case_id: [N], ' +
  'status: "failed", from_end_time: "YYYY-MM-DD", to_end_time: "YYYY-MM-DD"}}';

/**
 * QQL refuses result queries as too complex even with a project and a narrow
 * filter, and the same query fails again; the result list has no such limit.
 */
function tooComplex(query: string): string {
  if (entityOf(query) !== 'result') {
    return (
      'Narrow it: add project = "CODE", a time range such as ended >= now("-7d"), ' +
      'or fewer conditions, and use a smaller limit.'
    );
  }
  const count = /^\s*SELECT\b/i.test(query)
    ? ' Counting over results is refused the same way: page through the list and count the rows.'
    : '';
  return (
    'QQL often refuses result queries as too complex, and retrying it fails again. ' +
    `Read results per project with ${RESULT_LIST} instead; every filter is optional.${count}`
  );
}

export function qqlErrorHint(query: string, message: string): string | undefined {
  let m = /unavailable attribute: (\S+)/.exec(message);
  if (m) return unknownField(query, m[1]);

  m = /Unsupported entity type: (\w+)/.exec(message);
  if (m) {
    const other = LISTABLE_ELSEWHERE.includes(m[1])
      ? ` For ${m[1]}s use qase_list {entity: "${m[1]}", code: "CODE"}.`
      : '';
    return `QQL searches ${SEARCHABLE} only.${other}`;
  }

  m = /invalid value: (.+?)(?: on offset (\d+))?$/.exec(message);
  if (m) return invalidValue(query, m[1], m[2] === undefined ? undefined : Number(m[2]));

  if (/Invalid relative date format/.test(message)) {
    return (
      'now() takes days, weeks or months: now("-1d"), now("-2w"), now("-1m"). For hours ' +
      'compare with a date-time string, e.g. ended >= "2026-11-27 06:21:00".'
    );
  }

  if (/^\s*SELECT\b/i.test(query) && /GROUP BY|Query is invalid/.test(message)) {
    return (
      'Every SELECT field that is not an aggregate must also be in GROUP BY, e.g. ' +
      'SELECT (suite, COUNT(id)) entity = "case" and project = "CODE" GROUP BY suite.'
    );
  }

  if (/too complex/.test(message)) return tooComplex(query);

  m = /Aggregate function (\w+) is not supported for attribute (\w+)/.exec(message);
  if (m) {
    return (
      `${m[1]}(${m[2]}) is not supported: count records with COUNT(id); ` +
      'MIN and MAX work on id and dates.'
    );
  }

  m = /^\s*([A-Za-z][A-Za-z0-9]*)-(\d+)\s*$/.exec(query);
  if (m) {
    return (
      `"${query.trim()}" is a case code, not a query: read it with ` +
      `qase_get {entity: "case", code: "${m[1].toUpperCase()}", id: ${m[2]}}.`
    );
  }

  return undefined;
}
