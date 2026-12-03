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
  result: { ...EVERY_ENTITY, runid: 'runId', caseid: 'caseId', suiteid: 'suite' },
  case: { ...EVERY_ENTITY, ...DATED, caseid: 'id' },
  run: {
    ...EVERY_ENTITY,
    runid: 'id',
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
  | 'suite_entity';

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

  for (const m of masked.matchAll(new RegExp(FIELD, 'g'))) {
    const name = m[1];
    const to = aliases?.[normalise(name)];
    if (!to || to === name) continue;
    edits.push({ at: m.index, length: name.length, text: to });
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

/** Names agents use for a case's suite, normalised, and the title field each means. */
const SUITE_FIELDS: Record<string, string> = {
  suite: 'suite',
  suiteid: 'suite',
  suitetree: 'suiteTree',
};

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

    const open = value[0];
    const list =
      open === '(' || open === '['
        ? `${open}${titles.join(', ')}${open === '(' ? ')' : ']'}`
        : titles[0]!;
    const text = `${field} ${op} ${list}`;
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
export function correctSyntax(query: string): Corrected & { limit?: number } {
  let q = query;
  const corrections: Correction[] = [];
  let limit: number | undefined;

  const limitAt = /\s+limit\s+(\d+)\s*$/i.exec(maskStrings(q));
  if (limitAt) {
    limit = Number(limitAt[1]);
    q = q.slice(0, limitAt.index);
    corrections.push({
      kind: 'limit_clause',
      text: `\`limit ${limit}\` → the limit argument: QQL has no LIMIT clause.`,
    });
  }

  const masked = maskStrings(q);
  const sql = /^\s*select\s+(.+?)\s+(?:from\s+(\w+)\s+)?where\s+/is.exec(masked);
  const bare = /^\s*select\s+(?!\()(.+?)\s+(?=entity\s*=)/is.exec(masked);
  const m = sql ?? bare;
  if (m) {
    const list = q
      .slice(m.index + m[0].indexOf(m[1]), m.index + m[0].indexOf(m[1]) + m[1].length)
      .trim();
    const table = sql?.[2] ? SQL_TABLES[sql[2].toLowerCase()] : undefined;
    if (!sql?.[2] || table) {
      const rest = q.slice(m.index + m[0].length);
      const where = table ? `entity = "${table}" and ${rest}` : rest;
      const select = list === '*' ? '' : `SELECT ${list.startsWith('(') ? list : `(${list})`} `;
      const fixed = `${select}${where}`;
      corrections.push({
        kind: 'sql_form',
        text:
          'SQL form → QQL: the SELECT list goes in parentheses, conditions follow without ' +
          'WHERE, and the table is `entity = "…"`.',
      });
      q = fixed;
    }
  }

  return { query: q, corrections, ...(limit === undefined ? {} : { limit }) };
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

/**
 * Reads `entity = "suite" and project = "X"` with title (~ or =, OR-ed in
 * parentheses), id and parent conditions. Anything else returns undefined and
 * goes to the API, which rejects it with the usual hint.
 */
export function suiteQuery(query: string): SuiteQuery | undefined {
  if (entityOf(query) !== 'suite') return undefined;
  const out: Partial<SuiteQuery> = {};
  for (const term of topLevelAnd(query)) {
    let m: RegExpExecArray | null;
    if (/^entity\s*=\s*["']suite["']$/i.test(term)) continue;
    if ((m = new RegExp(String.raw`^project\s*=\s*${STRING}$`, 'i').exec(term))) {
      out.code = m[1] ?? m[2];
    } else if ((m = /^id\s*(?:=\s*(\d+)|in\s*[([]([\d\s,]+)[)\]])$/i.exec(term))) {
      out.ids = (m[1] ?? m[2]).split(',').map((v) => Number(v.trim()));
    } else if ((m = /^parent(?:_?id)?\s*=\s*(\d+)$/i.exec(term))) {
      out.parent = Number(m[1]);
    } else {
      const titles = titleTerms(term);
      if (!titles) return undefined;
      out.titles = [...(out.titles ?? []), ...titles];
    }
  }
  return out.code ? (out as SuiteQuery) : undefined;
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
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '"…"')
    .replace(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g, 'N');
}
