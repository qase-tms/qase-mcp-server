/**
 * Dedicated tools for what agents could only do through qase_api: each calls
 * one client method with the arguments the API takes, and declares its effect.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const ok = (result: unknown = { id: 1 }) =>
  jest.fn().mockResolvedValue({ data: { status: true, result } });

const api = {
  results: { updateResult: ok({ hash: 'h1' }) },
  runs: { updateRunPublicity: ok({ url: 'https://app.qase.io/public/report/abc' }) },
  projects: { grantAccessToProject: ok(), revokeAccessToProject: ok() },
  sharedParameters: {
    createSharedParameter: ok({ id: 'u1' }),
    updateSharedParameter: ok({ id: 'u1' }),
    deleteSharedParameter: ok({ id: 'u1' }),
    getSharedParameter: ok({ id: 'u1', parameters: [{ title: 'browser', values: ['chrome'] }] }),
  },
  configurations: { createConfigurationGroup: ok({ id: 3 }), createConfiguration: ok({ id: 4 }) },
};

jest.mock('../../client/index.js', () => ({ getApiClient: () => api }));

import '../index.js';
import { toolRegistry } from '../../utils/registry.js';

const call = (tool: string, args: Record<string, unknown>) => toolRegistry.getHandler(tool)!(args);

beforeEach(() => {
  for (const group of Object.values(api))
    for (const fn of Object.values(group)) (fn as jest.Mock).mockClear();
});

const TOOLS: Array<{
  tool: string;
  effect: string;
  args: Record<string, unknown>;
  fn: jest.Mock;
  sent: unknown[];
}> = [
  {
    tool: 'qase_result_update',
    effect: 'update',
    args: { code: 'DEMO', run_id: 5, hash: 'h1', status: 'failed', comment: 'flaky' },
    fn: api.results.updateResult,
    sent: ['DEMO', 5, 'h1', { status: 'failed', comment: 'flaky' }],
  },
  {
    tool: 'qase_run_publicity',
    effect: 'update',
    args: { code: 'DEMO', id: 5, public: true },
    fn: api.runs.updateRunPublicity,
    sent: ['DEMO', 5, { status: true }],
  },
  {
    tool: 'qase_project_access_grant',
    effect: 'create',
    args: { code: 'DEMO', member_id: 7 },
    fn: api.projects.grantAccessToProject,
    sent: ['DEMO', { member_id: 7 }],
  },
  {
    tool: 'qase_project_access_revoke',
    effect: 'update',
    args: { code: 'DEMO', member_id: 7 },
    fn: api.projects.revokeAccessToProject,
    sent: ['DEMO', { member_id: 7 }],
  },
  {
    tool: 'qase_shared_parameter_create',
    effect: 'create',
    args: {
      title: 'Browser',
      type: 'single',
      parameters: [{ title: 'browser', values: ['chrome'] }],
    },
    fn: api.sharedParameters.createSharedParameter,
    sent: [
      {
        title: 'Browser',
        type: 'single',
        parameters: [{ title: 'browser', values: ['chrome'] }],
        is_enabled_for_all_projects: false,
      },
    ],
  },
  {
    tool: 'qase_shared_parameter_update',
    effect: 'update',
    args: { id: 'u1', title: 'Browsers' },
    fn: api.sharedParameters.updateSharedParameter,
    sent: ['u1', { title: 'Browsers', parameters: [{ title: 'browser', values: ['chrome'] }] }],
  },
  {
    tool: 'qase_shared_parameter_delete',
    effect: 'delete',
    args: { id: 'u1' },
    fn: api.sharedParameters.deleteSharedParameter,
    sent: ['u1'],
  },
  {
    tool: 'qase_configuration_group_create',
    effect: 'create',
    args: { code: 'DEMO', title: 'Browser' },
    fn: api.configurations.createConfigurationGroup,
    sent: ['DEMO', { title: 'Browser' }],
  },
  {
    tool: 'qase_configuration_create',
    effect: 'create',
    args: { code: 'DEMO', group_id: 3, title: 'Chrome' },
    fn: api.configurations.createConfiguration,
    sent: ['DEMO', { group_id: 3, title: 'Chrome' }],
  },
];

describe.each(TOOLS)('$tool', ({ tool, effect, args, fn, sent }) => {
  it(`is registered as ${effect}`, () => {
    expect(toolRegistry.getEffect(tool)).toBe(effect);
  });

  it('calls the one client method with what the API takes', async () => {
    await call(tool, args);
    expect(fn).toHaveBeenCalledWith(...sent);
  });
});

describe('guards', () => {
  it('asks before deleting a shared parameter', () => {
    expect(toolRegistry.getConfirmation('qase_shared_parameter_delete')).toBe('token-fallback');
  });

  it.each([
    ['qase_result_update', { code: 'DEMO', run_id: 5, hash: 'h1' }],
    ['qase_shared_parameter_update', { id: 'u1' }],
  ])('%s refuses a call with nothing to change', async (tool, args) => {
    await expect(call(tool, args)).rejects.toThrow(/Nothing to update/);
  });

  // The API rejects an update without `parameters` ("Single type parameters
  // must contain exactly one parameter"), verified live, so the current ones are sent back.
  it('sends the current parameters back when an update leaves them out', async () => {
    await call('qase_shared_parameter_update', { id: 'u1', title: 'Browsers' });
    expect(api.sharedParameters.getSharedParameter).toHaveBeenCalledWith('u1');
  });

  it('does not read the current parameters when the update carries them', async () => {
    const parameters = [{ title: 'os', values: ['linux'] }];
    await call('qase_shared_parameter_update', { id: 'u1', parameters });
    expect(api.sharedParameters.getSharedParameter).not.toHaveBeenCalled();
    expect(api.sharedParameters.updateSharedParameter).toHaveBeenCalledWith('u1', { parameters });
  });

  it('refuses an unknown field on a new update tool', async () => {
    await expect(
      call('qase_result_update', { code: 'DEMO', run_id: 5, hash: 'h1', statuss: 'failed' }),
    ).rejects.toThrow(/Unknown field "statuss"/);
  });

  it('returns the public link of a run', async () => {
    const r = (await call('qase_run_publicity', { code: 'DEMO', id: 5, public: true })) as {
      url?: string;
    };
    expect(r.url).toBe('https://app.qase.io/public/report/abc');
  });
});
