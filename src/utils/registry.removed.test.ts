import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { z } from 'zod';
import { ToolRegistry, DEPRECATION_META_KEY } from './registry.js';

describe('removed tools in the registry', () => {
  let registry: ToolRegistry;
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

  const removed = { replacedBy: ['a_create', 'a_update'], hint: () => 'a_create {}' };

  beforeEach(() => {
    registry = new ToolRegistry();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => consoleErrorSpy.mockRestore());

  it('lists a removed tool as read-only, naming its replacements', () => {
    registry.registerRemoved('old_tool', 'Old tool', removed);
    const wire = registry.getTools().find((t) => t.name === 'old_tool')!;

    expect(wire.title).toBe('Old tool (removed)');
    expect(wire.description).toBe(
      'REMOVED in 4.0.0 — calling it changes nothing. Use a_create or a_update.',
    );
    expect(wire.inputSchema).toEqual({ type: 'object' });
    expect(wire.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(wire._meta).toEqual({
      [DEPRECATION_META_KEY]: { removed: true, replaced_by: ['a_create', 'a_update'] },
    });
  });

  it('gives it no handler, so nothing can run it', () => {
    registry.registerRemoved('old_tool', 'Old tool', removed);
    expect(registry.getHandler('old_tool')).toBeUndefined();
    expect(registry.hasTool('old_tool')).toBe(true);
    expect(registry.getRemoval('old_tool')?.replacedBy).toEqual(['a_create', 'a_update']);
  });

  it('leaves a current tool untouched', () => {
    registry.register({
      name: 'cur_tool',
      title: 'Current tool',
      description: 'Does it.',
      schema: z.object({}),
      handler: async () => ({}),
      effect: 'read',
    });
    const wire = registry.getTools().find((t) => t.name === 'cur_tool')!;

    expect(wire.title).toBe('Current tool');
    expect(wire._meta).toBeUndefined();
    expect(registry.getRemoval('cur_tool')).toBeUndefined();
  });

  it('never offers a removed tool in search', () => {
    registry.registerRemoved('a_old_tool', 'Old', removed);
    registry.register({
      name: 'z_tool',
      title: 'New',
      description: 'A tool.',
      schema: z.object({}),
      handler: async () => ({}),
      effect: 'read',
    });
    expect(registry.searchTools('tool').map((t) => t.name)).toEqual(['z_tool']);
  });

  it('forgets the removal when the tool is unregistered or the registry cleared', () => {
    registry.registerRemoved('old_tool', 'Old tool', removed);
    registry.unregister('old_tool');
    expect(registry.getRemoval('old_tool')).toBeUndefined();

    registry.registerRemoved('old_tool', 'Old tool', removed);
    registry.clear();
    expect(registry.getRemoval('old_tool')).toBeUndefined();
  });
});
