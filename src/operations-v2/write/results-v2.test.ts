/**
 * Result input → API v2 ResultCreate, reporter-style. Shapes checked against
 * the live API on 2026-12-01 (DEVX) and against qase-javascript-commons'
 * ResultTransformer.
 */

import { describe, it, expect } from '@jest/globals';
import {
  ResultInputSchema,
  toResultCreate,
  checkResults,
  needsCustomFieldTitles,
  sendResults,
  loadCustomFieldTitles,
  normalizeStatuses,
  normalizeFieldValues,
  type ResultInput,
} from './results-v2.js';
import { isRouteMissing } from '../../client/v2-fallback.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const none = new Map<string, string>();
const input = (r: Partial<ResultInput>) =>
  ResultInputSchema.parse({ title: 'Login works', status: 'passed', ...r });

describe('toResultCreate', () => {
  it('maps a result with a case', () => {
    const model = toResultCreate(
      input({
        case_id: 10,
        time_ms: 1500,
        comment: 'ok',
        stacktrace: 'T',
        attachments: ['h1'],
        defect: true,
      }),
      none,
    );
    expect(model).toMatchObject({
      title: 'Login works',
      testops_ids: [10],
      execution: { status: 'passed', duration: 1500, stacktrace: 'T' },
      message: 'ok',
      attachments: ['h1'],
      defect: true,
    });
    expect(model.id).toMatch(UUID);
  });

  it('maps a result without a case', () => {
    const model = toResultCreate(input({}), none);
    expect(model.title).toBe('Login works');
    expect(model.testops_ids ?? null).toBeNull();
  });

  it('keeps the id the caller passed', () => {
    expect(toResultCreate(input({ id: 'my-key' }), none).id).toBe('my-key');
  });

  it('gives every result its own id', () => {
    expect(toResultCreate(input({}), none).id).not.toBe(toResultCreate(input({}), none).id);
  });

  it('defaults defect to false', () => {
    expect(toResultCreate(input({}), none).defect).toBe(false);
  });

  it('sends a custom status slug as is', () => {
    expect(toResultCreate(input({ status: 'not_ready' }), none).execution.status).toBe('not_ready');
  });

  it('maps steps reporter-style, nested', () => {
    const model = toResultCreate(
      input({
        steps: [
          {
            action: 'Open',
            status: 'passed',
            steps: [{ action: 'Click', status: 'invalid', comment: 'x' }],
          },
        ],
      }),
      none,
    );
    expect(model.steps).toEqual([
      {
        data: { action: 'Open' },
        execution: { status: 'passed' },
        steps: [{ data: { action: 'Click' }, execution: { status: 'failed', comment: 'x' } }],
      },
    ]);
  });

  it('carries expected result, input data and attachments of a step', () => {
    const model = toResultCreate(
      input({
        steps: [
          {
            action: 'Submit',
            expected_result: 'Saved',
            input_data: 'a=1',
            status: 'failed',
            attachments: ['h2'],
          },
        ],
      }),
      none,
    );
    expect(model.steps![0]).toEqual({
      data: { action: 'Submit', expected_result: 'Saved', input_data: 'a=1' },
      execution: { status: 'failed', attachments: ['h2'] },
    });
  });

  it('passes fields, params and param_groups through', () => {
    const model = toResultCreate(
      input({
        fields: { priority: 'high', Browser: 'chrome' },
        params: { os: 'linux', browser: 'chrome' },
        param_groups: [['os', 'browser']],
      }),
      none,
    );
    expect(model.fields).toEqual({ priority: 'high', Browser: 'chrome' });
    expect(model.params).toEqual({ os: 'linux', browser: 'chrome' });
    expect(model.param_groups).toEqual([['os', 'browser']]);
  });

  it('maps suite to relations.suite.data titles', () => {
    const model = toResultCreate(input({ suite: ['Shop', 'Cart'] }), none);
    expect(model.relations).toEqual({ suite: { data: [{ title: 'Shop' }, { title: 'Cart' }] } });
  });

  it('converts legacy custom_field ids to titles, explicit fields winning', () => {
    const model = toResultCreate(
      input({ custom_field: { '58': 'x', '6': '7' }, fields: { Number: '9' } }),
      new Map([
        ['58', 'null probe'],
        ['6', 'Number'],
      ]),
    );
    expect(model.fields).toEqual({ 'null probe': 'x', Number: '9' });
  });
});

describe('checkResults', () => {
  it('refuses a numeric fields key', () => {
    expect(() => checkResults([input({ fields: { '58': 'x' } })], none)).toThrow(
      /custom field .*title/,
    );
  });

  it('refuses an unknown custom_field id', () => {
    expect(() =>
      checkResults([input({ custom_field: { '999': 'x' } })], new Map([['58', 'null probe']])),
    ).toThrow(/999/);
  });

  it('refuses a param group of one', () => {
    expect(() =>
      checkResults([input({ params: { browser: 'x' }, param_groups: [['browser']] })], none),
    ).toThrow(/at least two/);
  });

  it('accepts a valid batch', () => {
    expect(() => checkResults([input({ fields: { priority: 'high' } })], none)).not.toThrow();
  });
});

