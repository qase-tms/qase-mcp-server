import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { z } from 'zod';
import { ToolRegistry, DEPRECATION_META_KEY, type Deprecation } from './registry.js';

describe('deprecated tools in the registry', () => {
  let registry: ToolRegistry;
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

  const register = (name: string, title: string, deprecated?: Deprecation) =>
    registry.register({
      name,
      title,
      description: `Does the ${name} thing. Cost: none.`,
      schema: z.object({}),
      handler: async () => ({}),
      effect: 'read',
      ...(deprecated && { deprecated }),
    });

  beforeEach(() => {
    registry = new ToolRegistry();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => consoleErrorSpy.mockRestore());

  it('marks a deprecated tool on the wire', () => {
    register('old_tool', 'Old tool', { replacedBy: ['new_tool'], hint: () => 'new_tool {}' });
    const wire = registry.getTools().find((t) => t.name === 'old_tool')!;

    expect(wire.title).toBe('Old tool (deprecated)');
    expect(wire.description).toBe(
      'DEPRECATED — use new_tool instead; it stops working in 4.0.0. Does the old_tool thing. Cost: none.',
    );
    expect(wire._meta).toEqual({ [DEPRECATION_META_KEY]: { replaced_by: ['new_tool'] } });
    expect(registry.getDeprecation('old_tool')?.replacedBy).toEqual(['new_tool']);
  });

  it('names every replacement when there are several', () => {
    register('old_tool', 'Old tool', { replacedBy: ['a_create', 'a_update'], hint: () => '' });
    expect(registry.getTool('old_tool')!.description).toMatch(
      /^DEPRECATED — use a_create \/ a_update instead;/,
    );
  });

  it('leaves a current tool untouched', () => {
    register('cur_tool', 'Current tool');
    const wire = registry.getTools().find((t) => t.name === 'cur_tool')!;

    expect(wire.title).toBe('Current tool');
    expect(wire._meta).toBeUndefined();
    expect(registry.getDeprecation('cur_tool')).toBeUndefined();
  });

  it('sorts deprecated tools after current ones in search', () => {
    register('a_old_tool', 'Old', { replacedBy: ['z_tool'], hint: () => '' });
    register('z_tool', 'New');
    expect(registry.searchTools('tool').map((t) => t.name)).toEqual(['z_tool', 'a_old_tool']);
  });

  it('forgets the deprecation when the tool is unregistered or the registry cleared', () => {
    register('old_tool', 'Old tool', { replacedBy: ['new_tool'], hint: () => '' });
    registry.unregister('old_tool');
    expect(registry.getDeprecation('old_tool')).toBeUndefined();

    register('old_tool', 'Old tool', { replacedBy: ['new_tool'], hint: () => '' });
    registry.clear();
    expect(registry.getDeprecation('old_tool')).toBeUndefined();
  });
});
