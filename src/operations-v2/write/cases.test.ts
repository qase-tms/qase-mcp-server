/**
 * Tests for qase_case_create and qase_case_update — focused on referencing shared steps from a case.
 *
 * The API links a step to a shared step through the `shared` property holding
 * the shared step hash; on read the same link comes back as
 * `shared_step_hash`, which is what callers tend to try first.
 */

import { describe, it, expect, beforeEach, beforeAll } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockCreateCase = jest.fn();
const mockUpdateCase = jest.fn();

jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    cases: { createCase: mockCreateCase, updateCase: mockUpdateCase },
  }),
}));

import './cases.js';
import { toolRegistry } from '../../utils/registry.js';
import { __setCaseEnumCacheForTest } from '../../utils/case-enums.js';

const HASH = '9f8f0ce2660523589bfd34889c47e0647a1460c0';

function invoke(args: Record<string, unknown>) {
  const tool = args.id ? 'qase_case_update' : 'qase_case_create';
  return toolRegistry.getHandler(tool)!(args);
}

/** Steps as they were sent to the API on the last create call. */
const sentSteps = () => mockCreateCase.mock.calls[0][1].steps as Record<string, unknown>[];

beforeAll(async () => {
  await __setCaseEnumCacheForTest({
    priority: { high: 1 },
    is_flaky: { no: 0, yes: 1, '0': 0, '1': 1 },
  });
});

beforeEach(() => {
  mockCreateCase
    .mockReset()
    .mockImplementation(() => Promise.resolve({ data: { status: true, result: { id: 1 } } }));
  mockUpdateCase
    .mockReset()
    .mockImplementation(() => Promise.resolve({ data: { status: true, result: { id: 1 } } }));
});

describe('qase_case_create — shared step references', () => {
  it('passes `shared` through on a top-level step', async () => {
    await invoke({ code: 'DEMO', title: 'Case', steps: [{ shared: HASH }] });
    expect(sentSteps()[0]).toEqual({ shared: HASH });
  });

  it('accepts a step that has only `shared`, without action text', async () => {
    await invoke({ code: 'DEMO', title: 'Case', steps: [{ shared: HASH }] });
    expect(mockCreateCase).toHaveBeenCalled();
  });

  it('passes `shared` through on a nested step', async () => {
    await invoke({
      code: 'DEMO',
      title: 'Case',
      steps: [{ action: 'parent', steps: [{ shared: HASH }] }],
    });

    expect(sentSteps()[0]).toMatchObject({
      action: 'parent',
      steps: [{ shared: HASH }],
    });
  });

  it('mixes shared and inline steps in order', async () => {
    await invoke({
      code: 'DEMO',
      title: 'Case',
      steps: [{ shared: HASH }, { action: 'Regular step' }],
    });

    expect(sentSteps()).toEqual([{ shared: HASH }, { action: 'Regular step' }]);
  });
});

describe('qase_case_create — shared_step_hash alias', () => {
  // The read side of the API reports the link as `shared_step_hash`, so callers
  // reach for that name on write. The API only accepts `shared`.
  it('translates `shared_step_hash` into `shared`', async () => {
    await invoke({ code: 'DEMO', title: 'Case', steps: [{ shared_step_hash: HASH }] });

    expect(sentSteps()[0]).toEqual({ shared: HASH });
  });

  it('translates the alias on nested steps too', async () => {
    await invoke({
      code: 'DEMO',
      title: 'Case',
      steps: [{ action: 'parent', steps: [{ shared_step_hash: HASH }] }],
    });

    expect(sentSteps()[0]).toMatchObject({ steps: [{ shared: HASH }] });
  });

  it('never sends shared_step_hash to the API', async () => {
    await invoke({ code: 'DEMO', title: 'Case', steps: [{ shared_step_hash: HASH }] });

    expect(JSON.stringify(sentSteps())).not.toContain('shared_step_hash');
  });

  it('prefers `shared` when both names are given', async () => {
    await invoke({
      code: 'DEMO',
      title: 'Case',
      steps: [{ shared: HASH, shared_step_hash: 'other-hash' }],
    });

    expect(sentSteps()[0]).toEqual({ shared: HASH });
  });
});

describe('qase_case_create — regressions', () => {
  it('leaves ordinary steps untouched', async () => {
    await invoke({
      code: 'DEMO',
      title: 'Case',
      steps: [{ action: 'open page', expected_result: 'page opens', data: 'none' }],
    });

    expect(sentSteps()[0]).toEqual({
      action: 'open page',
      expected_result: 'page opens',
      data: 'none',
    });
  });

  it('still normalises enum labels', async () => {
    await invoke({ code: 'DEMO', title: 'Case', priority: 'high' });
    expect(mockCreateCase.mock.calls[0][1]).toMatchObject({ priority: 1 });
  });

  it('updates an existing case when id is given', async () => {
    await invoke({ code: 'DEMO', id: 7, title: 'Case', steps: [{ shared: HASH }] });

    expect(mockUpdateCase).toHaveBeenCalled();
    expect(mockUpdateCase.mock.calls[0][2].steps).toEqual([{ shared: HASH }]);
    expect(mockCreateCase).not.toHaveBeenCalled();
  });
});