describe('ResultInputSchema', () => {
  it('requires title', () => {
    const parsed = ResultInputSchema.safeParse({ case_id: 10, status: 'passed' });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues[0].path).toEqual(['title']);
  });

  it('requires an action on every step', () => {
    expect(
      ResultInputSchema.safeParse({
        title: 't',
        status: 'passed',
        steps: [{ position: 1, status: 'passed' }],
      }).success,
    ).toBe(false);
  });
});

describe('needsCustomFieldTitles', () => {
  it('is true only when a result uses custom_field', () => {
    expect(needsCustomFieldTitles([input({})])).toBe(false);
    expect(needsCustomFieldTitles([input({ custom_field: { '1': 'x' } })])).toBe(true);
  });
});

describe('isRouteMissing', () => {
  const err = (status: number, data: unknown) =>
    Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } });

  it('is true for the route-miss 404', () => {
    expect(
      isRouteMissing(
        err(404, { message: 'The route api/v2/DEVX/run/1/result could not be found.' }),
      ),
    ).toBe(true);
  });

  it('is false for a run that does not exist', () => {
    expect(isRouteMissing(err(404, { status: false, errorMessage: 'Run not found' }))).toBe(false);
  });

  it('is false for other statuses', () => {
    expect(isRouteMissing(err(400, { message: 'The route x could not be found.' }))).toBe(false);
  });
});

describe('sendResults', () => {
  const routeMissing = () =>
    Promise.reject(
      Object.assign(new Error('404'), {
        isAxiosError: true,
        response: { status: 404, data: { message: 'The route api/v2/X could not be found.' } },
      }),
    );
  const client = () => ({
    resultsV2: {
      createResultV2: jest.fn((..._args: unknown[]) =>
        Promise.resolve({ data: { result: { case_id: 10, hash: 'h' } } }),
      ),
      createResultsV2: jest.fn((..._args: unknown[]) =>
        Promise.resolve({ data: { status: true } }),
      ),
    },
    results: {
      createResult: jest.fn((..._args: unknown[]) =>
        Promise.resolve({ data: { result: { case_id: 10, hash: 'v1' } } }),
      ),
      createResultBulk: jest.fn((..._args: unknown[]) =>
        Promise.resolve({ data: { status: true } }),
      ),
    },
  });
  const model = (r: Partial<ResultInput> = {}) =>
    toResultCreate(input({ case_id: 10, ...r }), none);

  it('uses the single endpoint for one result', async () => {
    const c = client();
    const out = await sendResults(c as any, 'DEMO', 5, [model()]);
    expect(c.resultsV2.createResultV2).toHaveBeenCalledWith(
      'DEMO',
      5,
      expect.objectContaining({ title: 'Login works' }),
    );
    expect(out).toEqual({ single: { case_id: 10, hash: 'h' } });
  });

  it('uses the bulk endpoint for several', async () => {
    const c = client();
    await sendResults(c as any, 'DEMO', 5, [model(), model()]);
    expect(c.resultsV2.createResultsV2).toHaveBeenCalledWith('DEMO', 5, {
      results: [expect.any(Object), expect.any(Object)],
    });
  });

  it('falls back to v1 when the v2 route is missing', async () => {
    const c = client();
    c.resultsV2.createResultsV2.mockImplementation(routeMissing as any);
    await sendResults(c as any, 'DEMO', 5, [
      model({
        time_ms: 50,
        comment: 'c',
        steps: [{ action: 'A', status: 'failed', comment: 's' }],
      }),
      model(),
    ]);
    const body = (c.results.createResultBulk.mock.calls[0] as any[])[2];
    expect(body.results[0]).toEqual({
      case_id: 10,
      status: 'passed',
      comment: 'c',
      time_ms: 50,
      defect: false,
      steps: [{ position: 1, status: 'failed', comment: 's' }],
    });
  });

  it('does not fall back when the run is not found', async () => {
    const c = client();
    c.resultsV2.createResultV2.mockImplementation((() =>
      Promise.reject(
        Object.assign(new Error('404'), {
          isAxiosError: true,
          response: { status: 404, data: { status: false, errorMessage: 'Run not found' } },
        }),
      )) as any);
    await expect(sendResults(c as any, 'DEMO', 5, [model()])).rejects.toThrow('404');
    expect(c.results.createResult).not.toHaveBeenCalled();
  });

  it('refuses a result without a case on a host without v2', async () => {
    const c = client();
    c.resultsV2.createResultV2.mockImplementation(routeMissing as any);
    await expect(
      sendResults(c as any, 'DEMO', 5, [toResultCreate(input({}), none)]),
    ).rejects.toThrow(/no API v2.*case_id/);
  });
});

