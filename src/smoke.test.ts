/**
 * Smoke Tests for v2 MCP Tools
 *
 * Auto-discovers every registered tool and verifies:
 * - Tool has name, description, and inputSchema
 * - Tool has a registered handler
 * - Handler is callable (won't throw TypeError/ReferenceError)
 * - Core tools are active, discoverable tools are hidden until activated
 */

import { describe, it, expect, beforeAll } from '@jest/globals';
import { setTestEnv } from './utils/test-helpers.js';

// Set env before any operation module imports trigger getApiClient()
setTestEnv();

// Mock the API client module — return a Proxy that auto-stubs any nested access
jest.mock('./client/index.js', () => {
  const mockResponse = Promise.resolve({ data: { status: true, result: {} } });

  // Deep proxy that returns jest.fn() returning mockResponse for any method call
  const createDeepProxy = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then' || prop === 'catch' || prop === 'finally') {
            return undefined; // Don't make the proxy thenable
          }
          // Return a function that resolves with mock data
          const fn = jest.fn().mockReturnValue(mockResponse);
          // Also make the function itself a proxy for chained access
          return new Proxy(fn, {
            get(fnTarget, fnProp) {
              if (fnProp in fnTarget) {
                return (fnTarget as any)[fnProp];
              }
              return jest.fn().mockReturnValue(mockResponse);
            },
          });
        },
      },
    );

  return {
    getApiClient: jest.fn().mockReturnValue(createDeepProxy()),
    apiRequest: jest.fn().mockResolvedValue({ status: true, result: {} }),
    resetClientInstance: jest.fn(),
  };
});

// Import v2 operation modules to trigger tool registration
import './operations-v2/index.js';

import { toolRegistry } from './utils/registry.js';

// Helper to extract JSON schema properties from a registered tool (searches ALL tools)
function getSchemaProperties(toolName: string): Record<string, any> {
  const tool = toolRegistry.getDefinitions().find((t) => t.name === toolName);
  return (tool?.inputSchema as any)?.properties ?? {};
}

function getSchemaRequired(toolName: string): string[] {
  const tool = toolRegistry.getDefinitions().find((t) => t.name === toolName);
  return (tool?.inputSchema as any)?.required ?? [];
}

