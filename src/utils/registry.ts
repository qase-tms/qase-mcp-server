/**
 * Tool Registry System
 *
 * Centralized system for managing MCP tool registration:
 * - Register tools with Zod schemas
 * - Convert Zod schemas to JSON Schema automatically
 * - Store and retrieve tool handlers
 * - Manage tool lifecycle
 * - Every registered tool is listed; qase_discover_tools is a search over the catalogue
 */
import { Tool, ToolAnnotations } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { ToolExecutionError } from './errors.js';

const CODE_ALIASES = ['project', 'project_code'];

/**
 * Agents name the project code `project` or `project_code` on any tool, and a
 * call without it reached the API client as "Required parameter code was null".
 */
function withProjectCode(handler: ToolHandler, inputSchema: Record<string, unknown>): ToolHandler {
  const properties = (inputSchema.properties ?? {}) as Record<string, unknown>;
  if (!('code' in properties)) return handler;
  const aliases = CODE_ALIASES.filter((a) => !(a in properties));
  const required = ((inputSchema.required as string[] | undefined) ?? []).includes('code');
  return async (args) => {
    let call = args;
    if (call?.code === undefined) {
      const alias = aliases.find((a) => typeof call?.[a] === 'string');
      if (alias) {
        const { [alias]: code, ...rest } = call;
        call = { ...rest, code };
      } else if (required) {
        throw new ToolExecutionError(
          'Project code is required: pass `code`, the project code such as "DEMO".',
        );
      }
    }
    return handler(call);
  };
}

/**
 * Tool handler function type
 * Handlers receive validated arguments and return a promise
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolHandler<T = any, R = any> = (args: T) => Promise<R>;

/**
 * Tool definition for registration
 * Contains all information needed to register a tool with the MCP server
 */
/**
 * `Number.MAX_SAFE_INTEGER`, which zod emits as the bound of every integer.
 *
 * It is true — a JSON number above it loses precision in JavaScript — but it
 * is true of every integer everywhere, so repeating it on all 55 integer
 * fields spends bytes in every tool list to tell the model something that
 * never changes and that no caller of ours is anywhere near. Our integers are
 * record IDs and page sizes.
 */
const SAFE_INTEGER_BOUND = 9007199254740991;

/** Drop that bound wherever zod attached it, in place. */
function stripSafeIntegerBounds(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) stripSafeIntegerBounds(item);
    return;
  }
  if (node === null || typeof node !== 'object') return;

  const record = node as Record<string, unknown>;
  if (record.type === 'integer') {
    if (record.maximum === SAFE_INTEGER_BOUND) delete record.maximum;
    if (record.minimum === -SAFE_INTEGER_BOUND) delete record.minimum;
  }
  for (const value of Object.values(record)) stripSafeIntegerBounds(value);
}

/**
 * Sort by `name`, comparing code units rather than by locale: ListTools and
 * ListPrompts must come back in the same order on every host.
 */
function byName(a: { name: string }, b: { name: string }): number {
  if (a.name < b.name) return -1;
  return a.name > b.name ? 1 : 0;
}

/** How many partial matches a search returns when no tool matches every word. */
const PARTIAL_MATCH_LIMIT = 8;

/** JSON Schema object type for outputSchema */
export interface OutputSchema {
  type: 'object';
  properties?: Record<string, object>;
  required?: string[];
  [key: string]: unknown;
}

/**
 * What a tool does to the workspace. Annotations are derived from this, never
 * written by hand: hand-picked presets were chosen by the verb in the name, so
 * every upsert shipped as a harmless "create" while overwriting a case's steps.
 *
 * - `read`: changes nothing.
 * - `create`: only adds records; nothing that existed before is changed.
 * - `update`: changes existing records in place; earlier values can be lost.
 * - `upsert`: creates or overwrites — by its arguments, or by a project setting
 *   (a result that updates its case) — the worst case of both, so destructive
 *   and not idempotent.
 * - `delete`: removes records.
 * - `any`: the generic API escape hatch, which can do all of the above.
 */
export type ToolEffect = 'read' | 'create' | 'update' | 'upsert' | 'delete' | 'any';

