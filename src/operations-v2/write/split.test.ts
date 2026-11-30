/**
 * Every upsert split into a _create and an _update tool.
 *
 * An upsert both adds and overwrites, so it could only ever be annotated as
 * destructive — which made clients ask before every create too. The split
 * gives the create a harmless annotation and the update an honest one, and
 * the update sends only what the caller passed.
 */

import { describe, it, expect, beforeAll, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const ok = (result: unknown = { id: 1 }) =>
  jest.fn().mockResolvedValue({ data: { status: true, result } });

const api = {
  cases: { createCase: ok(), updateCase: ok() },
  suites: { createSuite: ok(), updateSuite: ok() },
  runs: { createRun: ok(), updateRun: ok() },
  defects: {
    createDefect: ok(),
    updateDefect: ok(),
    updateDefectStatus: ok(),
    resolveDefect: ok(),
  },
  plans: { createPlan: ok(), updatePlan: ok() },
  milestones: { createMilestone: ok(), updateMilestone: ok() },
  environment: { createEnvironment: ok(), updateEnvironment: ok() },
  sharedSteps: {
    createSharedStep: ok({ hash: 'abc' }),
    updateSharedStep: ok({ hash: 'abc' }),
    getSharedStep: ok({
      hash: 'abc',
      title: 'Current',
      steps: [
        {
          hash: 's1',
          action: 'a1',
          expected_result: 'e1',
          data: 'd1',
          attachments: [{ hash: 'f1' }],
          steps: [],
        },
        { hash: 's2', action: 'a2', expected_result: '', data: '', attachments: [], steps: [] },
      ],
    }),
  },
  customFields: {
    createCustomField: ok(),
    updateCustomField: ok(),
    getCustomField: ok({ id: 9, title: 'Old', entity: 0, type: 1 }),
  },
};

jest.mock('../../client/index.js', () => ({ getApiClient: () => api }));

import '../index.js';
import { toolRegistry } from '../../utils/registry.js';
import { __setCaseEnumCacheForTest } from '../../utils/case-enums.js';

const call = (tool: string, args: Record<string, unknown>) => toolRegistry.getHandler(tool)!(args);

interface Case {
  entity: string;
  create: { args: Record<string, unknown>; fn: jest.Mock };
  update: {
    args: Record<string, unknown>;
    fn: jest.Mock;
    bodyArg: number;
    body: Record<string, unknown>;
  };
  identity: Record<string, unknown>;
}

const CASES: Case[] = [
  {
    entity: 'case',
    create: { args: { code: 'DEMO', title: 'Login' }, fn: api.cases.createCase },
    update: {
      args: { code: 'DEMO', id: 5, title: 'Login v2' },
      fn: api.cases.updateCase,
      bodyArg: 2,
      body: { title: 'Login v2' },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'suite',
    create: { args: { code: 'DEMO', title: 'Auth' }, fn: api.suites.createSuite },
    update: {
      args: { code: 'DEMO', id: 5, description: 'd' },
      fn: api.suites.updateSuite,
      bodyArg: 2,
      body: { description: 'd' },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'run',
    create: { args: { code: 'DEMO', title: 'Nightly' }, fn: api.runs.createRun },
    update: {
      args: { code: 'DEMO', id: 5, title: 'Nightly 2' },
      fn: api.runs.updateRun,
      bodyArg: 2,
      body: { title: 'Nightly 2' },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'defect',
    create: {
      args: { code: 'DEMO', title: 'Boom', actual_result: 'x', severity: 'major' },
      fn: api.defects.createDefect,
    },
    update: {
      args: { code: 'DEMO', id: 5, title: 'Boom 2' },
      fn: api.defects.updateDefect,
      bodyArg: 2,
      body: { title: 'Boom 2' },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'plan',
    create: { args: { code: 'DEMO', title: 'Regression', cases: [1] }, fn: api.plans.createPlan },
    update: {
      args: { code: 'DEMO', id: 5, cases: [1, 2] },
      fn: api.plans.updatePlan,
      bodyArg: 2,
      body: { cases: [1, 2] },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'milestone',
    create: { args: { code: 'DEMO', title: 'v1' }, fn: api.milestones.createMilestone },
    update: {
      args: { code: 'DEMO', id: 5, status: 'completed' },
      fn: api.milestones.updateMilestone,
      bodyArg: 2,
      body: { status: 'completed' },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'environment',
    create: { args: { code: 'DEMO', title: 'Staging' }, fn: api.environment.createEnvironment },
    update: {
      args: { code: 'DEMO', id: 5, host: 'h' },
      fn: api.environment.updateEnvironment,
      bodyArg: 2,
      body: { host: 'h' },
    },
    identity: { code: 'DEMO', id: 5 },
  },
  {
    entity: 'shared_step',
    create: { args: { code: 'DEMO', title: 'Log in' }, fn: api.sharedSteps.createSharedStep },
    update: {
      args: { code: 'DEMO', hash: 'abc', title: 'Log in 2' },
      fn: api.sharedSteps.updateSharedStep,
      bodyArg: 2,
      body: { title: 'Log in 2' },
    },
    identity: { code: 'DEMO', hash: 'abc' },
  },
  {
    entity: 'custom_field',
    create: {
      args: { title: 'Area', entity: 'case', type: 'string' },
      fn: api.customFields.createCustomField,
    },
    update: {
      args: { id: 9, placeholder: 'p' },
      fn: api.customFields.updateCustomField,
      bodyArg: 1,
      body: { placeholder: 'p' },
    },
    identity: { id: 9 },
  },
];

beforeAll(async () => {
  await __setCaseEnumCacheForTest({ severity: { major: 3 } });
});

beforeEach(() => {
  for (const group of Object.values(api))
    for (const fn of Object.values(group)) (fn as jest.Mock).mockClear();
});

describe.each(CASES)('$entity', ({ entity, create, update, identity }) => {
  const createTool = `qase_${entity}_create`;
  const updateTool = `qase_${entity}_update`;

  it('registers _create as create and _update as update', () => {
    expect(toolRegistry.getEffect(createTool)).toBe('create');
    expect(toolRegistry.getEffect(updateTool)).toBe('update');
  });

  it('create takes no id and calls the create endpoint', async () => {
    const props = Object.keys(
      (toolRegistry.getTool(createTool)!.inputSchema.properties ?? {}) as object,
    );
    expect(props).not.toContain('id');
    expect(props).not.toContain('hash');

    await call(createTool, create.args);
    expect(create.fn).toHaveBeenCalledTimes(1);
    expect(update.fn).not.toHaveBeenCalled();
  });

  it('update requires its identity and sends only the passed fields', async () => {
    const required = toolRegistry.getTool(updateTool)!.inputSchema.required as string[];
    for (const key of Object.keys(identity)) expect(required).toContain(key);

    await call(updateTool, update.args);
    expect(create.fn).not.toHaveBeenCalled();
    expect(update.fn.mock.calls[0][update.bodyArg]).toMatchObject(update.body);
  });

  it('rejects an update with nothing to change', async () => {
    await expect(call(updateTool, identity)).rejects.toThrow(/Nothing to update/);
    expect(update.fn).not.toHaveBeenCalled();
  });

  it('upsert with a null identity creates, and sends no identity', async () => {
    const key = 'hash' in identity ? 'hash' : 'id';
    // The custom-field upsert has always parsed its arguments and refused a null id.
    if (entity === 'custom_field') {
      await expect(call(`qase_${entity}_upsert`, { ...create.args, id: null })).rejects.toThrow(
        /id/,
      );
      return;
    }
    await call(`qase_${entity}_upsert`, { ...create.args, [key]: null });
    expect(create.fn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(create.fn.mock.calls[0])).not.toContain(`"${key}"`);
    expect(
      toolRegistry.getDeprecation(`qase_${entity}_upsert`)!.hint({ ...create.args, [key]: null }),
    ).toMatch(new RegExp(`^qase_${entity}_create `));
  });

  it('refuses an update whose only fields are null', async () => {
    const field = Object.keys(update.body)[0];
    await expect(call(updateTool, { ...identity, [field]: null })).rejects.toThrow(
      /Nothing to update/,
    );
    expect(update.fn).not.toHaveBeenCalled();
  });

  it('refuses an update with a field the tool does not have', async () => {
    await expect(call(updateTool, { ...update.args, name_typo: 'x' })).rejects.toThrow(
      /Unknown field "name_typo"/,
    );
    expect(update.fn).not.toHaveBeenCalled();
  });

  it('upsert keeps working through the split functions', async () => {
    // The old upserts required a title on update too.
    await call(`qase_${entity}_upsert`, { title: 'Kept', ...update.args });
    expect(update.fn).toHaveBeenCalledTimes(1);
    await call(`qase_${entity}_upsert`, create.args);
    expect(create.fn).toHaveBeenCalledTimes(1);
  });
});

describe('special cases', () => {
  it('custom field update refuses entity and type, which are fixed at creation', async () => {
    await expect(call('qase_custom_field_update', { id: 9, type: 'number' })).rejects.toThrow(
      /cannot be changed/,
    );
    expect(api.customFields.updateCustomField).not.toHaveBeenCalled();
  });

  // The endpoint wants title and steps together, verified live: "The steps field is
  // required" for a title-only change, "The title field is required" for steps only.
  it('shared step update sends the current steps back when only the title changes', async () => {
    await call('qase_shared_step_update', { code: 'DEMO', hash: 'abc', title: 'New' });
    expect(api.sharedSteps.updateSharedStep).toHaveBeenCalledWith('DEMO', 'abc', {
      title: 'New',
      steps: [
        { action: 'a1', expected_result: 'e1', data: 'd1', attachments: ['f1'] },
        { action: 'a2', expected_result: '', data: '', attachments: [] },
      ],
    });
  });

  it('shared step update sends the current title back when only the steps change', async () => {
    const steps = [{ action: 'x' }];
    await call('qase_shared_step_update', { code: 'DEMO', hash: 'abc', steps });
    expect(api.sharedSteps.updateSharedStep).toHaveBeenCalledWith('DEMO', 'abc', {
      title: 'Current',
      steps,
    });
  });

  it('shared step update reads nothing when both are passed', async () => {
    await call('qase_shared_step_update', {
      code: 'DEMO',
      hash: 'abc',
      title: 'T',
      steps: [{ action: 'x' }],
    });
    expect(api.sharedSteps.getSharedStep).not.toHaveBeenCalled();
  });

  it('defect create requires actual_result and severity', () => {
    const required = toolRegistry.getTool('qase_defect_create')!.inputSchema.required as string[];
    expect(required).toEqual(expect.arrayContaining(['title', 'actual_result', 'severity']));
  });

  it('defect update changes fields and status in one call', async () => {
    await call('qase_defect_update', { code: 'DEMO', id: 5, title: 'T', status: 'in_progress' });
    expect(api.defects.updateDefect).toHaveBeenCalledTimes(1);
    expect(api.defects.updateDefectStatus).toHaveBeenCalledWith('DEMO', 5, {
      status: 'in_progress',
    });
  });

  it('defect update with only a null status changes nothing and says so', async () => {
    await expect(call('qase_defect_update', { code: 'DEMO', id: 5, status: null })).rejects.toThrow(
      /Nothing to update/,
    );
  });

  it('defect update resolves through the resolve endpoint', async () => {
    await call('qase_defect_update', { code: 'DEMO', id: 5, status: 'resolved' });
    expect(api.defects.resolveDefect).toHaveBeenCalledWith('DEMO', 5);
    expect(api.defects.updateDefect).not.toHaveBeenCalled();
  });
});
