/**
 * MCP Server factory
 *
 * Builds a configured Server instance with every request handler wired.
 * Kept out of index.ts so it can be exercised by tests — index.ts starts a
 * transport on import.
 */

import { Server, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import type { ServerContext } from '@modelcontextprotocol/server';
import { performance } from 'node:perf_hooks';
import { toolRegistry } from './utils/registry.js';
import { formatApiError, ToolExecutionError } from './utils/errors.js';
import { compactResponse } from './utils/response-shape.js';
import { isRichResult } from './utils/rich-response.js';
import {
  serverStorage,
  requestContextStorage,
  InputRequiredSignal,
  confirmDestructiveAction,
  confirmTokenStorage,
  CONFIRM_TOKEN_ARG,
  describeRefusal,
  describeTokenRequest,
} from './utils/server-context.js';
import { getRequestStateCodec } from './utils/request-state.js';
import { extractCallMarkers } from './utils/call-markers.js';
import { parseProducerMarker } from './utils/producer-marker.js';
import { producerStorage } from './utils/producer-context.js';
import { callIntegrationStorage } from './utils/integration-context.js';
import {
  clientLabel,
  describeCaller,
  httpHeaderNamesStorage,
  recordProtocolRequest,
} from './utils/protocol-telemetry.js';
import {
  callRecordStorage,
  classifyError,
  flushCall,
  noteErrorKind,
  trackFollowup,
  type CallRecord,
} from './utils/tool-telemetry.js';
import { VERSION } from './version.js';
import { getEffectiveToken } from './utils/auth-context.js';
import { hashToken } from './cache/index.js';

/** Who made the call, as a hash: pairs a failure with the same caller's next call. */
function callerKey(): string | undefined {
  try {
    return hashToken(getEffectiveToken());
  } catch {
    return undefined;
  }
}
import { argumentKeys, metaKeys, usageTraceId } from './utils/usage-trace.js';
import { listPrompts, getPrompt } from './prompts/index.js';
import { SERVER_INSTRUCTIONS } from './server-instructions.js';
import { removedToolNote } from './utils/removed-tools.js';

// Import operation modules - each module registers its tools on import
import './operations-v2/index.js';

/**
 * Both catalogs are served whole — no page is ever split, so no `nextCursor` is
 * issued. Any cursor a client sends is therefore one this server never handed
 * out, and the spec asks for Invalid params rather than a silently re-served
 * first page, which would loop a paginating client forever.
 */
function rejectUnknownCursor(cursor: unknown): void {
  if (cursor === undefined) return;
  throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown pagination cursor');
}

/** A handler's return value as a tools/call result. */
function toCallResult(result: unknown) {
  // Rich results: pass through pre-formatted content blocks directly
  if (isRichResult(result)) {
    return {
      content: result.content,
      ...(result.structuredContent && {
        structuredContent: result.structuredContent,
      }),
    };
  }

  // Default: wrap in compact JSON text block
  const compacted = compactResponse(result);
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(compacted),
      },
    ],
    // Attached for every object result, not only where an
    // outputSchema used to say so: the wire no longer carries
    // outputSchema at all (see registry.ts toWire), and a client
    // that reads structured data gains nothing from its absence.
    ...(compacted !== null &&
      typeof compacted === 'object' &&
      !Array.isArray(compacted) && {
        structuredContent: compacted as Record<string, unknown>,
      }),
  };
}

/**
 * Run the server-side confirmation a tool requires, if any. Returns the call's
 * result when the call stops here — held for a token, or refused — and
 * undefined when it may proceed.
 *
 * Fail-closed: an unconfirmed deletion does not happen. On the first round of
 * a prompt this throws an input-required signal instead of returning a
 * verdict; the catch in the tools/call handler turns that into the result.
 */
