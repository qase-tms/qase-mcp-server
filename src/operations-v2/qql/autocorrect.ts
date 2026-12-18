/**
 * Corrections applied to a QQL query before it is sent. Only mistakes whose
 * meaning is unambiguous are corrected; everything else reaches the API as
 * written and, if rejected, gets a hint (hints.ts). Every correction is
 * reported back so the agent learns the right form.
 */

const SUITE_TITLE_SEARCH_LIMIT = 100;

/** Wrong field names agents use, normalised (lower case, no "_" or "."), per entity. */
const EVERY_ENTITY = { projectcode: 'project', tag: 'tags' };
const DATED = { createdat: 'created', updatedat: 'updated' };
const FIELD_ALIASES: Record<string, Record<string, string>> = {
  // A result has one date, when it ended; agents ask for when it was created.
  result: {
    ...EVERY_ENTITY,
    runid: 'runId',
    caseid: 'caseId',
    suiteid: 'suite',
    created: 'ended',
    createdat: 'ended',
  },
  // is_muted is the field's name in the REST API and the write tools.
  case: { ...EVERY_ENTITY, ...DATED, caseid: 'id', ismuted: 'isMuted', muted: 'isMuted' },
  run: {
    ...EVERY_ENTITY,
    runid: 'id',
    created: 'started',
    createdat: 'started',
    starttime: 'started',
    startedat: 'started',
    endtime: 'ended',
    endedat: 'ended',
  },
  defect: { ...EVERY_ENTITY, ...DATED, defectid: 'id' },
  plan: { ...EVERY_ENTITY, ...DATED, planid: 'id' },
  requirement: { ...EVERY_ENTITY, ...DATED, requirementid: 'id' },
};

/** On a result `run` and `case` match a title; compared to a number, the agent meant the id. */
const TITLE_FIELD_IDS: Record<string, Record<string, string>> = {
  result: { run: 'runId', case: 'caseId' },
};

/** A number, or a list of numbers in round or square brackets. */
const NUMBERS = String.raw`(\d+|\([\d\s,]+\)|\[[\d\s,]+\])`;

const OPERATOR = String.raw`(?:!=|>=|<=|!~|=|~|>|<|\bnot\s+in\b|\bin\b|\bis\b)`;
const FIELD = String.raw`(?<![\w.])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)(?=\s*${OPERATOR})`;

/** What kind of mistake a correction fixed: a label of the corrections metric. */
export type CorrectionKind =
  | 'field_alias'
  | 'tags_operator'
  | 'title_field_number'
  | 'suite_id_resolved'
  | 'sql_form'
  | 'limit_clause'
  | 'limit_capped'
  | 'suite_entity'
  | 'suite_id_listed'
  | 'datetime_format'
  | 'relative_date'
  | 'unquoted_value'
  | 'quoted_number';

export interface Correction {
  kind: CorrectionKind;
  text: string;
}

interface Corrected {
  query: string;
  corrections: Correction[];
}

const normalise = (name: string) => name.toLowerCase().replace(/[_.]/g, '');

/**
 * The query with every string literal's content blanked out, same length, so
 * a pattern matched on it never matches inside a value and its offsets still
 * point into the original.
 */
function maskStrings(query: string): string {
  return query.replace(
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,
    (s) => s[0] + ' '.repeat(s.length - 2) + s[0],
  );
}

function entityOf(query: string): string | undefined {
  return /entity\s*=\s*"(\w+)"/i.exec(query)?.[1]?.toLowerCase();
}

/** Applies replacements given against the original string, back to front. */
function splice(query: string, edits: Array<{ at: number; length: number; text: string }>): string {
  let out = query;
  for (const e of [...edits].sort((a, b) => b.at - a.at)) {
    out = out.slice(0, e.at) + e.text + out.slice(e.at + e.length);
  }
  return out;
}

