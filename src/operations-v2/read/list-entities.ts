/**
 * What qase_list can list: per entity, where it lives, which filters the API
 * takes, which fields a compact listing keeps, and how to fetch one page.
 *
 * Filters are named as the API names them, in snake_case, and passed to the
 * client's list method by position.
 */

import { z } from 'zod';
import type { getApiClient } from '../../client/index.js';

type Client = ReturnType<typeof getApiClient>;
type Filters = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Page {
  /** Records matching the filters — `filtered` where the API reports it, else `total`. */
  total: number;
  items: unknown[];
}

export interface ListEntity {
  scope: 'project' | 'global';
  filters: Record<string, z.ZodType>;
  defaultFields: string[];
  /** False when the endpoint returns everything at once; paging is then done here. */
  paginated: boolean;
  fetch(
    client: Client,
    code: string | undefined,
    f: Filters,
    limit: number,
    offset: number,
  ): Promise<Page>;
}

const str = z.string();
const num = z.number().int();
const bool = z.boolean();

/** One page out of the API's `{ total, filtered, entities }` envelope. */
async function page(request: Promise<{ data: { result?: any } }>): Promise<Page> {
  const result = (await request).data.result ?? {};
  const items: unknown[] = Array.isArray(result) ? result : (result.entities ?? []);
  return { total: result.filtered ?? result.total ?? items.length, items };
}

export const LIST_ENTITIES = {
  case: {
    scope: 'project',
    paginated: true,
    filters: {
      search: str,
      milestone_id: num,
      suite_id: num,
      severity: str,
      priority: str,
      type: str,
      behavior: str,
      automation: str,
      status: str,
    },
    defaultFields: [
      'id',
      'title',
      'suite_id',
      'severity',
      'priority',
      'automation',
      'status',
      'updated_at',
    ],
    fetch: (c, code, f, limit, offset) =>
      page(
        c.cases.getCases(
          code!,
          f.search,
          f.milestone_id,
          f.suite_id,
          f.severity,
          f.priority,
          f.type,
          f.behavior,
          f.automation,
          f.status,
          undefined,
          undefined,
          undefined,
          limit,
          offset,
        ),
      ),
  },
  run: {
    scope: 'project',
    paginated: true,
    filters: {
      search: str,
      status: str,
      milestone: num,
      environment: num,
      from_start_time: num,
      to_start_time: num,
    },
    defaultFields: ['id', 'title', 'status_text', 'start_time', 'end_time', 'stats'],
    fetch: (c, code, f, limit, offset) =>
      page(
        c.runs.getRuns(
          code!,
          f.search,
          f.status,
          f.milestone,
          f.environment,
          f.from_start_time,
          f.to_start_time,
          limit,
          offset,
          undefined,
        ),
      ),
  },
  result: {
    scope: 'project',
    paginated: true,
    filters: {
      status: str,
      run: str,
      case_id: str,
      member: str,
      api: bool,
      from_end_time: str,
      to_end_time: str,
    },
    defaultFields: ['hash', 'run_id', 'case_id', 'status', 'end_time', 'time_spent_ms'],
    fetch: (c, code, f, limit, offset) =>
      page(
        c.results.getResults(
          code!,
          f.status,
          f.run,
          f.case_id,
          f.member,
          f.api,
          f.from_end_time,
          f.to_end_time,
          limit,
          offset,
        ),
      ),
  },
  defect: {
    scope: 'project',
    paginated: true,
    filters: { status: z.enum(['open', 'resolved', 'in_progress', 'invalid']) },
    defaultFields: ['id', 'title', 'status', 'severity', 'milestone_id', 'created_at'],
    fetch: (c, code, f, limit, offset) =>
      page(c.defects.getDefects(code!, f.status, limit, offset)),
  },
  suite: {
    scope: 'project',
    paginated: true,
    filters: { search: str },
    defaultFields: ['id', 'title', 'parent_id', 'cases_count'],
    fetch: (c, code, f, limit, offset) => page(c.suites.getSuites(code!, f.search, limit, offset)),
  },
  milestone: {
    scope: 'project',
    paginated: true,
    filters: { search: str },
    defaultFields: ['id', 'title', 'status', 'due_date'],
    fetch: (c, code, f, limit, offset) =>
      page(c.milestones.getMilestones(code!, f.search, limit, offset)),
  },
  plan: {
    scope: 'project',
    paginated: true,
    filters: {},
    defaultFields: ['id', 'title', 'cases_count', 'updated_at'],
    fetch: (c, code, _f, limit, offset) => page(c.plans.getPlans(code!, limit, offset)),
  },
  environment: {
    scope: 'project',
    paginated: true,
    filters: { search: str, slug: str },
    defaultFields: ['id', 'title', 'slug', 'host'],
    fetch: (c, code, f, limit, offset) =>
      page(c.environment.getEnvironments(code!, f.search, f.slug, limit, offset)),
  },
  shared_step: {
    scope: 'project',
    paginated: true,
    filters: { search: str },
    defaultFields: ['hash', 'title', 'cases_count'],
    fetch: (c, code, f, limit, offset) =>
      page(c.sharedSteps.getSharedSteps(code!, f.search, limit, offset)),
  },
  review: {
    scope: 'project',
    paginated: true,
    filters: {
      status: z.enum(['open', 'merged', 'declined']),
      type: z.enum(['create', 'edit']),
      case_id: num,
      author_uuid: str,
      reviewer_uuid: str,
      search: str,
    },
    defaultFields: ['id', 'title', 'type', 'status', 'case_id'],
    fetch: (c, code, f, limit, offset) =>
      page(
        c.reviews.getReviews(
          code!,
          f.status,
          f.type,
          f.case_id,
          f.author_uuid,
          f.reviewer_uuid,
          f.search,
          limit,
          offset,
        ),
      ),
  },
} satisfies Record<string, ListEntity>;

export type ListEntityName = keyof typeof LIST_ENTITIES;