async function gateCall(name: string, args: Record<string, unknown>, ctx: ServerContext) {
  const policy = toolRegistry.getConfirmation(name);
  if (!policy) return undefined;

  const wording = toolRegistry.getConfirmationWording(name);
  const confirmation = await confirmDestructiveAction(name, args, { policy, wording });
  if (confirmation.allowed) return undefined;

  if (confirmation.reason === 'token_required') {
    const held = describeTokenRequest(name, args, confirmation.token);
    return {
      content: [{ type: 'text' as const, text: held.message }],
      structuredContent: held.structured,
    };
  }

  // The client is named because the reason alone does not say whose client
  // behaved this way, and `declined` vs `cancelled` is the difference between a
  // person saying no and a client dropping the question — which is what has to
  // be chased.
  console.error(
    `[Server] Refused destructive tool '${name}': ${confirmation.reason} ` +
      `(client: ${describeCaller(ctx)})`,
  );
  return {
    content: [{ type: 'text' as const, text: describeRefusal(name, confirmation.reason, wording) }],
    // A decline is the user's decision, not a tool failure; the other reasons
    // are something the caller has to act on.
    ...(confirmation.reason !== 'declined' && { isError: true }),
  };
}

/**
 * Create and configure a new MCP Server instance.
 *
 * Called once for stdio (single connection) and once per session for both
 * SSE and Streamable HTTP (multiple concurrent connections). Each session
 * needs its own Server instance because the SDK enforces one transport per
 * server.
 */
