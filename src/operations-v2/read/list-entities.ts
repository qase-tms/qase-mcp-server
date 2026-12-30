/**
 * What qase_list can list: per entity, where it lives, which filters the API
 * takes, which fields a compact listing keeps, and how to fetch one page.
 *
 * Filters are named as the API names them, in snake_case, and passed to the
 * client's list method by position.
 */

import { z } from 'zod';
import type { getApiClient } from '../../client/index.js';
import { withV1Fallback } from '../../client/v2-fallback.js';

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
  /** Related records the list endpoint can embed, for `include`. */
  include?: string[];
  /** Names agents use for a filter → the filter's own name. */
  aliases?: Record<string, string>;
  /** A filter → the filter the API needs alongside it. */
  requires?: Record<string, string>;
  /** Filters the endpoint cannot be called without: they are part of its path. */
  mandatory?: string[];
  /** True when the API itself lists newest first; every other list is oldest first. */
  newestFirst?: boolean;
  fetch(
    client: Client,
    code: string | undefined,
    f: Filters,
    limit: number,
    offset: number,
    include?: string,
  ): Promise<Page>;
}

const str = z.string();
/**
 * Run, result and defect statuses are lower-case slugs and the API refuses any
 * other case ("Failed", "In progress"), which agents copy from the UI.
 */
const statusSlug = z.string().transform((v) =>
  v
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_'),
);
const num = z.number().int();
const bool = z.boolean();
/** The API takes a comma-separated string; agents pass a number or an array just as often. */
const ids = (what: string) =>
  z
    .union([z.string(), num, z.array(num).min(1)])
    .transform((v) => (Array.isArray(v) ? v.join(',') : String(v)))
    .describe(`a ${what} id, or several as an array or a comma-separated string`);

/** Issue trackers the cases list can filter by. */
const ISSUE_TRACKERS = [
  'asana',
  'azure-devops',
  'clickup-app',
  'github-app',
  'gitlab-app',
  'jira-cloud',
  'jira-server',
  'linear',
  'monday',
  'redmine-app',
  'trello-app',
  'youtrack-app',
] as const;

const issueKeys = z
  .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
  .transform((v) => (Array.isArray(v) ? v : [v]))
  .describe('an issue key such as "PROJ-123", or several as an array');

const pad = (n: number) => String(n).padStart(2, '0');

