/**
 * The dedicated tool for a qase_api call, as a ready call: what the deprecated
 * escape hatch tells the agent to use next time.
 *
 * Keyed by method and path shape, with values read off the path itself — the
 * telemetry route template collapses a hash and an id the same way, and the
 * hint needs both back.
 */

const PROJECT_RECORDS = new Set([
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
]);
const PROJECT_LISTS = new Set([...PROJECT_RECORDS, 'configuration']);
const GLOBAL_RECORDS = new Set([
  'user',
  'author',
  'attachment',
  'custom_field',
  'shared_parameter',
]);
const GLOBAL_LISTS = new Set([...GLOBAL_RECORDS, 'project', 'system_field']);
/** Entities with their own _create / _update / _delete tools. */
const WRITABLE = new Set([
  'case',
  'suite',
  'run',
  'defect',
  'milestone',
  'plan',
  'environment',
  'shared_step',
]);

const call = (tool: string, args: Record<string, unknown>) => `${tool} ${JSON.stringify(args)}`;

/** A numeric path segment as a number, anything else as written. */
const value = (segment: string): string | number =>
  /^\d+$/.test(segment) ? Number(segment) : segment;

function projectCall(
  method: string,
  entity: string,
  rest: string[],
  code: string,
  body?: Record<string, unknown>,
): string | undefined {
  const [id, tail, extra] = rest;
  const key = entity === 'shared_step' ? 'hash' : 'id';

  if (method === 'GET') {
    if (id === undefined && PROJECT_LISTS.has(entity)) return call('qase_list', { entity, code });
    if (tail === undefined && PROJECT_RECORDS.has(entity)) {
      return call('qase_get', { entity, code, id: value(id) });
    }
    return undefined;
  }

  if (entity === 'run' && tail === 'public' && method === 'PATCH') {
    // Named only when the call said it: guessing would publish a run the agent was hiding.
    const status = body?.status;
    return call('qase_run_publicity', {
      code,
      id: value(id),
      ...(typeof status === 'boolean' && { public: status }),
    });
  }
  if (entity === 'run' && tail === 'complete')
    return call('qase_run_complete', { code, id: value(id) });
  if (entity === 'result') {
    if (method === 'PATCH' && tail !== undefined) {
      return call('qase_result_update', { code, run_id: value(id), hash: tail });
    }
    if (method === 'DELETE' && tail !== undefined) {
      return call('qase_result_delete', { code, run_id: value(id), hash: tail });
    }
    if (method === 'POST') return call('qase_result_record', { code, run_id: value(id) });
    return undefined;
  }
  if (entity === 'case' && id === 'bulk' && method === 'POST')
    return call('qase_case_bulk_create', { code });
  if (entity === 'configuration' && method === 'POST') {
    return id === 'group'
      ? call('qase_configuration_group_create', { code })
      : call('qase_configuration_create', { code });
  }
  if (!WRITABLE.has(entity) || extra !== undefined || tail !== undefined) return undefined;

  if (method === 'POST' && id === undefined) return call(`qase_${entity}_create`, { code });
  if (id === undefined) return undefined;
  if (method === 'PATCH' || method === 'PUT') {
    return call(`qase_${entity}_update`, { code, [key]: value(id) });
  }
  if (method === 'DELETE') return call(`qase_${entity}_delete`, { code, [key]: value(id) });
  return undefined;
}

function globalCall(method: string, entity: string, rest: string[]): string | undefined {
  const [id, tail] = rest;
  if (tail !== undefined) return undefined;
  if (method === 'GET') {
    if (id === undefined && GLOBAL_LISTS.has(entity)) return call('qase_list', { entity });
    if (id !== undefined && GLOBAL_RECORDS.has(entity))
      return call('qase_get', { entity, id: value(id) });
    return undefined;
  }
  if (entity !== 'custom_field' && entity !== 'shared_parameter') return undefined;
  if (method === 'POST' && id === undefined) return call(`qase_${entity}_create`, {});
  if (id === undefined) return undefined;
  if (method === 'PATCH' || method === 'PUT')
    return call(`qase_${entity}_update`, { id: value(id) });
  if (method === 'DELETE') return call(`qase_${entity}_delete`, { id: value(id) });
  return undefined;
}

export function qaseApiReplacement(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): string | undefined {
  const [version, entity, ...rest] = path.split('?')[0].split('/').filter(Boolean);
  if (version !== 'v1' || !entity) return undefined;
  const verb = method.toUpperCase();

  if (entity === 'project') {
    const [code, tail] = rest;
    if (code === undefined)
      return verb === 'GET' ? call('qase_list', { entity: 'project' }) : undefined;
    if (tail === 'access' && verb === 'POST') return call('qase_project_access_grant', { code });
    if (tail === 'access' && verb === 'DELETE') return call('qase_project_access_revoke', { code });
    if (tail === undefined && verb === 'GET') return call('qase_project_context', { code });
    return undefined;
  }
  if (GLOBAL_LISTS.has(entity)) return globalCall(verb, entity, rest);
  if (PROJECT_LISTS.has(entity) && rest.length > 0) {
    const [code, ...tail] = rest;
    return projectCall(verb, entity, tail, code, body);
  }
  return undefined;
}

export const UNMAPPED_ROUTE_HINT =
  'the dedicated tool for this endpoint — search qase_discover_tools if you do not know its name';