/** Renames wrong field names and turns `~` on tags into `=`. */
export function correctFields(query: string): Corrected {
  const entity = entityOf(query);
  const aliases = entity ? FIELD_ALIASES[entity] : undefined;
  if (!entity) return { query, corrections: [] };

  const masked = maskStrings(query);
  const edits: Array<{ at: number; length: number; text: string }> = [];
  const corrections: Correction[] = [];

  for (const { name, at, to } of renamedFields(masked, entity, aliases)) {
    edits.push({ at, length: name.length, text: to });
    corrections.push({
      kind: 'field_alias',
      text: `\`${name}\` → \`${to}\`: ${entity} has no \`${name}\` field.`,
    });
  }

  const ids = TITLE_FIELD_IDS[entity];
  if (ids) {
    const clause = new RegExp(
      String.raw`(?<![\w.])(\w+)(?=\s*(?:!?=|not\s+in\b|in\b)\s*${NUMBERS})`,
      'gi',
    );
    for (const m of masked.matchAll(clause)) {
      const to = ids[m[1].toLowerCase()];
      if (!to) continue;
      edits.push({ at: m.index, length: m[1].length, text: to });
      corrections.push({
        kind: 'title_field_number',
        text: `\`${m[1]}\` → \`${to}\`: on a ${entity} \`${m[1]}\` matches the title; a number is the id.`,
      });
    }
  }

  // Tags take only exact values; an agent writing `tags ~ "smoke"` means the tag.
  for (const m of masked.matchAll(/(?<![\w.])tags\s*(!?~)/g)) {
    const op = m[1];
    const to = op === '~' ? '=' : '!=';
    edits.push({ at: m.index + m[0].length - op.length, length: op.length, text: to });
    corrections.push({
      kind: 'tags_operator',
      text: `\`tags ${op}\` → \`tags ${to}\`: tags match whole values only.`,
    });
  }

  return { query: splice(query, edits), corrections };
}

/** Wrong field names in conditions, SELECT, GROUP BY and ORDER BY, with the name each means. */
function renamedFields(
  masked: string,
  entity: string,
  aliases: Record<string, string> | undefined,
): Array<{ name: string; at: number; to: string }> {
  const inConditions = [...masked.matchAll(new RegExp(FIELD, 'g'))].map((m) => ({
    name: m[1],
    at: m.index,
    to: aliases?.[normalise(m[1])],
  }));
  const listed = listedFields(masked).map((f) => ({
    ...f,
    to: aliases?.[normalise(f.name)] ?? GROUPING_ALIASES[entity]?.[normalise(f.name)],
  }));
  // Grouping aliases stay out of ORDER BY: sorting by a suite title is not sorting by its id.
  const ordered = orderedFields(masked).map((f) => ({ ...f, to: aliases?.[normalise(f.name)] }));
  return [...inConditions, ...listed, ...ordered].filter(
    (f): f is { name: string; at: number; to: string } => !!f.to && f.to !== f.name,
  );
}

/** Fields that only make sense to group by: a case's suite id groups as its suite. */
const GROUPING_ALIASES: Record<string, Record<string, string>> = { case: { suiteid: 'suite' } };

