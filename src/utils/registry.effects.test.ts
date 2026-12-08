/**
 * Every tool's declared effect, written out by hand.
 *
 * The annotations used to be picked from presets by the verb in the tool's
 * name, and nothing compared them with what the tool did: every upsert shipped
 * as a harmless "create" while overwriting a case's steps, and the OpenAI
 * directory review caught it before we did. This table is the comparison.
 * Adding a tool, or changing what one does, means stating its effect here —
 * on purpose, in review.
 */

import { describe, it, expect } from '@jest/globals';
import { toolRegistry, annotationsFor, type ToolEffect } from './registry.js';
import '../operations-v2/index.js';

const EXPECTED: Record<string, ToolEffect> = {
  qase_result_update: 'update',
  qase_run_publicity: 'update',
  qase_project_access_grant: 'create',
  qase_project_access_revoke: 'update',
  qase_shared_parameter_create: 'create',
  qase_shared_parameter_update: 'update',
  qase_shared_parameter_delete: 'delete',
  qase_configuration_group_create: 'create',
  qase_configuration_create: 'create',
  qase_case_create: 'create',
  qase_case_update: 'update',
  qase_suite_create: 'create',
  qase_suite_update: 'update',
  qase_run_create: 'create',
  qase_run_update: 'update',
  qase_defect_create: 'create',
  qase_defect_update: 'update',
  qase_plan_create: 'create',
  qase_plan_update: 'update',
  qase_milestone_create: 'create',
  qase_milestone_update: 'update',
  qase_environment_create: 'create',
  qase_environment_update: 'update',
  qase_shared_step_create: 'create',
  qase_shared_step_update: 'update',
  qase_custom_field_create: 'create',
  qase_custom_field_update: 'update',
  qase_api: 'read',
  qase_attachment_delete: 'delete',
  qase_attachment_upload: 'create',
  qase_case_bulk_create: 'create',
  qase_case_delete: 'delete',
  qase_case_upsert: 'read',
  qase_ci_report: 'upsert',
  qase_custom_field_delete: 'delete',
  qase_custom_field_upsert: 'read',
  qase_defect_delete: 'delete',
  qase_defect_upsert: 'read',
  qase_discover_tools: 'read',
  qase_environment_delete: 'delete',
  qase_environment_upsert: 'read',
  qase_external_issue_link: 'update',
  qase_get: 'read',
  qase_list: 'read',
  qase_milestone_delete: 'delete',
  qase_milestone_upsert: 'read',
  qase_plan_delete: 'delete',
  qase_plan_upsert: 'read',
  qase_project_context: 'read',
  qase_project_create: 'create',
  qase_project_delete: 'delete',
  qase_regression_run: 'create',
  qase_result_delete: 'delete',
  qase_result_record: 'upsert',
  qase_review_bulk_create: 'create',
  qase_review_create: 'create',
  qase_review_delete: 'delete',
  qase_review_list: 'read',
  qase_review_update: 'update',
  qase_run_complete: 'update',
  qase_run_delete: 'delete',
  qase_run_upsert: 'read',
  qase_shared_step_delete: 'delete',
  qase_shared_step_upsert: 'read',
  qase_suite_delete: 'delete',
  qase_suite_upsert: 'read',
  qase_tool_help: 'read',
  qase_triage_defect: 'create',
  qql_help: 'read',
  qql_search: 'read',
};

/** Tools that reach past the workspace: a public link anyone can open. */
const OPEN_WORLD = ['qase_run_publicity'];

/** Removals too large to let a model confirm on its own. */
const STRICT = ['qase_custom_field_delete', 'qase_project_delete'];

const names = () => toolRegistry.getDefinitions().map((t) => t.name);

describe('declared tool effects', () => {
  it('covers every registered tool, and only those', () => {
    expect(names()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s does %s', (name, effect) => {
    expect(toolRegistry.getEffect(name)).toBe(effect);
    expect(toolRegistry.getTool(name)?.annotations).toEqual({
      ...annotationsFor(effect),
      ...(OPEN_WORLD.includes(name) && { openWorldHint: true }),
    });
  });

  it('marks every tool that can overwrite or remove data as destructive', () => {
    for (const name of names()) {
      const effect = toolRegistry.getEffect(name)!;
      const destructive = toolRegistry.getTool(name)?.annotations?.destructiveHint;
      expect([name, destructive]).toEqual([name, !['read', 'create'].includes(effect)]);
    }
  });

  // The findings the OpenAI validator reported, kept as a regression check.
  it.each([
    'qase_review_update',
    'qase_external_issue_link',
    // A project that updates cases from results lets a result overwrite its case.
    'qase_result_record',
    'qase_ci_report',
  ])('%s is no longer published as non-destructive', (name) => {
    expect(toolRegistry.getTool(name)?.annotations?.destructiveHint).toBe(true);
  });
});

describe('open world', () => {
  it('is declared only for tools that expose data outside the workspace', () => {
    for (const name of names()) {
      const open = toolRegistry.getTool(name)?.annotations?.openWorldHint;
      expect([name, open]).toEqual([name, OPEN_WORLD.includes(name)]);
    }
  });
});

describe('descriptions', () => {
  // qase_run_complete is a reporting state, not a lock; the validator read the
  // contradiction as an unclear description on both tools.
  it('never promise that completing a run stops it accepting results', () => {
    for (const name of names()) {
      const text = `${toolRegistry.getTool(name)?.description} ${toolRegistry.getHelp(name) ?? ''}`;
      expect([name, /stop\w* (a run from )?accepting results/i.test(text)]).toEqual([name, false]);
    }
  });
});

describe('server-side confirmation', () => {
  it('is required for deletes and nothing else', () => {
    for (const name of names()) {
      const gated = toolRegistry.getConfirmation(name) !== undefined;
      expect([name, gated]).toEqual([name, EXPECTED[name] === 'delete']);
    }
  });

  it('never falls back to a token for a project or a workspace-wide field', () => {
    for (const name of names()) {
      const policy = toolRegistry.getConfirmation(name);
      if (!policy) continue;
      expect([name, policy]).toEqual([name, STRICT.includes(name) ? 'strict' : 'token-fallback']);
    }
  });

  it('advertises confirm_token exactly where a token can be issued', () => {
    for (const t of toolRegistry.getTools()) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, unknown>;
      const fallback = toolRegistry.getConfirmation(t.name) === 'token-fallback';
      expect([t.name, 'confirm_token' in props]).toEqual([t.name, fallback]);
    }
  });
});
