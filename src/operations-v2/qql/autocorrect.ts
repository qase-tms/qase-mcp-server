/**
 * Corrections applied to a QQL query before it is sent. Only mistakes whose
 * meaning is unambiguous are corrected; everything else reaches the API as
 * written and, if rejected, gets a hint (hints.ts). Every correction is
 * reported back so the agent learns the right form.
 */

const SUITE_TITLE_SEARCH_LIMIT = 100;

/** Wrong field names agents use, normalised (lower case, no "_" or "."), per entity. */
const FIELD_ALIASES: Record<string, Record<string, string>> = {
  result: { runid: 'runId', caseid: 'caseId', suiteid: 'suite', tag: 'tags' },
  case: { caseid: 'id', tag: 'tags' },
  run: {
    runid: 'id',
    starttime: 'started',
    startedat: 'started',
    endtime: 'ended',
    endedat: 'ended',
    tag: 'tags',
  },
  defect: { defectid: 'id', tag: 'tags' },
  plan: { planid: 'id' },
  requirement: { requirementid: 'id' },
};

const OPERATOR = String.raw`(?:!=|>=|<=|!~|=|~|>|<|\bnot\s+in\b|\bin\b|\bis\b)`;
const FIELD = String.raw`(?<![\w.])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)(?=\s*${OPERATOR})`;

interface Corrected {
  query: string;
  corrections: string[];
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
  const corrections: string[] = [];

  for (const m of masked.matchAll(new RegExp(FIELD, 'g'))) {
    const name = m[1];
    const to = aliases?.[normalise(name)];
    if (!to || to === name) continue;
    edits.push({ at: m.index, length: name.length, text: to });
    corrections.push(`\`${name}\` → \`${to}\`: ${entity} has no \`${name}\` field.`);
  }

  // Tags take only exact values; an agent writing `tags ~ "smoke"` means the tag.
  for (const m of masked.matchAll(/(?<![\w.])tags\s*(!?~)/g)) {
    const op = m[1];
    const to = op === '~' ? '=' : '!=';
    edits.push({ at: m.index + m[0].length - op.length, length: op.length, text: to });
    corrections.push(`\`tags ${op}\` → \`tags ${to}\`: tags match whole values only.`);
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
  const clause = /(?<![\w.])([\w.]+)\s*(!?=|not\s+in\b|in\b)\s*(\d+|\([\d\s,]+\))/gi;
  const edits: Array<{ at: number; length: number; text: string }> = [];
  const corrections: string[] = [];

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

    const list = value.startsWith('(') ? `(${titles.join(', ')})` : titles[0]!;
    const text = `${field} ${op} ${list}`;
    edits.push({ at: m.index, length: whole.length, text });
    corrections.push(
      `\`${whole}\` → \`${text}\`: on a case \`${field}\` matches the suite title, not its id.`,
    );
  }

  return { query: splice(query, edits), corrections };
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