describe('loadCustomFieldTitles', () => {
  it('pages through every custom field', async () => {
    const page = (ids: number[], total: number) =>
      Promise.resolve({
        data: { result: { total, entities: ids.map((id) => ({ id, title: `f${id}` })) } },
      });
    const getCustomFieldsV2 = jest
      .fn()
      .mockReturnValueOnce(page([1, 2], 3))
      .mockReturnValueOnce(page([3], 3));
    const titles = await loadCustomFieldTitles({ customFieldsV2: { getCustomFieldsV2 } } as any, 2);
    expect([...titles]).toEqual([
      ['1', 'f1'],
      ['2', 'f2'],
      ['3', 'f3'],
    ]);
  });
});

describe('review fixes — pre-flight checks', () => {
  const slugs = new Map([
    ['passed', 'passed'],
    ['failed', 'failed'],
    ['not_ready', 'not_ready'],
    ['not ready', 'not_ready'],
  ]);

  it('maps a status title to its slug, ignoring case', () => {
    const [a, b] = normalizeStatuses(
      [input({ status: 'Passed' }), input({ status: 'Not ready' })],
      slugs,
    );
    expect([a.status, b.status]).toEqual(['passed', 'not_ready']);
  });

  it('refuses an unknown status and lists the valid slugs', () => {
    expect(() => normalizeStatuses([input({ status: 'pass' })], slugs)).toThrow(
      /results\.0\.status: "pass".*passed, failed, not_ready/,
    );
  });

  it('refuses param_groups without params', () => {
    expect(() => checkResults([input({ param_groups: [['browser', 'os']] })], none)).toThrow(
      /param_groups needs params/,
    );
  });

  it('refuses a group naming a parameter params does not have', () => {
    expect(() =>
      checkResults(
        [input({ params: { browser: 'chrome' }, param_groups: [['browser', 'os']] })],
        none,
      ),
    ).toThrow(/"os"/);
  });

  it('refuses an empty parameter name', () => {
    expect(() => checkResults([input({ params: { '': 'x' } })], none)).toThrow(/empty name/);
  });
});

describe('review fixes — custom field titles', () => {
  const routeMissing = () =>
    Promise.reject(
      Object.assign(new Error('404'), {
        isAxiosError: true,
        response: {
          status: 404,
          data: { message: 'The route api/v2/custom_field could not be found.' },
        },
      }),
    );

  it('loads only case custom fields, which is all v2 resolves names against', async () => {
    const getCustomFieldsV2 = jest.fn((..._a: unknown[]) =>
      Promise.resolve({ data: { result: { total: 0, entities: [] } } }),
    );
    await loadCustomFieldTitles({ customFieldsV2: { getCustomFieldsV2 } } as any);
    expect(getCustomFieldsV2.mock.calls[0][0]).toBe('case');
  });

  it('falls back to v1 when /v2 is missing', async () => {
    const getCustomFields = jest.fn((..._a: unknown[]) =>
      Promise.resolve({ data: { result: { total: 1, entities: [{ id: 5, title: 'Browser' }] } } }),
    );
    const titles = await loadCustomFieldTitles({
      customFieldsV2: { getCustomFieldsV2: jest.fn(routeMissing) },
      customFields: { getCustomFields },
    } as any);
    expect(getCustomFields.mock.calls[0][0]).toBe('case');
    expect(titles.get('5')).toBe('Browser');
  });
});

describe('normalizeFieldValues', () => {
  const dict = new Map([
    [
      'priority',
      new Map([
        ['high', 'high'],
        ['not set', 'undefined'],
      ]),
    ],
    ['severity', new Map([['critical', 'critical']])],
    [
      'layer',
      new Map([
        ['api', 'api'],
        ['e2e', 'e2e'],
      ]),
    ],
  ]);

  it('sends a system field title as its slug', () => {
    const [r] = normalizeFieldValues(
      [input({ fields: { priority: 'High', severity: 'Critical', layer: 'API' } })],
      dict,
    );
    expect(r.fields).toEqual({ priority: 'high', severity: 'critical', layer: 'api' });
  });

  it('leaves custom fields and unknown values as they are', () => {
    const [r] = normalizeFieldValues(
      [input({ fields: { priority: 'Urgent', Browser: 'Chrome' } })],
      dict,
    );
    expect(r.fields).toEqual({ priority: 'Urgent', Browser: 'Chrome' });
  });

  it('leaves a result without fields alone', () => {
    const r = input({});
    expect(normalizeFieldValues([r], dict)[0]).toBe(r);
  });
});

describe('defect flag description', () => {
  it('says Qase files the defect itself', () => {
    const description = (ResultInputSchema.shape.defect as { description?: string }).description;
    expect(description).toMatch(/Qase files the defect itself.*qase_triage_defect/);
  });
});
