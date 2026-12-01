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
  type ResultInput,
} from './results-v2.js';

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
