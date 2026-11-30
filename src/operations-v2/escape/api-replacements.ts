/**
 * The dedicated tool for a qase_api call, as a ready call: what the deprecated
 * escape hatch tells the agent to use next time.
 *
 * Keyed by method, entity and path shape, with values read off the path itself
 * — the telemetry route template collapses a hash and an id the same way, and
 * the hint needs both back.
 */

type Args = Record<string, unknown>;

interface Route {
  code?: string;
  /** The value segments after the entity (and code), in order. */
  ids: Array<string | number>;
  body?: Args;
}

type Rule = (route: Route) => [tool: string, args: Args];

const PROJECT_RECORDS = [
  'case',
  'suite',
  'run',
  'result',
  'defect',
  'milestone',
  'plan',
  'environment',
  'shared_step',
  'review',
];
const PROJECT_LISTS = [...PROJECT_RECORDS, 'configuration'];
const GLOBAL_RECORDS = ['user', 'author', 'attachment', 'custom_field', 'shared_parameter'];
const GLOBAL_LISTS = [...GLOBAL_RECORDS, 'system_field'];
/** Entities with their own _create / _update / _delete tools. */
const WRITABLE = [
  'case',
  'suite',
  'run',
  'defect',
  'milestone',
  'plan',
  'environment',
  'shared_step',
];
const GLOBAL_WRITABLE = ['custom_field', 'shared_parameter'];
/** Path words that are part of the route, not values. */
const LITERALS = new Set(['bulk', 'public', 'complete', 'group', 'access']);

const RULES = new Map<string, Rule>();

/** Register `fn` for every method in `methods` ("PATCH|PUT") on `entity` with path `shape`. */
function rule(methods: string, entity: string, shape: string, fn: Rule): void {
  for (const method of methods.split('|')) RULES.set(`${method} ${entity} ${shape}`, fn);
}

for (const entity of PROJECT_LISTS)
  rule('GET', entity, '', ({ code }) => ['qase_list', { entity, code }]);
for (const entity of PROJECT_RECORDS) {
  rule('GET', entity, '*', ({ code, ids }) => ['qase_get', { entity, code, id: ids[0] }]);
}
for (const entity of WRITABLE) {
  const key = entity === 'shared_step' ? 'hash' : 'id';
  rule('POST', entity, '', ({ code }) => [`qase_${entity}_create`, { code }]);
  rule('PATCH|PUT', entity, '*', ({ code, ids }) => [
    `qase_${entity}_update`,
    { code, [key]: ids[0] },
  ]);
  rule('DELETE', entity, '*', ({ code, ids }) => [
    `qase_${entity}_delete`,
    { code, [key]: ids[0] },
  ]);
}
for (const entity of GLOBAL_LISTS) rule('GET', entity, '', () => ['qase_list', { entity }]);
for (const entity of GLOBAL_RECORDS) {
  rule('GET', entity, '*', ({ ids }) => ['qase_get', { entity, id: ids[0] }]);
}
for (const entity of GLOBAL_WRITABLE) {
  rule('POST', entity, '', () => [`qase_${entity}_create`, {}]);
  rule('PATCH|PUT', entity, '*', ({ ids }) => [`qase_${entity}_update`, { id: ids[0] }]);
  rule('DELETE', entity, '*', ({ ids }) => [`qase_${entity}_delete`, { id: ids[0] }]);
}

rule('GET', 'project', '', ({ code }) =>
  code ? ['qase_project_context', { code }] : ['qase_list', { entity: 'project' }],
);
rule('POST', 'project', 'access', ({ code }) => ['qase_project_access_grant', { code }]);
rule('DELETE', 'project', 'access', ({ code }) => ['qase_project_access_revoke', { code }]);
rule('PATCH', 'run', '*/public', ({ code, ids, body }) => {
  // Named only when the call said it: guessing would publish a run the agent was hiding.
  const status = body?.status;
  return [
    'qase_run_publicity',
    { code, id: ids[0], ...(typeof status === 'boolean' && { public: status }) },
  ];
});
rule('POST', 'run', '*/complete', ({ code, ids }) => ['qase_run_complete', { code, id: ids[0] }]);
rule('POST', 'result', '*', ({ code, ids }) => ['qase_result_record', { code, run_id: ids[0] }]);
rule('PATCH', 'result', '*/*', ({ code, ids }) => [
  'qase_result_update',
  { code, run_id: ids[0], hash: ids[1] },
]);
rule('DELETE', 'result', '*/*', ({ code, ids }) => [
  'qase_result_delete',
  { code, run_id: ids[0], hash: ids[1] },
]);
rule('POST', 'case', 'bulk', ({ code }) => ['qase_case_bulk_create', { code }]);
rule('POST', 'configuration', '', ({ code }) => ['qase_configuration_create', { code }]);
rule('POST', 'configuration', 'group', ({ code }) => ['qase_configuration_group_create', { code }]);

/** A numeric path segment as a number, anything else as written. */
const value = (segment: string): string | number =>
  /^\d+$/.test(segment) ? Number(segment) : segment;

export function qaseApiReplacement(method: string, path: string, body?: Args): string | undefined {
  const [version, entity, ...rest] = path.split('?')[0].split('/').filter(Boolean);
  if (version !== 'v1' || !entity) return undefined;

  // Project-scoped routes carry the project code right after the entity.
  const scoped = PROJECT_LISTS.includes(entity) || entity === 'project';
  if (scoped && PROJECT_LISTS.includes(entity) && rest.length === 0) return undefined;
  const [code, params] = scoped ? [rest[0], rest.slice(1)] : [undefined, rest];

  const shape = params.map((s) => (LITERALS.has(s) ? s : '*')).join('/');
  const found = RULES.get(`${method.toUpperCase()} ${entity} ${shape}`);
  if (!found) return undefined;

  const ids = params.filter((s) => !LITERALS.has(s)).map(value);
  const [tool, args] = found({ code, ids, body });
  return `${tool} ${JSON.stringify(args)}`;
}

export const UNMAPPED_ROUTE_HINT =
  'the dedicated tool for this endpoint — search qase_discover_tools if you do not know its name';