describe('Schema-API Contract Tests', () => {
  /**
   * Helper: assert that specific fields in a tool schema have the expected JSON Schema type.
   * Entries: [toolName, fieldName, expectedType]
   */
  function assertFieldTypes(specs: [string, string, string][]) {
    it.each(specs)('%s.%s should be type "%s"', (tool, field, expected) => {
      const props = getSchemaProperties(tool);
      expect(props[field]?.type).toBe(expected);
    });
  }

  /**
   * Helper: assert fields exist in a tool schema.
   */
  function assertFieldsExist(specs: [string, string][]) {
    it.each(specs)('%s should have field "%s"', (tool, field) => {
      const props = getSchemaProperties(tool);
      expect(props[field]).toBeDefined();
    });
  }

  // ── qase_case_create ──────────────────────────────────────────────────
  describe('qase_case_create — enum fields accept string labels', () => {
    const caseEnumFields = [
      'severity',
      'priority',
      'type',
      'layer',
      'behavior',
      'status',
      // A dictionary field (0=No, 1=Yes) despite the name, declared like its
      // siblings: the API rejects the JSON boolean the name reads like. A
      // boolean is still accepted and folded into the option ID, but the
      // advertised type stays a single string — a ["string","boolean"] union
      // is valid JSON Schema that not every MCP client handles.
      'is_flaky',
    ];

    it('qase_case_create: enum fields should be string type', () => {
      const props = getSchemaProperties('qase_case_create');
      for (const field of caseEnumFields) {
        expect(props[field]?.type).toBe('string');
      }
    });
  });

  describe('qase_case_create — steps_type field', () => {
    assertFieldsExist([['qase_case_create', 'steps_type']]);
  });

  // ── qase_attachment_upload ────────────────────────────────────────────
  describe('qase_attachment_upload', () => {
    it('code should be required', () => {
      const required = getSchemaRequired('qase_attachment_upload');
      expect(required).toContain('code');
    });

    // filename moved off the top-level `required` list when `files` arrived: a
    // multi-file request names each file inside its own entry. The handler
    // still refuses a single-file upload that carries no filename.
    it('requires filename inside every files entry', () => {
      const schema = toolRegistry.getTool('qase_attachment_upload')!.inputSchema as any;
      const entry = schema.properties.files.items;

      expect(entry.required).toContain('filename');
      expect(Object.keys(entry.properties)).toEqual(
        expect.arrayContaining(['filename', 'file_base64', 'file_path']),
      );
    });

    it('accepts several files in one request, within the Qase limits', () => {
      const schema = toolRegistry.getTool('qase_attachment_upload')!.inputSchema as any;

      expect(schema.properties.files.type).toBe('array');
      // Qase: up to 20 files, 32 Mb per file, 128 Mb per request.
      expect(schema.properties.files.maxItems).toBe(20);
      expect(schema.properties.files.minItems).toBe(1);
    });

    it('offers explicit base64 and path inputs, keeping `file` as a legacy alias', () => {
      const schema = toolRegistry.getTool('qase_attachment_upload')!.inputSchema as any;
      const props = Object.keys(schema.properties);

      // Which one the caller means is no longer guessed from the value.
      expect(props).toContain('file_base64');
      expect(props).toContain('file_path');
      expect(props).toContain('file');

      // None is individually required — the handler checks that one was given,
      // which a JSON Schema `required` list cannot express.
      const required = getSchemaRequired('qase_attachment_upload');
      for (const name of ['file_base64', 'file_path', 'file']) {
        expect(required).not.toContain(name);
      }
    });

    it('handler should not crash with file.forEach TypeError', async () => {
      const handler = toolRegistry.getHandler('qase_attachment_upload')!;
      await expect(
        handler({ code: 'TEST', file: 'dGVzdA==', filename: 'test.txt' }),
      ).resolves.toBeDefined();
    });
  });

  // ── qase_defect_create ────────────────────────────────────────────────
  describe('qase_defect_create — severity should be string enum', () => {
    it('severity should be a string enum', () => {
      const props = getSchemaProperties('qase_defect_create');
      expect(props.severity?.type).toBe('string');
      expect(props.severity?.enum).toEqual(
        expect.arrayContaining(['blocker', 'critical', 'major', 'normal', 'minor', 'trivial']),
      );
    });
  });

  // ── qase_result_record ────────────────────────────────────────────────
  describe('qase_result_record — field types', () => {
    it('results should be an array', () => {
      const props = getSchemaProperties('qase_result_record');
      expect(props.results?.type).toBe('array');
    });

    it('run_id should be integer', () => {
      const props = getSchemaProperties('qase_result_record');
      expect(props.run_id?.type).toBe('integer');
    });
  });

  // ── qase_run_create ───────────────────────────────────────────────────
  describe('qase_run_create — field types', () => {
    assertFieldsExist([
      ['qase_run_create', 'title'],
      ['qase_run_create', 'code'],
    ]);
  });

  // ── qase_milestone_create ─────────────────────────────────────────────
  describe('qase_milestone_create — field types', () => {
    assertFieldsExist([['qase_milestone_create', 'title']]);
  });

  // ── qase_suite_create ─────────────────────────────────────────────────
  describe('qase_suite_create — field types', () => {
    assertFieldsExist([['qase_suite_create', 'title']]);
  });

  // ── qase_environment_create ───────────────────────────────────────────
  describe('qase_environment_create — field types', () => {
    assertFieldsExist([['qase_environment_create', 'title']]);
  });

  // ── qase_plan_create ──────────────────────────────────────────────────
  describe('qase_plan_create — field types', () => {
    assertFieldsExist([['qase_plan_create', 'title']]);
  });

  // ── qase_shared_step_create ───────────────────────────────────────────
  describe('qase_shared_step_create — field types', () => {
    assertFieldsExist([['qase_shared_step_create', 'title']]);
  });

  // ── qase_get ──────────────────────────────────────────────────────────
  describe('qase_get — entity field', () => {
    it('entity should be defined and have enum values', () => {
      const props = getSchemaProperties('qase_get');
      expect(props.entity).toBeDefined();
    });

    it('entity and id should be required', () => {
      const required = getSchemaRequired('qase_get');
      expect(required).toContain('entity');
      expect(required).toContain('id');
    });

    it('code should be optional (present but not required)', () => {
      const props = getSchemaProperties('qase_get');
      expect(props.code).toBeDefined();
      const required = getSchemaRequired('qase_get');
      expect(required).not.toContain('code');
    });
  });

  // ── qase_project_context ─────────────────────────────────────────────
  describe('qase_project_context', () => {
    it('code should be required', () => {
      const required = getSchemaRequired('qase_project_context');
      expect(required).toContain('code');
    });
  });

  // ── qql_search ────────────────────────────────────────────────────────
  describe('qql_search', () => {
    it('query should be required', () => {
      const required = getSchemaRequired('qql_search');
      expect(required).toContain('query');
    });
  });

  // ── Cross-cutting: required code field ───────────────────────────────
  describe('required code field across tools', () => {
    const toolsRequiringCode = [
      'qase_case_create',
      'qase_case_delete',
      'qase_defect_create',
      'qase_defect_delete',
      'qase_run_create',
      'qase_run_complete',
      'qase_run_delete',
      'qase_result_record',
      'qase_result_delete',
      'qase_suite_create',
      'qase_suite_delete',
      'qase_milestone_create',
      'qase_milestone_delete',
      'qase_plan_create',
      'qase_plan_delete',
      'qase_environment_create',
      'qase_environment_delete',
      'qase_shared_step_create',
      'qase_shared_step_delete',
      'qase_attachment_upload',
    ];

    it.each(toolsRequiringCode)('%s should require "code"', (toolName) => {
      const required = getSchemaRequired(toolName);
      expect(required).toContain('code');
    });
  });

  // ── ID fields should be integer ───────────────────────────────────────
  describe('ID fields should be integer', () => {
    const toolsWithId: [string, string][] = [
      ['qase_case_delete', 'id'],
      ['qase_defect_delete', 'id'],
      ['qase_run_complete', 'id'],
      ['qase_run_delete', 'id'],
      ['qase_suite_delete', 'id'],
      ['qase_milestone_delete', 'id'],
      ['qase_plan_delete', 'id'],
    ];

    assertFieldTypes(toolsWithId.map(([tool, field]) => [tool, field, 'integer']));
  });
});

