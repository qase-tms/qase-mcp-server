/**
 * qase_tool_help: the long documentation of a tool, read on demand.
 *
 * Every byte of a tool's description is sent to the model on every request.
 * The description therefore says what a tool is for and what it costs, and
 * the rest — the traps, the limits, the field semantics — lives in `help`,
 * fetched once when the agent first reaches for the tool.
 */

import { describe, it, expect } from '@jest/globals';
import { toolRegistry } from '../../utils/registry.js';
import '../index.js';

const call = async (args: Record<string, unknown>) =>
  (await toolRegistry.getHandler('qase_tool_help')!(args)) as Record<string, unknown>;

describe('qase_tool_help', () => {
  it('is a core tool, visible without discovery', () => {
    expect(toolRegistry.getTools().map((t) => t.name)).toContain('qase_tool_help');
  });

  it('returns the long documentation of a tool by name', async () => {
    const r = await call({ tool: 'qase_attachment_upload' });

    expect(r.tool).toBe('qase_attachment_upload');
    expect(typeof r.help).toBe('string');
    // The long text carries what the short description deliberately leaves out.
    expect(r.help as string).toContain('32 MB');
  });

  it.each([
    'mcp__qase__qase_attachment_upload',
    'mcp__qase-hosted__qase_attachment_upload',
    // Seen in the server logs (2026-12-04): a client that prefixes its server name with a dash.
    'qase-mcp-qase_attachment_upload',
  ])('finds the tool when the name carries a client prefix (%s)', async (name) => {
    const r = await call({ tool: name });
    expect(r.tool).toBe('qase_attachment_upload');
  });

  it('says a removed tool is removed and what replaces it', async () => {
    toolRegistry.registerRemoved('qase_test_old_help', 'Old', {
      replacedBy: ['qase_get'],
      hint: () => 'qase_get {}',
    });
    try {
      const r = await call({ tool: 'qase_test_old_help' });
      expect(r.removed).toEqual({ replaced_by: ['qase_get'] });
      expect(r.help).toBe('REMOVED in 4.0.0 — calling it changes nothing. Use qase_get.');
    } finally {
      toolRegistry.unregister('qase_test_old_help');
    }
  });

  it('names the available tools when asked about one that does not exist', async () => {
    await expect(call({ tool: 'qase_nope' })).rejects.toThrow(/qase_attachment_upload/);
  });
});

describe('every tool', () => {
  it('has help, and the help says more than the description', () => {
    const thin = toolRegistry
      .getDefinitions()
      // The help tool is its own documentation; everything else must say more in help.
      .filter((t) => t.name !== 'qase_tool_help')
      // A removed tool's help is its one-line notice.
      .filter((t) => !toolRegistry.getRemoval(t.name))
      .map((t) => ({
        name: t.name,
        help: toolRegistry.getHelp(t.name),
        description: t.description ?? '',
      }))
      .filter((t) => !t.help || t.help.length <= t.description.length)
      .map((t) => t.name);

    expect(thin).toEqual([]);
  });
});
