/**
 * Answers a QQL query about suites from the suites list: QQL has no suite
 * entity, and agents ask it for suites anyway.
 */

import type { CaseSuiteQuery, SuiteQuery } from './autocorrect.js';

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

/** Suites matching any title condition; `=` asks for the title itself. */
async function byTitles(
  client: SuitesClient,
  q: SuiteQuery,
  titles: NonNullable<SuiteQuery['titles']>,
): Promise<Suite[] | undefined> {
  const found: Suite[] = [];
  for (const t of titles) {
    const matched = await listSuites(client, q.code, t.value);
    if (!matched) return undefined;
    // The search is a case-insensitive substring match.
    found.push(...(t.op === '=' ? matched.filter((s) => s.title === t.value) : matched));
  }
  return found;
}

async function byIds(client: SuitesClient, code: string, ids: number[]): Promise<Suite[]> {
  const read = await Promise.all(
    ids.map((id) =>
      client.suites.getSuite(code, id).then(
        (r) => r.data.result,
        () => undefined,
      ),
    ),
  );
  return read.filter((s): s is Suite => s !== undefined);
}

function matches(q: SuiteQuery, s: Suite): s is Suite & { id: number } {
  if (s.id === undefined) return false;
  if (q.ids && !q.ids.includes(s.id)) return false;
  return q.parent === undefined || s.parent_id === q.parent;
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
  let found: Suite[] | undefined;
  if (q.titles?.length) found = await byTitles(client, q, q.titles);
  else if (q.ids?.length) found = await byIds(client, q.code, q.ids);
  else found = await listSuites(client, q.code, undefined);
  if (!found) return undefined;

  const byId = new Map<number, Suite>();
  for (const s of found) if (matches(q, s)) byId.set(s.id, s);
  const all = [...byId.values()].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  return { total: all.length, entities: all.slice(offset, offset + limit) };
}

/** Cases read across all the suites of one query: past this the agent should narrow it. */
const MAX_CASES = 1000;

interface Case {
  id?: number;
}

type CasesPage = { data: { result?: { filtered?: number; entities?: Case[] } } };

export interface CasesClient {
  cases: { getCases(...args: unknown[]): Promise<CasesPage> };
}

/** Every case directly in the suite, or undefined once `budget` would be exceeded. */
async function casesInSuite(
  client: CasesClient,
  code: string,
  suite: number,
  budget: number,
): Promise<Case[] | undefined> {
  const out: Case[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const r = (
      await client.cases.getCases(
        code,
        ...Array(2).fill(undefined),
        suite,
        ...Array(9).fill(undefined),
        PAGE,
        offset,
      )
    ).data.result;
    const entities = r?.entities ?? [];
    out.push(...entities);
    const filtered = r?.filtered ?? out.length;
    if (filtered > budget) return undefined;
    if (out.length >= filtered || entities.length === 0) return out;
  }
}

/**
 * The cases of the named suites, paged like a QQL answer, or undefined when
 * they are more than it is reasonable to read.
 */
export async function answerCaseSuiteQuery(
  client: CasesClient,
  q: CaseSuiteQuery,
  limit: number,
  offset: number,
): Promise<{ total: number; entities: Case[] } | undefined> {
  const all: Case[] = [];
  for (const suite of q.suiteIds) {
    const found = await casesInSuite(client, q.code, suite, MAX_CASES - all.length);
    if (!found) return undefined;
    all.push(...found);
  }
  all.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  return { total: all.length, entities: all.slice(offset, offset + limit) };
}
