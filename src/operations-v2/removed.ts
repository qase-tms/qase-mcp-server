/**
 * Tools removed in 4.0.0, after 14 days deprecated since 3.4.0. They stay in
 * the list for one more release so an agent working from an old prompt is
 * told the call to make instead of finding the tool gone; nothing here reaches
 * the API. The whole file goes in the release that drops them from the list.
 */

import { toolRegistry } from '../utils/registry.js';
import { noteApiCall } from '../utils/tool-telemetry.js';
import { upsertDeprecation } from './write/upsert-deprecation.js';
import { qaseApiReplacement, UNMAPPED_ROUTE_HINT } from './escape/api-replacements.js';

const UPSERTS: Array<[entity: string, title: string, key?: 'hash']> = [
  ['case', 'Create or update test case'],
  ['suite', 'Create or update suite'],
  ['run', 'Create or update test run'],
  ['defect', 'Create or update defect'],
  ['plan', 'Create or update test plan'],
  ['milestone', 'Create or update milestone'],
  ['environment', 'Create or update environment'],
  ['shared_step', 'Create or update shared step', 'hash'],
  ['custom_field', 'Create or update custom field'],
];

for (const [entity, title, key] of UPSERTS) {
  toolRegistry.registerRemoved(`qase_${entity}_upsert`, title, upsertDeprecation(entity, key));
}

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

toolRegistry.registerRemoved('qase_api', 'Call Qase API', {
  replacedBy: ['qase_list', 'qase_get'],
  hint: (args) =>
    (typeof args.path === 'string' &&
      qaseApiReplacement(
        String(args.method ?? 'GET'),
        args.path,
        args.body as Record<string, unknown> | undefined,
      )) ||
    UNMAPPED_ROUTE_HINT,
  observe: (args) => {
    if (typeof args.path !== 'string') return;
    const method = String(args.method ?? 'GET').toUpperCase();
    noteApiCall(HTTP_METHODS.has(method) ? method : 'other', args.path);
  },
});

toolRegistry.registerRemoved('qase_review_list', 'List case reviews', {
  replacedBy: ['qase_list'],
  hint: (args) => {
    const { code, limit, offset, ...filters } = args;
    const set = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined));
    return `qase_list ${JSON.stringify({
      entity: 'review',
      code,
      ...(Object.keys(set).length && { filters: set }),
      ...(limit !== undefined && { limit }),
      ...(offset !== undefined && { offset }),
    })}`;
  },
});