export function createServer(): Server {
  const server = new Server(
    {
      name: 'qase-mcp-server',
      // Display metadata clients render in their server list. Kept in sync with
      // server.json, the registry manifest that carries the same three values.
      title: 'Qase Test Management',
      version: VERSION,
      websiteUrl: 'https://qase.io',
      icons: [
        {
          src: 'https://raw.githubusercontent.com/qase-tms/qase-mcp-server/main/icon.png',
          mimeType: 'image/png',
          sizes: ['512x512'],
        },
      ],
    },
    {
      capabilities: {
        tools: {},
        prompts: {},
      },
      instructions: SERVER_INSTRUCTIONS,
      openTelemetry: true,
      // `requestState` is minted by the destructive-action gate and echoed
      // back by the client, so it re-enters as attacker-controlled input. The
      // seam runs this hook before the handler and answers a frozen -32602
      // when it throws, so the handler only ever sees state this process
      // signed, for this caller and this method.
      requestState: { verify: getRequestStateCodec().verify },
      cacheHints: {
        // Same as the SDK default, written down on purpose: the tool list now
        // depends on who is asking, so the day someone makes it cacheable to
        // save a round trip, they have to delete this line and answer for it.
        // A shared cache here would show an agent another caller's tools.
        'tools/list': { ttlMs: 0, cacheScope: 'private' },
        // The prompt catalog is static — the same for every caller, and we
        // declare no prompts.listChanged — so it is the one list worth letting
        // a shared cache hold.
        'prompts/list': { ttlMs: 300_000, cacheScope: 'public' },
      },
    },
  );

  /**
   * Handler: List all available tools
   *
   * Returns all tools registered in the tool registry.
   * Called when the MCP client wants to discover available tools.
   */
  server.setRequestHandler('tools/list', async (request, ctx) => {
    recordProtocolRequest(ctx);
    rejectUnknownCursor(request.params?.cursor);
    const tools = toolRegistry.getTools();
    console.error(`[Server] Listing ${tools.length} tools`);
    return { tools };
  });

  /**
   * Handler: List available prompts (workflow templates)
   */
  server.setRequestHandler('prompts/list', async (request, ctx) => {
    recordProtocolRequest(ctx);
    rejectUnknownCursor(request.params?.cursor);
    const prompts = listPrompts();
    console.error(`[Server] Listing ${prompts.length} prompts`);
    return { prompts };
  });

  /**
   * Handler: Get a specific prompt with arguments
   */
  server.setRequestHandler('prompts/get', async (request, ctx) => {
    recordProtocolRequest(ctx);
    const { name, arguments: args } = request.params;
    console.error(`[Server] Getting prompt: ${name}`);
    return getPrompt(name, args);
  });

  /**
   * Handler: Execute a tool
   *
   * Executes the specified tool with provided arguments.
   */
  server.setRequestHandler('tools/call', async (request, ctx) => {
    recordProtocolRequest(ctx);
    const { name } = request.params;
    // The tool name comes off the wire; an unregistered one is not given a
    // series of its own.
    const record: CallRecord = {
      tool: toolRegistry.hasTool(name) ? name : 'unknown',
      trace: usageTraceId(callerKey()),
      args: argumentKeys(request.params.arguments),
      traceparent: typeof request.params._meta?.traceparent === 'string',
      meta: metaKeys(request.params._meta),
      headers: httpHeaderNamesStorage.getStore(),
    };
    const startedAt = performance.now();
    let content: unknown;
    try {
      const result = await callRecordStorage.run(record, () => callTool(request.params, ctx));
      content = result.content;
      if ('isError' in result && result.isError && !record.outcome) record.outcome = 'tool_error';
      return result;
    } catch (error) {
      if (error instanceof InputRequiredSignal) {
        record.outcome = 'input_required';
        return error.result;
      }
      record.outcome ??= 'exception';
      throw error;
    } finally {
      const bytes = content ? Buffer.byteLength(JSON.stringify(content)) : 0;
      if (record.outcome === undefined || record.outcome === 'tool_error') {
        trackFollowup(callerKey(), record);
      }
      flushCall(record, clientLabel(ctx), performance.now() - startedAt, bytes);
    }
  });

  async function callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    ctx: ServerContext,
  ) {
    {
      // The handler's context travels via AsyncLocalStorage rather than as
      // a parameter: the destructive-action gate reads the retry's answers
      // and the verified request state off it, and is called from places
      // with no ctx of their own — see server-context.ts.
      return requestContextStorage.run(ctx, () =>
        serverStorage.run(server, async () => {
          const { name, arguments: rawArgs } = params;
          // The two hidden attribution arguments never reach a tool handler — see
          // call-markers.ts for why they travel as arguments rather than a header.
          const markers = extractCallMarkers(rawArgs);
          // Neither does the confirm token: it belongs to the gate, and keeping
          // it out of the arguments keeps it out of the digest it is checked against.
          const { [CONFIRM_TOKEN_ARG]: rawToken, ...args } = markers.rest ?? {};
          const confirmToken = typeof rawToken === 'string' ? rawToken : undefined;

          const runCall = async () => {
            // Get tool handler from registry
            const handler = toolRegistry.getHandler(name);
            if (!handler) {
              callRecordStorage.getStore()!.outcome = 'unknown_tool';
              throw new Error(
                removedToolNote(name) ??
                  `Unknown tool: ${name}. Use list_tools to see available tools.`,
              );
            }

            const held = await gateCall(name, args, ctx);
            if (held) return held;

            try {
              return toCallResult(await handler(args));
            } catch (error) {
              // Not a failure: a confirmation gate is asking for input. Let it
              // past the error mapping below, to the catch that returns it.
              if (error instanceof InputRequiredSignal) throw error;

              // Handle tool execution errors (expected failures like validation, API errors)
              // These are returned with isError: true so the LLM can understand and recover
              if (error instanceof ToolExecutionError) {
                console.error(`[Server] Tool '${name}' execution error:`, error.message);
                noteErrorKind(classifyError(error.message));
                return {
                  content: [
                    {
                      type: 'text' as const,
                      text: error.toUserMessage(),
                    },
                  ],
                  isError: true,
                };
              }

              // Handle unexpected errors (protocol-level failures)
              // Format error message using our error utilities
              const errorMessage = formatApiError(error);
              console.error(`[Server] Tool '${name}' unexpected error:`, errorMessage);
              noteErrorKind(classifyError(errorMessage));

              // Return as tool execution error with isError: true for better LLM recovery
              return {
                content: [
                  {
                    type: 'text' as const,
                    text: errorMessage,
                  },
                ],
                isError: true,
              };
            }
          };

          // Both scopes stay open for the whole call, so the outbound interceptor
          // sees them however deep in the handler the API request is made.
          const producer = parseProducerMarker(markers.producer);
          const withToken = () => confirmTokenStorage.run(confirmToken, runCall);
          const withProducer = producer
            ? () => producerStorage.run(producer, withToken)
            : withToken;

          return markers.integration
            ? callIntegrationStorage.run(markers.integration, withProducer)
            : withProducer();
        }),
      );
    }
  }

  // Tool-list-changed push notifications used to be wired here through the
  // registry's process-wide listener set (toolRegistry.subscribeToolsChanged),
  // which assumed one activation event visible to every session. Activation
  // is per-caller state now (see src/tools/activation.ts), so that mechanism
  // is gone along with it; the 2026-07-28 era replaces the push with a client
  // pull via `subscriptions/listen` over a `ServerEventBus`, which a later
  // task in this migration wires in.

  return server;
}