describe('qase_case_create — is_flaky', () => {
  // is_flaky is a dictionary field (0=No, 1=Yes) like priority or severity, not
  // the JSON boolean its name suggests. The API rejects a boolean with an error
  // that names no field, so both spellings have to resolve to the option id.
  const sentFlaky = () => mockCreateCase.mock.calls[0][1].is_flaky;

  it('normalises the "yes" label to 1', async () => {
    await invoke({ code: 'DEMO', title: 'Case', is_flaky: 'yes' });
    expect(sentFlaky()).toBe(1);
  });

  it('normalises the "no" label to 0', async () => {
    await invoke({ code: 'DEMO', title: 'Case', is_flaky: 'no' });
    expect(sentFlaky()).toBe(0);
  });

  it('accepts a numeric ID as a string', async () => {
    await invoke({ code: 'DEMO', title: 'Case', is_flaky: '1' });
    expect(sentFlaky()).toBe(1);
  });

  it('coerces a boolean true to 1', async () => {
    await invoke({ code: 'DEMO', title: 'Case', is_flaky: true });
    expect(sentFlaky()).toBe(1);
  });

  it('coerces a boolean false to 0', async () => {
    await invoke({ code: 'DEMO', title: 'Case', is_flaky: false });
    expect(sentFlaky()).toBe(0);
  });

  it('never sends a boolean to the API', async () => {
    await invoke({ code: 'DEMO', title: 'Case', is_flaky: true });
    expect(typeof sentFlaky()).toBe('number');
  });

  it('leaves the field out when it is not given', async () => {
    await invoke({ code: 'DEMO', title: 'Case' });
    expect(mockCreateCase.mock.calls[0][1]).not.toHaveProperty('is_flaky');
  });
});

describe('qase_case_create — parameters', () => {
  it('sends parameters in the shape the API writes, also when copied from a read', async () => {
    await invoke({
      code: 'DEMO',
      title: 'Case',
      parameters: [
        { type: 'single', item: { title: 'browser', values: ['chrome'] } },
        { shared_id: 'sp-1' },
      ],
    });

    expect(mockCreateCase.mock.calls[0][1].parameters).toEqual([
      { title: 'browser', values: ['chrome'] },
      { shared_id: 'sp-1' },
    ]);
  });

  it('sends an empty list on update, which clears them', async () => {
    await invoke({ code: 'DEMO', id: 5, title: 'Case', parameters: [] });
    expect(mockUpdateCase.mock.calls[0][2].parameters).toEqual([]);
  });

  it('leaves the field out when it is not given, so an update keeps them', async () => {
    await invoke({ code: 'DEMO', id: 5, title: 'Case' });
    expect(mockUpdateCase.mock.calls[0][2]).not.toHaveProperty('parameters');
  });
});

// Checked on DEVX (2026-12-07): the API reads steps without steps_type as classic,
// even on a Gherkin case, and refuses `value`-only steps with "Action field is required".
describe('qase_case_update — Gherkin steps without steps_type', () => {
  const update = (args: Record<string, unknown>) =>
    toolRegistry.getHandler('qase_case_update')!(args);
  const sent = () => mockUpdateCase.mock.calls[0][2] as Record<string, unknown>;

  it('sends steps_type "gherkin" when every step has a value and none an action', async () => {
    await update({ code: 'DEMO', id: 7, steps: [{ value: 'Given a' }, { value: 'Then b' }] });
    expect(sent().steps_type).toBe('gherkin');
  });

  it.each([
    ['classic steps', { steps: [{ action: 'a' }] }],
    ['an explicit steps_type', { steps: [{ value: 'Given a' }], steps_type: 'classic' }],
    ['a mix of value and action steps', { steps: [{ value: 'Given a' }, { action: 'b' }] }],
    ['no steps', { title: 't' }],
  ])('leaves %s alone', async (_, extra) => {
    await update({ code: 'DEMO', id: 7, ...extra });
    expect(sent().steps_type).toBe((extra as { steps_type?: string }).steps_type);
  });
});

describe('qase_case_create and qase_case_update — is_muted', () => {
  // is_muted is a JSON boolean in the API, unlike is_flaky; the forms agents
  // write for a boolean are read as one before the request goes out.
  const sentCreate = () => mockCreateCase.mock.calls[0][1];
  const sentUpdate = () => mockUpdateCase.mock.calls[0][2];

  it.each([
    [true, true],
    [false, false],
    ['true', true],
    ['False', false],
    ['yes', true],
    [1, true],
    [0, false],
  ])('sends is_muted %p as %p on create', async (given, sent) => {
    await invoke({ code: 'DEMO', title: 'Case', is_muted: given });
    expect(sentCreate().is_muted).toBe(sent);
  });

  it('sends is_muted on update', async () => {
    await invoke({ code: 'DEMO', id: 7, is_muted: 'false' });
    expect(sentUpdate().is_muted).toBe(false);
  });

  it('leaves the field out when it is not given', async () => {
    await invoke({ code: 'DEMO', title: 'Case' });
    expect(sentCreate()).not.toHaveProperty('is_muted');
  });

  it.each(['qase_case_create', 'qase_case_update'])(
    'advertises is_muted as a boolean in the %s input schema',
    (name) => {
      const props = toolRegistry.getTool(name)!.inputSchema.properties as Record<
        string,
        { type?: string }
      >;
      expect(props.is_muted.type).toBe('boolean');
    },
  );
});
