/**
 * Agents name the project `project` or `project_code` on every tool, not only
 * on qase_get and qase_list (seen in the logs 2026-12-09: qase_case_update and
 * qase_project_context), and some leave it out, which reached the API client as
 * "Required parameter code was null or undefined when calling getProject."
 */

import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { z } from 'zod';
import { toolRegistry } from './registry.js';

const handler = jest.fn(async (args: unknown) => args);

function register(name: string, schema: z.ZodObject) {
  toolRegistry.register({
    name,
    title: name,
    description: name,
    schema,
    effect: 'update',
    handler,
  });
  return toolRegistry.getHandler(name)!;
}

afterEach(() => {
  handler.mockClear();
  for (const name of ['qase_test_code', 'qase_test_optional', 'qase_test_project']) {
    toolRegistry.unregister(name);
  }
});

describe('the project code under another name', () => {
  it.each(['project', 'project_code'])('reads `%s` as `code`', async (alias) => {
    const call = register('qase_test_code', z.object({ code: z.string(), id: z.number() }));

    await call({ [alias]: 'DEMO', id: 3 });

    expect(handler).toHaveBeenCalledWith({ code: 'DEMO', id: 3 });
  });

  it('keeps `code` when both are given', async () => {
    const call = register('qase_test_code', z.object({ code: z.string() }));

    await call({ code: 'DEMO', project: 'OTHER' });

    expect(handler).toHaveBeenCalledWith({ code: 'DEMO', project: 'OTHER' });
  });

  it('leaves a tool that has its own `project` argument alone', async () => {
    const call = register(
      'qase_test_project',
      z.object({ code: z.string().optional(), project: z.string() }),
    );

    await call({ project: 'DEMO' });

    expect(handler).toHaveBeenCalledWith({ project: 'DEMO' });
  });
});

describe('a missing project code', () => {
  it('is refused before the handler, naming the argument', async () => {
    const call = register('qase_test_code', z.object({ code: z.string(), id: z.number() }));

    await expect(call({ id: 3 })).rejects.toThrow(/^Project code is required/);
    expect(handler).not.toHaveBeenCalled();
  });

  it('is fine where the code is optional', async () => {
    const call = register('qase_test_optional', z.object({ code: z.string().optional() }));

    await call({});

    expect(handler).toHaveBeenCalledWith({});
  });
});
