/**
 * Stage one of retiring qase_api, qase_review_list and the nine upserts: they
 * keep working, every surface names the replacement, and nothing current
 * sends an agent to them.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../utils/test-helpers.js';

setTestEnv();

const updateCase = jest.fn();
const getReviews = jest.fn();
jest.mock('../client/index.js', () => ({
  getApiClient: () => ({
    cases: { updateCase, createCase: jest.fn() },
    reviews: { getReviews },
    systemFields: { getSystemFields: jest.fn().mockResolvedValue({ data: { result: [] } }) },
  }),
}));

import './index.js';
import { toolRegistry } from '../utils/registry.js';
import { SERVER_INSTRUCTIONS } from '../server-instructions.js';
import { qaseApiReplacement } from './escape/api-replacements.js';

const UPSERTED = [
  'case',
  'suite',
  'run',
  'defect',
  'plan',
  'milestone',
  'environment',
  'shared_step',
  'custom_field',
];
const DEPRECATED = ['qase_api', 'qase_review_list', ...UPSERTED.map((e) => `qase_${e}_upsert`)];
const NAMED = new RegExp(`\\b(${DEPRECATED.join('|')})\\b`);

beforeEach(() => {
  updateCase.mockReset().mockResolvedValue({ data: { status: true, result: { id: 1 } } });
});

describe('the deprecated set', () => {
  it('marks exactly the 11 tools deprecated', () => {
    const marked = toolRegistry
      .getDefinitions()
      .map((t) => t.name)
      .filter((n) => toolRegistry.getDeprecation(n));
    expect(marked.sort()).toEqual([...DEPRECATED].sort());
  });

  it('peaks at 70 tools', () => {
    expect(toolRegistry.getToolCount()).toBe(70);
  });

  it.each(UPSERTED)('qase_%s_upsert is replaced by its create and update tools', (e) => {
    expect(toolRegistry.getDeprecation(`qase_${e}_upsert`)!.replacedBy).toEqual([
      `qase_${e}_create`,
      `qase_${e}_update`,
    ]);
  });
});

describe('nothing current points at a deprecated tool', () => {
  it('no current tool description or help names one', () => {
    const offenders = toolRegistry
      .getDefinitions()
      .filter((t) => !toolRegistry.getDeprecation(t.name))
      .filter((t) => NAMED.test(`${t.description} ${toolRegistry.getHelp(t.name) ?? ''}`))
      .map(
        (t) =>
          `${t.name}: ${(`${t.description} ${toolRegistry.getHelp(t.name)}`.match(NAMED) ?? [])[0]}`,
      );
    expect(offenders).toEqual([]);
  });

  it('the server instructions name none', () => {
    expect(SERVER_INSTRUCTIONS).not.toMatch(NAMED);
    expect(SERVER_INSTRUCTIONS).toContain('qase_list');
  });

  it('no prompt names one', async () => {
    const { listPrompts, getPrompt } = await import('../prompts/index.js');
    const texts = listPrompts().map((p) => {
      const args = Object.fromEntries(p.arguments.map((a: { name: string }) => [a.name, '1']));
      return JSON.stringify([p.description, getPrompt(p.name, args).messages]);
    });
    expect(texts.join('\n')).not.toMatch(NAMED);
  });
});

describe('the hint in the answer', () => {
  it('upsert still updates and hints at _update', async () => {
    const dep = toolRegistry.getDeprecation('qase_case_upsert')!;
    await toolRegistry.getHandler('qase_case_upsert')!({ code: 'DEMO', id: 1, title: 'T' });
    expect(updateCase).toHaveBeenCalledTimes(1);
    expect(dep.hint({ code: 'DEMO', id: 1, title: 'T' })).toBe(
      'qase_case_update {"code":"DEMO","id":1} with the fields to change (title)',
    );
  });

  it('upsert without an id hints at _create', () => {
    expect(
      toolRegistry.getDeprecation('qase_suite_upsert')!.hint({ code: 'DEMO', title: 'A' }),
    ).toBe('qase_suite_create {"code":"DEMO","title":"A"}');
  });

  it('shared step upsert hints by hash', () => {
    expect(
      toolRegistry
        .getDeprecation('qase_shared_step_upsert')!
        .hint({ code: 'DEMO', hash: 'abc', title: 'x' }),
    ).toBe(
      'qase_shared_step_update {"code":"DEMO","hash":"abc"} with the fields to change (title)',
    );
  });

  it('review list hints at qase_list with the same filters', () => {
    expect(
      toolRegistry
        .getDeprecation('qase_review_list')!
        .hint({ code: 'DEMO', status: 'open', limit: 10 }),
    ).toBe('qase_list {"entity":"review","code":"DEMO","filters":{"status":"open"},"limit":10}');
  });

  it('qase_api hints the dedicated tool for a known route', () => {
    expect(qaseApiReplacement('GET', '/v1/run/DEMO')).toBe(
      'qase_list {"entity":"run","code":"DEMO"}',
    );
    expect(qaseApiReplacement('GET', '/v1/case/DEMO/12')).toBe(
      'qase_get {"entity":"case","code":"DEMO","id":12}',
    );
    expect(qaseApiReplacement('PATCH', '/v1/run/DEMO/5/public', { status: false })).toBe(
      'qase_run_publicity {"code":"DEMO","id":5,"public":false}',
    );
    expect(qaseApiReplacement('PATCH', '/v1/run/DEMO/5/public')).toBe(
      'qase_run_publicity {"code":"DEMO","id":5}',
    );
    expect(qaseApiReplacement('PATCH', '/v1/result/DEMO/5/abc')).toBe(
      'qase_result_update {"code":"DEMO","run_id":5,"hash":"abc"}',
    );
    expect(qaseApiReplacement('POST', '/v1/suite/DEMO')).toBe('qase_suite_create {"code":"DEMO"}');
    expect(qaseApiReplacement('PATCH', '/v1/shared_step/DEMO/abcdef')).toBe(
      'qase_shared_step_update {"code":"DEMO","hash":"abcdef"}',
    );
    expect(qaseApiReplacement('DELETE', '/v1/defect/DEMO/3')).toBe(
      'qase_defect_delete {"code":"DEMO","id":3}',
    );
    expect(qaseApiReplacement('GET', '/v1/user')).toBe('qase_list {"entity":"user"}');
    expect(qaseApiReplacement('GET', '/v1/attachment/abc')).toBe(
      'qase_get {"entity":"attachment","id":"abc"}',
    );
    expect(qaseApiReplacement('POST', '/v1/project/DEMO/access')).toBe(
      'qase_project_access_grant {"code":"DEMO"}',
    );
    expect(qaseApiReplacement('POST', '/v1/configuration/DEMO/group')).toBe(
      'qase_configuration_group_create {"code":"DEMO"}',
    );
    expect(qaseApiReplacement('GET', '/v1/project/DEMO')).toBe(
      'qase_project_context {"code":"DEMO"}',
    );
    expect(qaseApiReplacement('GET', '/v1/unknown/x')).toBeUndefined();
    expect(qaseApiReplacement('GET', '/v2/case/DEMO/1')).toBeUndefined();
  });

  it('qase_api falls back to discovery for an unmapped route', () => {
    expect(
      toolRegistry.getDeprecation('qase_api')!.hint({ method: 'GET', path: '/v1/unknown/x' }),
    ).toBe(
      'the dedicated tool for this endpoint — search qase_discover_tools if you do not know its name',
    );
  });
});