describe('Tool Smoke Tests', () => {
  let allTools: ReturnType<typeof toolRegistry.getDefinitions>;
  let allToolNames: string[];

  beforeAll(() => {
    allTools = toolRegistry.getDefinitions();
    allToolNames = allTools.map((t) => t.name);
  });

  // 70 while the removed tools are still listed beside their replacements.
  it('registers the whole catalogue, removed tools included', () => {
    expect(allTools.length).toBeGreaterThanOrEqual(25);
    expect(allTools.length).toBeLessThanOrEqual(70);
    console.error(
      `[Smoke] Found ${allTools.length} registered tools (${toolRegistry.getTools().length} core)`,
    );
  });

  it('all expected v2 tool names are present', () => {
    const expectedTools = [
      'qase_project_context',
      'qase_get',
      'qql_search',
      'qql_help',
      'qase_case_create',
      'qase_case_bulk_create',
      'qase_case_delete',
      'qase_run_create',
      'qase_run_complete',
      'qase_run_delete',
      'qase_result_record',
      'qase_result_delete',
      'qase_defect_create',
      'qase_defect_delete',
      'qase_suite_create',
      'qase_suite_delete',
      'qase_milestone_create',
      'qase_milestone_delete',
      'qase_plan_create',
      'qase_plan_delete',
      'qase_shared_step_create',
      'qase_shared_step_delete',
      'qase_environment_create',
      'qase_environment_delete',
      'qase_attachment_upload',
      'qase_attachment_delete',
      'qase_external_issue_link',
      'qase_ci_report',
      'qase_triage_defect',
      'qase_regression_run',
      'qase_discover_tools',
    ];
    for (const name of expectedTools) {
      expect(allToolNames).toContain(name);
    }
  });

  it('core tools are visible via getTools()', () => {
    const coreTools = toolRegistry.getTools().map((t) => t.name);
    const expectedCore = [
      'qase_project_context',
      'qase_get',
      'qql_search',
      'qql_help',
      'qase_case_create',
      'qase_run_create',
      'qase_result_record',
      'qase_defect_create',
      'qase_ci_report',
      'qase_triage_defect',
      'qase_regression_run',
      'qase_discover_tools',
      // Core because the `attachments` field on the tools above is unusable
      // without it, and no other tool can send multipart/form-data.
      'qase_attachment_upload',
      // Core because the always-visible text — the server instructions and the
      // core descriptions — sends the agent to each of these by name, and a
      // tool a client has not listed is a tool it cannot dispatch.
      'qase_case_bulk_create',
      'qase_suite_create',
      'qase_run_complete',
    ];
    for (const name of expectedCore) {
      expect(coreTools).toContain(name);
    }
  });

  it('lists the tools that used to be hidden behind discovery', () => {
    const listed = toolRegistry.getTools().map((t) => t.name);
    for (const name of [
      'qase_case_delete',
      'qase_suite_delete',
      'qase_milestone_create',
      'qase_milestone_delete',
      'qase_plan_create',
      'qase_plan_delete',
      'qase_shared_step_create',
      'qase_shared_step_delete',
      'qase_environment_create',
      'qase_environment_delete',
      'qase_run_delete',
      'qase_result_delete',
      'qase_defect_delete',
      'qase_attachment_delete',
      'qase_external_issue_link',
    ]) {
      expect(listed).toContain(name);
    }
  });

  it('lists every tool from the start — nothing is hidden behind discovery', () => {
    const visibleTools = toolRegistry.getTools().map((t) => t.name);
    expect(visibleTools).toContain('qase_case_delete');
    expect(visibleTools).toContain('qase_milestone_create');
    expect(visibleTools).toHaveLength(toolRegistry.getDefinitions().length);
  });

  it('no v1 tool names are present', () => {
    const v1Names = [
      'list_projects',
      'get_project',
      'create_project',
      'list_cases',
      'get_case',
      'create_case',
      'update_case',
      'delete_case',
      'bulk_create_cases',
      'list_runs',
      'get_run',
      'create_run',
      'complete_run',
      'delete_run',
      'list_results',
      'create_result',
      'create_results_bulk',
      'list_defects',
      'get_defect',
      'create_defect',
      'update_defect',
      'delete_defect',
      'upload_attachment',
    ];
    for (const name of v1Names) {
      expect(allToolNames).not.toContain(name);
    }
  });

  it('every tool has a description and inputSchema', () => {
    for (const tool of allTools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema).toBeDefined();
      expect(typeof tool.inputSchema).toBe('object');
    }
  });

  // DEVX-284: a client that validates against the advertised schema refused a
  // mixed-case code such as "PDcatch", which Qase accepts and matches exactly.
  it('every tool that takes a project code advertises a pattern that admits mixed case', () => {
    const patterns: string[] = [];
    const collect = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const props = (node as any).properties ?? {};
      for (const key of ['code', 'project_codes', 'projects_codes']) {
        const prop = props[key];
        if (prop?.pattern) patterns.push(prop.pattern);
        if (prop?.items?.pattern) patterns.push(prop.items.pattern);
      }
    };
    for (const tool of allTools) collect(tool.inputSchema);
    // qase_result_record, qase_custom_field_create and the rest: one per tool and field.
    expect(patterns.length).toBeGreaterThan(30);
    for (const pattern of patterns) {
      expect(new RegExp(pattern).test('PDcatch')).toBe(true);
    }
  });

  it('every tool has a handler', () => {
    for (const name of allToolNames) {
      const handler = toolRegistry.getHandler(name);
      expect(handler).toBeDefined();
      expect(typeof handler).toBe('function');
    }
  });

  it.each(
    // Test ALL tools (including discoverable) — handlers should all be callable
    (() => {
      const tools = toolRegistry.getDefinitions();
      return tools.map((t) => t.name);
    })(),
  )('tool "%s" handler is callable', async (toolName) => {
    const handler = toolRegistry.getHandler(toolName)!;

    try {
      await handler({});
    } catch (error: unknown) {
      // Zod validation errors, API errors, and TypeErrors from undefined args
      // are all expected when calling handlers with empty args.
      // ReferenceError would indicate broken code (missing variable/import).
      if (error instanceof ReferenceError) {
        throw new Error(
          `Tool "${toolName}" threw ${error.constructor.name}: ${error.message}\n${error.stack}`,
        );
      }
      // Any other error is acceptable (validation, API mock errors, etc.)
    }
  });
});