/**
 * Whether the server itself asks a person before the call runs.
 *
 * Separate from the annotations on purpose: `destructiveHint` tells the CLIENT
 * to be careful and is true for every overwrite, while this gate blocks the
 * call in clients that cannot show a prompt. Tying the two together meant an
 * honest annotation on an update would have broken editing in those clients.
 *
 * - `token-fallback`: a prompt where the client can show one; elsewhere a
 *   preview plus a short-lived token the call must be repeated with.
 * - `strict`: a prompt only — for removals with a blast radius too large to
 *   let a model confirm on its own (a whole project, a workspace-wide field).
 */
export type ConfirmationPolicy = 'token-fallback' | 'strict';

const EFFECT_ANNOTATIONS: Readonly<Record<ToolEffect, ToolAnnotations>> = {
  read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  create: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  update: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  upsert: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  delete: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  // The one tool whose target is chosen by the caller rather than fixed by us.
  any: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

/** All a removed tool says about itself in the list: it does nothing, and what to use. */
export function removalNotice(removed: Deprecation): string {
  return `REMOVED in 4.0.0 — calling it changes nothing. Use ${removed.replacedBy.join(' or ')}.`;
}

/** The annotations a tool with this effect is published with. */
export function annotationsFor(effect: ToolEffect): ToolAnnotations {
  return { ...EFFECT_ANNOTATIONS[effect] };
}

/** Where a client finds the removal of a tool in its `_meta`. */
export const DEPRECATION_META_KEY = 'io.qase/deprecated';

/** A removed tool: still listed so a caller learns the replacement, but it runs nothing. */
export interface Deprecation {
  replacedBy: string[];
  /** The replacement call for these arguments, ready to copy. */
  hint: (args: Record<string, unknown>) => string;
  /** Telemetry for a call that still arrives: which qase_api routes agents keep asking for. */
  observe?: (args: Record<string, unknown>) => void;
}

export interface ToolDefinition<T extends z.ZodType = z.ZodType> {
  name: string;
  /** Human-readable name clients show in tool pickers and call confirmations */
  title: string;
  description: string;
  schema: T;
  handler: ToolHandler;
  effect: ToolEffect;
  /** Reaches past the workspace, such as a public link anyone can open. */
  openWorld?: boolean;
  /** Server-side confirmation before the handler runs; absent means none. */
  confirmation?: ConfirmationPolicy;
  /** JSON Schema describing the tool's output — enables clients to process results programmatically */
  outputSchema?: OutputSchema;
  /**
   * The long documentation, read on demand through qase_tool_help.
   *
   * `description` is sent to the model on every request, so it says what the
   * tool is for and what it costs and stops. Everything else an agent needs
   * before its first call — the traps, the limits, the field semantics — goes
   * here, where it costs nothing until it is asked for.
   */
  help?: string;
}

/**
 * Annotation hints as the MCP spec defaults them when a tool says nothing.
 * A hint equal to its default carries no information, so the wire projection
 * leaves it out — the client reads exactly the same meaning either way.
 */
const SPEC_DEFAULT_HINTS: Readonly<Record<string, boolean>> = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

/**
 * Hints sent even when they equal the default. The OpenAI plugin directory
 * rejects a tool that does not state these three as explicit booleans, so
 * the bytes saved by leaving them out cost the listing.
 */
const ALWAYS_SENT_HINTS: ReadonlySet<string> = new Set([
  'readOnlyHint',
  'destructiveHint',
  'openWorldHint',
]);

/**
 * The shape a tool takes on the wire, as opposed to the one the registry
 * stores. Every byte of `tools/list` is sent to the model on every request:
 *
 *  - hints equal to the spec defaults are dropped (see SPEC_DEFAULT_HINTS),
 *    except the ones a directory requires stated (see ALWAYS_SENT_HINTS);
 *  - `outputSchema` is dropped: no client validates results against it, and
 *    its one job here — deciding whether to attach `structuredContent` — is
 *    now done for every object result (see server.ts).
 *
 * The stored definition keeps both, because handlers and tests read it.
 */
function toWire(tool: Tool): Tool {
  const { outputSchema: _omitted, annotations, ...rest } = tool;
  if (!annotations) return rest;
  const kept = Object.fromEntries(
    Object.entries(annotations).filter(
      ([k, v]) => ALWAYS_SENT_HINTS.has(k) || SPEC_DEFAULT_HINTS[k] !== v,
    ),
  );
  return Object.keys(kept).length ? { ...rest, annotations: kept } : rest;
}

/**
 * Tool Registry Class
 * Manages the lifecycle of MCP tools with support for dynamic discovery
 */
export class ToolRegistry {
  private tools: Map<string, Tool> = new Map();
  private handlers: Map<string, ToolHandler> = new Map();
  private help: Map<string, string> = new Map();
  private effects: Map<string, ToolEffect> = new Map();
  private confirmations: Map<string, ConfirmationPolicy> = new Map();
  private deprecations: Map<string, Deprecation> = new Map();

  /**
   * Register a new tool with the registry
   *
   * @param definition - Tool definition including name, description, schema and handler
   *
   * @example
   * ```typescript
   * toolRegistry.register({
   *   name: 'list_projects',
   *   title: 'List projects',
   *   description: 'Get all projects',
   *   schema: z.object({ limit: z.number().optional() }),
   *   handler: async (args) => { ... },
   * });
   * ```
   */
  register<T extends z.ZodType>(definition: ToolDefinition<T>): void {
    const { name, title, description, schema, handler, effect, confirmation, outputSchema, help } =
      definition;
    const annotations = {
      ...annotationsFor(effect),
      ...(definition.openWorld && { openWorldHint: true }),
    };

    // Convert the Zod schema to JSON Schema for the MCP protocol.
    //
    // `io: 'input'` is what the client is being described: a field with a
    // default is optional on the way in, and a `z.preprocess` is advertised by
    // what it accepts rather than by what it produces.
    //
    // zod emits `$defs` + `$ref` for a schema that refers to itself (the test
    // step tree). That is the only way to express recursion in JSON Schema at
    // all, and the pointers are same-document, which every JSON Schema
    // implementation resolves.
    //
    // Cast through `unknown`: the conversion is value-level, and letting
    // TypeScript infer it across our deepest schemas trips "excessively deep".
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const converted = z.toJSONSchema(schema as any, { io: 'input' }) as Record<string, unknown>;

    // `$schema` says which dialect the document is written in. The tool list
    // repeats it in all 42 schemas and no client reads it, so it is dropped —
    // the MCP spec already fixes the dialect for `inputSchema`.
    const { $schema: _dialect, ...body } = converted;

    stripSafeIntegerBounds(body);

    const inputSchema: { type: 'object'; [key: string]: unknown } =
      body.type === 'object'
        ? (body as { type: 'object'; [key: string]: unknown })
        : { type: 'object', properties: {} };

    // Advertised here rather than in every tool's own schema: the server
    // strips the argument before the handler runs, so no handler declares it,
    // but a client that validates against the schema would drop it unseen.
    if (confirmation === 'token-fallback') {
      inputSchema.properties = {
        ...(inputSchema.properties as Record<string, unknown> | undefined),
        confirm_token: {
          type: 'string',
          description:
            'Only when a previous call answered with one: repeat the same call with it after the user agrees',
        },
      };
    }

    this.tools.set(name, {
      name,
      title,
      description,
      inputSchema,
      annotations,
      ...(outputSchema && { outputSchema }),
    });

    this.handlers.set(name, withProjectCode(handler, inputSchema));
    if (help) this.help.set(name, help);
    this.effects.set(name, effect);
    if (confirmation) this.confirmations.set(name, confirmation);
    else this.confirmations.delete(name);
    this.deprecations.delete(name);

    // Log registration for debugging (to stderr)
    console.error(`[Registry] Registered tool: ${name}`);
  }

  /**
   * List a removed tool without a handler. It takes any arguments, because
   * they are only read to name the replacement call; the server answers it
   * with that call instead of running anything (see utils/deprecation.ts).
   */
  registerRemoved(name: string, title: string, removed: Deprecation): void {
    const notice = removalNotice(removed);
    this.tools.set(name, {
      name,
      title: `${title} (removed)`,
      description: notice,
      inputSchema: { type: 'object' },
      annotations: annotationsFor('read'),
      _meta: { [DEPRECATION_META_KEY]: { removed: true, replaced_by: removed.replacedBy } },
    });
    this.handlers.delete(name);
    this.help.set(name, notice);
    this.effects.set(name, 'read');
    this.confirmations.delete(name);
    this.deprecations.set(name, removed);
  }

  /**
   * Every tool, in the shape it takes on the wire. Nothing is hidden: the
   * full list is what a client needs to call any of them, and a client cannot
   * be told about a list that changed on a stateless connection anyway.
   */
  getTools(): Tool[] {
    return this.getDefinitions().map(toWire);
  }

  /** The long documentation of a tool, or undefined when it has none. */
  getHelp(name: string): string | undefined {
    return this.help.get(name);
  }

  getRemoval(name: string): Deprecation | undefined {
    return this.deprecations.get(name);
  }

  getEffect(name: string): ToolEffect | undefined {
    return this.effects.get(name);
  }

  /** The server-side confirmation a tool requires, or undefined when it runs unasked. */
  getConfirmation(name: string): ConfirmationPolicy | undefined {
    return this.confirmations.get(name);
  }

  /**
   * Every tool as it was registered, with nothing projected away.
   *
   * This is what code INSIDE the server reads — search, the category filter,
   * the help index. `getTools()` is for the wire and drops annotation hints
   * that match the spec's own defaults; before the directory-required hints
   * were kept, that included `destructiveHint: true`, and reading the wire
   * shape internally therefore said
   * no tool was destructive: `qase_discover_tools` answered `category:
   * "delete"` with nothing and reported `destructive: false` for every
   * deletion it listed. The two shapes are kept apart by name so that cannot
   * be reintroduced by reaching for whichever accessor is nearest.
   */
  getDefinitions(): Tool[] {
    return Array.from(this.tools.values()).sort(byName);
  }

  /**
   * Search tools by name or description, case-insensitively, word by word.
   *
   * Tools that contain every word come back in name order. When none does,
   * the tools that contain some of the words come back instead, the most
   * words first.
   */
  searchTools(query: string): Tool[] {
    // Match on words rather than on the whole string: a caller asking for
    // "delete project" means both words, and that phrase appears verbatim in no
    // tool. Matching it literally returned nothing and left every discoverable
    // tool hidden, since search is the only way to reach them.
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];

    // A removed tool runs nothing, so search never offers it.
    const scored = this.getDefinitions()
      .filter((tool) => !this.deprecations.has(tool.name))
      .map((tool) => {
        const name = tool.name.toLowerCase();
        const haystack = `${name} ${tool.description ?? ''}`.toLowerCase();
        const hits = words.filter((word) => haystack.includes(word));
        return { tool, hits: hits.length, nameHits: hits.filter((w) => name.includes(w)).length };
      });

    const complete = scored.filter((s) => s.hits === words.length);
    if (complete.length) return complete.map((s) => s.tool);

    // An agent that cannot see a tool describes the job in a sentence, and a
    // sentence rarely shares every word with one tool. Requiring all of them
    // answered "found 0" and the agent concluded the tool did not exist.
    return scored
      .filter((s) => s.hits > 0)
      .sort((a, b) => b.hits - a.hits || b.nameHits - a.nameHits)
      .slice(0, PARTIAL_MATCH_LIMIT)
      .map((s) => s.tool);
  }

  /**
   * Get handler function for a specific tool
   *
   * @param name - Tool name
   * @returns Handler function or undefined if not found
   */
  getHandler(name: string): ToolHandler | undefined {
    return this.handlers.get(name);
  }

  /**
   * Get a specific tool definition by name
   */
  getTool(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  /**
   * Check if a tool exists in the registry
   *
   * @param name - Tool name
   * @returns True if tool is registered
   */
  hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  /**
   * Get the count of registered tools (all, including inactive)
   */
  getToolCount(): number {
    return this.tools.size;
  }

  /**
   * Unregister a tool (useful for testing)
   *
   * @param name - Tool name to unregister
   * @returns True if tool was removed, false if not found
   * @internal
   */
  unregister(name: string): boolean {
    const hadTool = this.tools.delete(name);
    this.handlers.delete(name);
    this.help.delete(name);
    this.effects.delete(name);
    this.confirmations.delete(name);
    this.deprecations.delete(name);
    return hadTool;
  }

  /**
   * Clear all registered tools (useful for testing)
   *
   * @internal
   */
  clear(): void {
    this.tools.clear();
    this.handlers.clear();
    this.help.clear();
    this.effects.clear();
    this.confirmations.clear();
    this.deprecations.clear();
  }
}

/**
 * Global tool registry instance
 * Import and use this instance across all operation modules
 */
export const toolRegistry = new ToolRegistry();
