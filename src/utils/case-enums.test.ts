import {
  coerceMutedBoolean,
  normalizeCaseEnums,
  __setCaseEnumCacheForTest,
  resetCaseEnumCacheForTest,
} from './case-enums.js';
import { resetCacheForTest } from '../cache/index.js';

const defaultFieldSnapshot = {
  priority: { high: 1, medium: 2, low: 3 },
  type: { functional: 8, smoke: 2, regression: 3 },
  behavior: { 'not set': 1, undefined: 1, positive: 2, negative: 3 },
  is_flaky: { no: 0, yes: 1, '0': 0, '1': 1 },
};

describe('normalizeCaseEnums', () => {
  beforeAll(() => {
    process.env.QASE_API_TOKEN = 'test-token-for-case-enums';
  });

  beforeEach(async () => {
    await resetCacheForTest();
    await resetCaseEnumCacheForTest();
    await __setCaseEnumCacheForTest(defaultFieldSnapshot);
  });

  afterAll(async () => {
    delete process.env.QASE_API_TOKEN;
    await resetCacheForTest();
  });

  it('maps slug and title values to numeric IDs', async () => {
    const payload = {
      priority: 'High',
      type: 'smoke',
      behavior: 'positive',
      severity: 'critical',
    };

    const normalized = await normalizeCaseEnums(payload);

    expect(normalized).toEqual({
      priority: 1,
      type: 2,
      behavior: 2,
      severity: 'critical',
    });
  });

  it('keeps numeric values the workspace has', async () => {
    const payload = { priority: 2, type: '3', behavior: 3 };
    const normalized = await normalizeCaseEnums(payload);
    expect(normalized).toEqual({ priority: 2, type: 3, behavior: 3 });
  });

  // The API answers an unknown value with "Allowed values: 1, 2, 3, 4" and no
  // labels, so the agent cannot tell what to send; the workspace's labels can.
  it.each([['not_set'], ['not-set'], ['NOT SET'], ['Not  set']])(
    'reads %s as the "Not set" label',
    async (value) => {
      const normalized = await normalizeCaseEnums({ behavior: value });
      expect(normalized.behavior).toBe(1);
    },
  );

  it('refuses a label the workspace does not have, naming the ones it has', async () => {
    await expect(normalizeCaseEnums({ behavior: 'dangerous' })).rejects.toThrow(
      /behavior: "dangerous" is not a value of this workspace.*not set.*positive.*negative/,
    );
  });

  it('refuses an id the workspace does not have', async () => {
    await expect(normalizeCaseEnums({ behavior: 5 })).rejects.toThrow(
      /behavior: "5" is not a value/,
    );
  });

  it('names the case in a batch', async () => {
    await expect(normalizeCaseEnums({ priority: 'super-high' }, 'cases.3')).rejects.toThrow(
      /cases\.3\.priority: "super-high"/,
    );
  });

  it('leaves a field the workspace has no options for as it is', async () => {
    const normalized = await normalizeCaseEnums({ severity: 'critical' });
    expect(normalized.severity).toBe('critical');
  });

  // is_flaky is a dictionary field (0=No, 1=Yes), not the boolean its name
  // suggests. Sending a JSON boolean fails with "The selected field value is
  // invalid. Allowed values: 0, 1." — an error that names no field, so it is
  // expensive to place inside a multi-field payload. Every spelling a caller
  // might reach for has to resolve here instead.
  it.each([
    ['yes', 1],
    ['no', 0],
    ['Yes', 1],
    ['1', 1],
    ['0', 0],
    [true, 1],
    [false, 0],
    [1, 1],
    [0, 0],
  ])('maps is_flaky %p to %p', async (input, expected) => {
    const normalized = await normalizeCaseEnums({ is_flaky: input });
    expect(normalized.is_flaky).toBe(expected);
  });

  it('leaves is_flaky absent when it was not given', async () => {
    const normalized = await normalizeCaseEnums({ title: 'Case' });
    expect(normalized).not.toHaveProperty('is_flaky');
  });

  // A boolean priority is a genuine caller mistake rather than the spelling the
  // field name invites, so it is left for the API to reject — mapping it onto
  // High silently would be worse.
  it('leaves a boolean on the other enum fields untouched', async () => {
    const normalized = await normalizeCaseEnums({ priority: true });
    expect(normalized.priority).toBe(true);
  });

  it('isolates different tenants — tokenA cannot see tokenB data', async () => {
    const original = process.env.QASE_API_TOKEN;
    try {
      process.env.QASE_API_TOKEN = 'token-a';
      await resetCaseEnumCacheForTest();
      await __setCaseEnumCacheForTest({ priority: { high: 99 } });

      process.env.QASE_API_TOKEN = 'token-b';
      await resetCaseEnumCacheForTest();
      await __setCaseEnumCacheForTest({ priority: { high: 42 } });

      const resultB = await normalizeCaseEnums({ priority: 'high' });
      expect(resultB.priority).toBe(42);

      process.env.QASE_API_TOKEN = 'token-a';
      const resultA = await normalizeCaseEnums({ priority: 'high' });
      expect(resultA.priority).toBe(99);
    } finally {
      process.env.QASE_API_TOKEN = original;
    }
  });
});

describe('normalizeCaseEnums — is_muted', () => {
  // The review tools pass arguments here without the schema, so the boolean
  // forms agents write for is_muted are read here as well.
  beforeAll(() => {
    process.env.QASE_API_TOKEN = 'test-token-for-case-enums';
  });

  beforeEach(async () => {
    await resetCacheForTest();
    await resetCaseEnumCacheForTest();
    await __setCaseEnumCacheForTest(defaultFieldSnapshot);
  });

  afterAll(async () => {
    delete process.env.QASE_API_TOKEN;
    await resetCacheForTest();
  });

  it('reads "true" and 0 as booleans and leaves a boolean as it is', async () => {
    expect(await normalizeCaseEnums({ is_muted: 'true' })).toEqual({ is_muted: true });
    expect(await normalizeCaseEnums({ is_muted: 0 })).toEqual({ is_muted: false });
    expect(await normalizeCaseEnums({ is_muted: true })).toEqual({ is_muted: true });
  });

  it('does not add is_muted when it is absent', async () => {
    expect(await normalizeCaseEnums({ priority: 'High' })).toEqual({ priority: 1 });
  });

  it.each(['maybe', 2, null, ['true']])(
    'refuses %p before the API, as the schema would',
    async (given) => {
      await expect(normalizeCaseEnums({ is_muted: given })).rejects.toThrow(
        /^is_muted: .* is not a boolean\.$/,
      );
    },
  );

  it('names the case in a list when it refuses is_muted', async () => {
    await expect(normalizeCaseEnums({ is_muted: 'maybe' }, 'cases.2')).rejects.toThrow(
      'cases.2.is_muted: "maybe" is not a boolean.',
    );
  });
});

describe('coerceMutedBoolean', () => {
  it.each([
    ['yes', true],
    [' FALSE ', false],
    ['1', true],
    [1, true],
    [0, false],
  ])('reads %p as %p', (given, expected) => {
    expect(coerceMutedBoolean(given)).toBe(expected);
  });

  it.each(['maybe', 2, null, undefined])('leaves %p for the schema to refuse', (given) => {
    expect(coerceMutedBoolean(given)).toBe(given);
  });
});
