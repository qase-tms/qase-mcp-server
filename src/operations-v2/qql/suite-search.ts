/**
 * Answers a QQL query about suites from the suites list: QQL has no suite
 * entity, and agents ask it for suites anyway.
 */

import type { SuiteQuery } from './autocorrect.js';

const PAGE = 100;
/** Suites read per title term, or for a parent filter alone: past this the agent should narrow it. */
const MAX_SUITES = 500;

interface Suite {
  id?: number;
  title?: string;
  parent_id?: number | null;
}

export interface SuitesClient {
  suites: {
    getSuite(code: string, id: number): Promise<{ data: { result?: Suite } }>;
    getSuites(
      code: string,
      search?: string,
      limit?: number,
      offset?: number,
    ): Promise<{ data: { result?: { filtered?: number; entities?: Suite[] } } }>;
  };
}

/** Every suite the search matches, up to MAX_SUITES; undefined when there are more. */
async function listSuites(
  client: SuitesClient,
  code: string,
  text: string | undefined,
): Promise<Suite[] | undefined> {
  const out: Suite[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const r = (await client.suites.getSuites(code, text, PAGE, offset)).data.result;
    const entities = r?.entities ?? [];
    out.push(...entities);
    const filtered = r?.filtered ?? out.length;
    if (filtered > MAX_SUITES) return undefined;
    if (out.length >= filtered || entities.length === 0) return out;
  }
}

/**
 * The suites the query names, paged like a QQL answer, or undefined when the
 * query would need more suites than it is reasonable to read.
 */
export async function answerSuiteQuery(
  client: SuitesClient,
  q: SuiteQuery,
  limit: number,
  offset: number,
): Promise<{ total: number; entities: Suite[] } | undefined> {
  let found: Suite[];
  if (q.titles?.length) {
    found = [];
    for (const t of q.titles) {
      const matched = await listSuites(client, q.code, t.value);
      if (!matched) return undefined;
      // The search is a case-insensitive substring match; `=` asks for the title itself.
      found.push(...(t.op === '=' ? matched.filter((s) => s.title === t.value) : matched));
    }
  } else if (q.ids?.length) {
    const read = await Promise.all(
      q.ids.map((id) =>
        client.suites.getSuite(q.code, id).then(
          (r) => r.data.result,
          () => undefined,
        ),
      ),
    );
    found = read.filter((s): s is Suite => s !== undefined);
  } else {
    const all = await listSuites(client, q.code, undefined);
    if (!all) return undefined;
    found = all;
  }

  const byId = new Map<number, Suite>();
  for (const s of found) {
    if (s.id === undefined) continue;
    if (q.ids && !q.ids.includes(s.id)) continue;
    if (q.parent !== undefined && s.parent_id !== q.parent) continue;
    byId.set(s.id, s);
  }
  const all = [...byId.values()].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  return { total: all.length, entities: all.slice(offset, offset + limit) };
}