/** "Y-m-d H:i:s" in UTC — the only form the result list takes, and the zone it reads it in. */
function apiDateTime(d: Date): string {
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

/** A point in time as agents write it: unix seconds, a date, a date-time, or ISO 8601. */
function toApiDateTime(v: string | number): string | undefined {
  if (typeof v === 'number' || /^\d{9,11}$/.test(v)) {
    const d = new Date(Number(v) * 1000);
    return Number.isNaN(d.getTime()) ? undefined : apiDateTime(d);
  }
  const plain = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  if (plain) {
    const [, day, h = '00', m = '00', sec = '00'] = plain;
    return `${day} ${h}:${m}:${sec}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(v)) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : apiDateTime(d);
}

const endTime = z
  .union([z.string(), num])
  .transform((v, ctx) => {
    const out = toApiDateTime(v);
    if (out === undefined) ctx.addIssue({ code: 'custom', message: 'unreadable date' });
    return out ?? '';
  })
  .describe('a UTC time as "YYYY-MM-DD HH:MM:SS"; a date, ISO 8601 or unix seconds are converted');

const startTime = z
  .union([z.string(), num])
  .transform((v, ctx) => {
    const text = toApiDateTime(v);
    const seconds = text === undefined ? NaN : Date.parse(text.replace(' ', 'T') + 'Z') / 1000;
    if (Number.isNaN(seconds)) ctx.addIssue({ code: 'custom', message: 'unreadable date' });
    return seconds;
  })
  .describe('unix seconds; a date, "YYYY-MM-DD HH:MM:SS" (UTC) or ISO 8601 are converted');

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
      external_issues_type: z.enum(ISSUE_TRACKERS),
      external_issues_ids: issueKeys,
    },
    aliases: {
      external_issue_type: 'external_issues_type',
      external_issue_ids: 'external_issues_ids',
    },
    requires: {
      external_issues_ids: 'external_issues_type',
      external_issues_type: 'external_issues_ids',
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
    include: ['external_issues'],
    fetch: (c, code, f, limit, offset, include) =>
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
          f.external_issues_type,
          f.external_issues_ids,
          include,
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
      status: statusSlug,
      milestone: num,
      environment: num,
      from_start_time: startTime,
      to_start_time: startTime,
    },
    defaultFields: ['id', 'title', 'status_text', 'start_time', 'end_time', 'stats'],
    include: ['cases'],
    fetch: (c, code, f, limit, offset, include) =>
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
          include,
        ),
      ),
  },
  result: {
    scope: 'project',
    paginated: true,
    filters: {
      status: statusSlug,
      run: ids('run'),
      case_id: ids('case'),
      member: str,
      api: bool,
      from_end_time: endTime,
      to_end_time: endTime,
    },
    // A result's own field is run_id; the list filter is run.
    aliases: { run_id: 'run' },
    defaultFields: ['hash', 'run_id', 'case_id', 'status', 'end_time', 'time_spent_ms'],
    fetch: (c, code, f, limit, offset) =>
      page(
        c.results.getResults(
          code!,
          f.status,
          f.run,
          f.case_id,
          f.member,
          // The API takes 1 or 0 and refuses true / false.
          (f.api === undefined ? undefined : Number(f.api)) as unknown as boolean,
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
    filters: {
      status: statusSlug
        .pipe(z.enum(['open', 'resolved', 'in_progress', 'invalid']))
        .describe('one of open, resolved, in_progress, invalid'),
    },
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
  review_comment: {
    scope: 'project',
    paginated: true,
    newestFirst: true,
    filters: { review_id: num },
    mandatory: ['review_id'],
    aliases: { review: 'review_id', id: 'review_id' },
    defaultFields: ['hash', 'content', 'author_uuid', 'created_at', 'attachments'],
    fetch: (c, code, f, limit, offset) =>
      page(c.reviews.getReviewComments(code!, f.review_id, limit, offset)),
  },
  configuration: {
    scope: 'project',
    paginated: false,
    filters: {},
    defaultFields: ['group_id', 'group_title', 'id', 'title'],
    // Groups of options, flattened: an agent picks a configuration, not a group.
    fetch: async (c, code) => {
      const groups = (await page(c.configurations.getConfigurations(code!))).items as Array<{
        id: number;
        title: string;
        configurations?: Array<{ id: number; title: string }>;
      }>;
      const items = groups.flatMap((g) =>
        (g.configurations ?? []).map((o) => ({
          group_id: g.id,
          group_title: g.title,
          id: o.id,
          title: o.title,
        })),
      );
      return { total: items.length, items };
    },
  },
  project: {
    scope: 'global',
    paginated: true,
    filters: {},
    defaultFields: ['code', 'title', 'counts'],
    fetch: (c, _code, _f, limit, offset) => page(c.projects.getProjects(limit, offset)),
  },
  user: {
    scope: 'global',
    paginated: true,
    filters: {},
    defaultFields: ['id', 'name', 'email', 'status'],
    fetch: (c, _code, _f, limit, offset) => page(c.users.getUsers(limit, offset)),
  },
  author: {
    scope: 'global',
    paginated: true,
    filters: { search: str, type: z.enum(['app', 'user']) },
    defaultFields: ['id', 'uuid', 'name', 'email', 'entity_type', 'is_active'],
    fetch: (c, _code, f, limit, offset) =>
      page(c.authors.getAuthors(f.search, f.type, limit, offset)),
  },
  attachment: {
    scope: 'global',
    paginated: true,
    filters: {},
    defaultFields: ['hash', 'file', 'mime', 'size'],
    fetch: (c, _code, _f, limit, offset) => page(c.attachments.getAttachments(limit, offset)),
  },
  custom_field: {
    scope: 'global',
    paginated: true,
    filters: {
      entity: z.enum(['case', 'run', 'defect']),
      type: z.enum([
        'string',
        'text',
        'number',
        'checkbox',
        'selectbox',
        'radio',
        'multiselect',
        'url',
        'user',
        'datetime',
      ]),
    },
    defaultFields: ['id', 'title', 'entity', 'type', 'is_required', 'projects_codes'],
    fetch: (c, _code, f, limit, offset) =>
      page(
        withV1Fallback<{ data: { result?: any } }>(
          () => c.customFieldsV2.getCustomFieldsV2(f.entity, f.type, limit, offset),
          () => c.customFields.getCustomFields(f.entity, f.type, limit, offset),
        ),
      ),
  },
  shared_parameter: {
    scope: 'global',
    paginated: true,
    filters: { search: str, type: z.enum(['single', 'group']) },
    defaultFields: ['id', 'title', 'type', 'project_codes'],
    // Workspace-wide, but a code narrows it to the parameters that project can use.
    fetch: (c, code, f, limit, offset) =>
      page(
        c.sharedParameters.getSharedParameters(
          limit,
          offset,
          f.search,
          f.type,
          code ? [code] : undefined,
        ),
      ),
  },
  system_field: {
    scope: 'global',
    paginated: false,
    filters: {},
    defaultFields: ['title', 'slug', 'options'],
    fetch: (c) => page(c.systemFields.getSystemFields()),
  },
} satisfies Record<string, ListEntity>;

export type ListEntityName = keyof typeof LIST_ENTITIES;