/** Field names in the SELECT list and the GROUP BY clause, function names excluded. */
function listedFields(masked: string): Array<{ name: string; at: number }> {
  const regions: Array<[number, number]> = [];
  const select = /^\s*SELECT\s*\(/i.exec(masked);
  if (select) {
    let depth = 1;
    let i = select[0].length;
    for (; i < masked.length && depth > 0; i++) {
      if (masked[i] === '(') depth++;
      else if (masked[i] === ')') depth--;
    }
    regions.push([select[0].length, i - 1]);
  }
  const group = /\bGROUP\s+BY\s+/i.exec(masked);
  if (group) {
    const from = group.index + group[0].length;
    const end = /\b(?:HAVING|ORDER\s+BY)\b/i.exec(masked.slice(from));
    regions.push([from, end ? from + end.index : masked.length]);
  }
  return fieldsIn(masked, regions);
}

/** Field names in the ORDER BY clause, which runs to the end of the query. */
function orderedFields(masked: string): Array<{ name: string; at: number }> {
  const order = /\bORDER\s+BY\s+/i.exec(masked);
  if (!order) return [];
  // ASC, DESC and LIMIT are no field's alias, so they are never renamed.
  return fieldsIn(masked, [[order.index + order[0].length, masked.length]]);
}

function fieldsIn(
  masked: string,
  regions: Array<[number, number]>,
): Array<{ name: string; at: number }> {
  const out: Array<{ name: string; at: number }> = [];
  for (const [from, to] of regions) {
    for (const m of masked
      .slice(from, to)
      .matchAll(/(?<![\w."])([A-Za-z_]\w*(?:\.\w+)?)(?!\s*\()/g)) {
      out.push({ name: m[1], at: from + m.index });
    }
  }
  return out;
}

/** Names agents use for a case's suite, normalised, and the title field each means. */
const SUITE_FIELDS: Record<string, string> = {
  suite: 'suite',
  suiteid: 'suite',
  suitetree: 'suiteTree',
};

const CLOSING: Record<string, string> = { '(': ')', '[': ']' };

/** The values in the brackets the agent used, or the single value when there were none. */
function asList(open: string, values: string[]): string {
  const close = CLOSING[open];
  return close ? open + values.join(', ') + close : values[0];
}

/** A title as a QQL string, or undefined when it holds both kinds of quote. */
function quote(title: string): string | undefined {
  if (!title.includes('"')) return `"${title}"`;
  if (!title.includes("'")) return `'${title}'`;
  return undefined;
}

/**
 * On a case, `suite` and `suiteTree` match a suite title, but agents pass the
 * suite id (`suite = 70`, `suite_id = 70`). Each id is replaced by the suite's
 * title when that title names no other suite in the project; otherwise the
 * clause is left as written. `lookup` returns that unique title or undefined.
 */
export async function correctSuiteIds(
  query: string,
  lookup: (code: string, id: number) => Promise<string | undefined>,
): Promise<Corrected> {
  if (entityOf(query) !== 'case') return { query, corrections: [] };
  const masked = maskStrings(query);
  const projects = [...masked.matchAll(/(?<![\w.])project\s*=\s*["']/gi)];
  if (projects.length !== 1 || /(?<![\w.])project\s+(?:not\s+)?in\b/i.test(masked)) {
    return { query, corrections: [] };
  }
  const code = /(?<![\w.])project\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(query);
  const project = code?.[1] ?? code?.[2];
  if (!project) return { query, corrections: [] };

  // Any field compared to numbers; which fields count is decided below, which
  // keeps the pattern simple.
  const clause = new RegExp(
    String.raw`(?<![\w.])([\w.]+)\s*(!?=|not\s+in\b|in\b)\s*${NUMBERS}`,
    'gi',
  );
  const edits: Array<{ at: number; length: number; text: string }> = [];
  const corrections: Correction[] = [];

  for (const m of masked.matchAll(clause)) {
    const [whole, name, op, value] = m;
    const field = SUITE_FIELDS[normalise(name)];
    const ids = (value.match(/\d+/g) ?? []).map(Number);
    if (!field || ids.length === 0) continue;
    const titles = await Promise.all(
      ids.map(async (id) => {
        const title = await lookup(project, id).catch(() => undefined);
        return title === undefined ? undefined : quote(title);
      }),
    );
    if (titles.some((t) => t === undefined)) continue;

    const text = `${field} ${op} ${asList(value[0], titles as string[])}`;
    edits.push({ at: m.index, length: whole.length, text });
    corrections.push({
      kind: 'suite_id_resolved',
      text: `\`${whole}\` → \`${text}\`: on a case \`${field}\` matches the suite title, not its id.`,
    });
  }

  return { query: splice(query, edits), corrections };
}

/** SQL table names agents write in FROM, mapped to the QQL entity. */
const SQL_TABLES: Record<string, string> = {
  case: 'case',
  cases: 'case',
  result: 'result',
  results: 'result',
  run: 'run',
  runs: 'run',
  defect: 'defect',
  defects: 'defect',
  plan: 'plan',
  plans: 'plan',
  requirement: 'requirement',
  requirements: 'requirement',
};

/**
 * Query forms agents carry over from SQL, rewritten to QQL: `SELECT list
 * [FROM table] WHERE conditions`, a SELECT list without parentheses, and a
 * trailing `limit N`, which moves into the limit argument.
 */
/** A trailing `limit N` moves into the limit argument: QQL has no LIMIT clause. */
function stripLimit(query: string): { query: string; limit?: number; correction?: Correction } {
  const at = /\s+limit\s+(\d+)\s*$/i.exec(maskStrings(query));
  if (!at) return { query };
  const limit = Number(at[1]);
  return {
    query: query.slice(0, at.index),
    limit,
    correction: {
      kind: 'limit_clause',
      text: `\`limit ${limit}\` → the limit argument: QQL has no LIMIT clause.`,
    },
  };
}

function selectClause(list: string): string {
  if (list === '*') return '';
  const wrapped = list.startsWith('(') ? list : '(' + list + ')';
  return 'SELECT ' + wrapped + ' ';
}

/** `SELECT list [FROM table] WHERE conditions` and a bare SELECT list, as QQL. */
function rewriteSql(query: string): string | undefined {
  const masked = maskStrings(query);
  const sql = /^\s*select\s+(.+?)\s+(?:from\s+(\w+)\s+)?where\s+/is.exec(masked);
  const m = sql ?? /^\s*select\s+(?!\()(.+?)\s+(?=entity\s*=)/is.exec(masked);
  if (!m) return undefined;
  const from = m.index + m[0].indexOf(m[1]);
  const list = query.slice(from, from + m[1].length).trim();
  const tableName = sql?.[2];
  const table = tableName ? SQL_TABLES[tableName.toLowerCase()] : undefined;
  if (tableName && !table) return undefined;
  const rest = query.slice(m.index + m[0].length);
  const where = table ? `entity = "${table}" and ${rest}` : rest;
  return selectClause(list) + where;
}

/**
 * Query forms agents carry over from SQL, rewritten to QQL: `SELECT list
 * [FROM table] WHERE conditions`, a SELECT list without parentheses, and a
 * trailing `limit N`, which moves into the limit argument.
 */
export function correctSyntax(query: string): Corrected & { limit?: number } {
  const stripped = stripLimit(query);
  const corrections: Correction[] = stripped.correction ? [stripped.correction] : [];
  const rewritten = rewriteSql(stripped.query);
  if (rewritten !== undefined) {
    corrections.push({
      kind: 'sql_form',
      text:
        'SQL form → QQL: the SELECT list goes in parentheses, conditions follow without ' +
        'WHERE, and the table is `entity = "…"`.',
    });
  }
  const values = correctValues(rewritten ?? stripped.query);
  corrections.push(...values.corrections);
  return {
    query: values.query,
    corrections,
    ...(stripped.limit === undefined ? {} : { limit: stripped.limit }),
  };
}

const ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?Z?$/;
const NUMERIC_FIELDS = new Set(['id', 'runid', 'caseid']);

/** The replacement for one string literal, given the query text before it. */
function literalFix(
  inner: string,
  before: string,
): { text: string; kind: CorrectionKind } | undefined {
  const iso = ISO_DATETIME.exec(inner);
  if (iso && /(?:[<>]=?|!?=)\s*$/.test(before)) {
    return { text: `"${iso[1]} ${iso[2]}"`, kind: 'datetime_format' };
  }
  const hours = /^-(\d+)h$/.exec(inner);
  if (hours && Number(hours[1]) % 24 === 0 && /now\(\s*$/i.test(before)) {
    return { text: `"-${Number(hours[1]) / 24}d"`, kind: 'relative_date' };
  }
  const field = /(?<![\w.])(\w+)\s*(?:!=|>=|<=|=|>|<)\s*$/.exec(before)?.[1];
  if (field && NUMERIC_FIELDS.has(field.toLowerCase()) && /^\d+$/.test(inner)) {
    return { text: inner, kind: 'quoted_number' };
  }
  return undefined;
}

/**
 * Values QQL rejects in a form whose meaning is plain: an ISO date-time (QQL
 * takes "YYYY-MM-DD HH:MM:SS"), now() in whole days written as hours, an
 * unquoted entity or project, and a quoted number on an id field.
 */
function correctValues(query: string): Corrected {
  const masked = maskStrings(query);
  const edits: Array<{ at: number; length: number; text: string }> = [];
  const kinds = new Set<CorrectionKind>();

  for (const m of masked.matchAll(/"[^"]*"/g)) {
    const inner = query.slice(m.index + 1, m.index + m[0].length - 1);
    const fix = literalFix(inner, masked.slice(0, m.index));
    if (!fix) continue;
    edits.push({ at: m.index, length: m[0].length, text: fix.text });
    kinds.add(fix.kind);
  }

  // now() takes no hours, so hours that are not whole days become the UTC time they mean.
  for (const m of masked.matchAll(/now\(\s*"\s*"\s*\)/gi)) {
    const hours = /"-(\d+)h"/.exec(query.slice(m.index, m.index + m[0].length))?.[1];
    if (!hours || Number(hours) % 24 === 0) continue;
    const at = new Date(Date.now() - Number(hours) * 3600_000);
    const text = `"${at.toISOString().slice(0, 19).replace('T', ' ')}"`;
    edits.push({ at: m.index, length: m[0].length, text });
    kinds.add('relative_date');
  }

  for (const m of masked.matchAll(/(?<![\w.])(entity|project)(\s*!?=\s*)([a-z]\w*)(?![\w(])/gi)) {
    if (/^(?:and|or|not|in|is)$/i.test(m[3])) continue;
    const isEntity = m[1].toLowerCase() === 'entity';
    // A project code keeps the case it was given in Project Settings, so "PDcatch" is a code
    // as much as "DEVX" (DEVX-284). Only QQL's own bare literals are left unquoted.
    if (!isEntity && /^(?:true|false|null|empty)$/i.test(m[3])) continue;
    const value = isEntity ? m[3].toLowerCase() : m[3];
    edits.push({
      at: m.index + m[1].length + m[2].length,
      length: m[3].length,
      text: `"${value}"`,
    });
    kinds.add('unquoted_value');
  }

  const TEXT: Record<string, string> = {
    datetime_format: 'ISO date-time → "YYYY-MM-DD HH:MM:SS": QQL rejects the T and zone forms.',
    relative_date:
      'now() in hours → days, or the UTC time when not whole days: now() takes d, w and m only.',
    unquoted_value: 'Quoted the entity or project: QQL needs strings in double quotes.',
    quoted_number: 'Unquoted the id: id, runId and caseId are numbers.',
  };
  return {
    query: splice(query, edits),
    corrections: [...kinds].map((kind) => ({ kind, text: TEXT[kind] })),
  };
}

/** A query QQL cannot run (it has no suite entity) that the suites list can answer. */
export interface SuiteQuery {
  code: string;
  titles?: Array<{ op: '~' | '='; value: string }>;
  ids?: number[];
  parent?: number;
}

/** Splits at top-level `and`, outside strings and brackets. */
function topLevelAnd(query: string): string[] {
  const masked = maskStrings(query);
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && /^\s+and\s+/i.test(masked.slice(i, i + 6))) {
      const sep = /^\s+and\s+/i.exec(masked.slice(i))![0];
      parts.push(query.slice(start, i).trim());
      i += sep.length - 1;
      start = i + 1;
    }
  }
  parts.push(query.slice(start).trim());
  return parts;
}

const STRING = String.raw`(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')`;

function titleTerms(term: string): SuiteQuery['titles'] | undefined {
  const inner = /^\((.*)\)$/s.exec(term)?.[1] ?? term;
  const one = new RegExp(String.raw`^\s*title\s*(~|=)\s*${STRING}\s*$`, 'i');
  const titles: NonNullable<SuiteQuery['titles']> = [];
  for (const part of inner.split(/\s+or\s+/i)) {
    const m = one.exec(part);
    if (!m) return undefined;
    titles.push({ op: m[1] as '~' | '=', value: m[2] ?? m[3] });
  }
  return titles;
}

const PROJECT_TERM = new RegExp(String.raw`^project\s*=\s*${STRING}$`, 'i');
const ID_TERM = /^id\s*(?:=\s*(\d+)|in\s*[([]([\d\s,]+)[)\]])$/i;
const PARENT_TERM = /^parent(?:_?id)?\s*=\s*(\d+)$/i;

/** Adds one condition to the suite query; false when it is one the suites list cannot answer. */
function readSuiteTerm(term: string, out: Partial<SuiteQuery>): boolean {
  if (/^entity\s*=\s*["']suite["']$/i.test(term)) return true;
  const project = PROJECT_TERM.exec(term);
  if (project) {
    out.code = project[1] ?? project[2];
    return true;
  }
  const id = ID_TERM.exec(term);
  if (id) {
    out.ids = (id[1] ?? id[2]).split(',').map((v) => Number(v.trim()));
    return true;
  }
  const parent = PARENT_TERM.exec(term);
  if (parent) {
    out.parent = Number(parent[1]);
    return true;
  }
  const titles = titleTerms(term);
  if (!titles) return false;
  out.titles = [...(out.titles ?? []), ...titles];
  return true;
}

/**
 * Reads `entity = "suite" and project = "X"` with title (~ or =, OR-ed in
 * parentheses), id and parent conditions. Anything else returns undefined and
 * goes to the API, which rejects it with the usual hint.
 */
export function suiteQuery(query: string): SuiteQuery | undefined {
  if (entityOf(query) !== 'suite') return undefined;
  const out: Partial<SuiteQuery> = {};
  for (const term of topLevelAnd(query)) {
    if (!readSuiteTerm(term, out)) return undefined;
  }
  return out.code ? (out as SuiteQuery) : undefined;
}

/** A case query that filters only by suite id, which the cases list answers exactly. */
export interface CaseSuiteQuery {
  code: string;
  suiteIds: number[];
}

/** Past this many suites the agent should narrow the query; it goes to QQL as written. */
const MAX_SUITE_IDS = 30;
const SUITE_ID_TERM = /^([\w.]+)\s*(?:=\s*(\d+)|in\s*[([]([\d\s,]+)[)\]])$/i;

/**
 * Reads `entity = "case" and project = "X" and suite_id in (…)` — any spelling
 * of the suite id, `=` or a list — and nothing else. A suite id resolves to a
 * title only when no other suite shares it, so a list of ids often cannot be
 * corrected; the cases list filters by the id itself.
 */
export function caseSuiteQuery(query: string): CaseSuiteQuery | undefined {
  if (entityOf(query) !== 'case') return undefined;
  let code: string | undefined;
  let ids: number[] | undefined;
  for (const term of topLevelAnd(query)) {
    if (/^entity\s*=\s*["']case["']$/i.test(term)) continue;
    const project = PROJECT_TERM.exec(term);
    if (project) {
      code = project[1] ?? project[2];
      continue;
    }
    const m = SUITE_ID_TERM.exec(term);
    if (!m || ids || SUITE_FIELDS[normalise(m[1])] !== 'suite') return undefined;
    ids = (m[2] ?? m[3])
      .split(',')
      .map((v) => Number(v.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  }
  if (!code || !ids?.length || ids.length > MAX_SUITE_IDS) return undefined;
  return { code, suiteIds: [...new Set(ids)] };
}

/** A suite's title when no other suite in the project has the same one. */
export function uniqueSuiteTitle(client: {
  suites: {
    getSuite(code: string, id: number): Promise<{ data: { result?: { title?: string } } }>;
    getSuites(
      code: string,
      search?: string,
      limit?: number,
      offset?: number,
    ): Promise<{ data: { result?: { filtered?: number; entities?: Array<{ title?: string }> } } }>;
  };
}) {
  return async (code: string, id: number): Promise<string | undefined> => {
    const title = (await client.suites.getSuite(code, id)).data.result?.title;
    if (!title) return undefined;
    // The search is a case-insensitive substring match; QQL compares the title exactly.
    const found = (await client.suites.getSuites(code, title, SUITE_TITLE_SEARCH_LIMIT, 0)).data
      .result;
    if ((found?.filtered ?? Infinity) > SUITE_TITLE_SEARCH_LIMIT) return undefined;
    const same = (found?.entities ?? []).filter((s) => s.title === title).length;
    return same === 1 ? title : undefined;
  };
}

/** The query with every value replaced, for logging a rejected query without user data. */
export function queryShape(query: string): string {
  return query
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (s) => {
      // How many words a value has tells a phrase search from a keyword without revealing either.
      const words = s.slice(1, -1).trim().split(/\s+/).filter(Boolean).length;
      return words > 1 ? `"…×${words}"` : '"…"';
    })
    .replace(/(?<![\w.×])\d+(?:\.\d+)?(?![\w.])/g, 'N');
}
