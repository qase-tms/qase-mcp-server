#!/usr/bin/env node

/**
 * Qase MCP Server - Main Entry Point
 *
 * This MCP server provides comprehensive integration with the Qase Test Management Platform.
 * It exposes 90+ tools for managing projects, test cases, runs, results, defects, and more.
 *
 * Architecture:
 * - Supports multiple transports: stdio, sse, streamable-http
 * - Tools are registered via the global tool registry
 * - Operation modules self-register their tools on import
 * - All API errors are handled gracefully with user-friendly messages
 */
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.js';
import { toolRegistry } from './utils/registry.js';
import { VERSION } from './version.js';
import { setupSSETransport } from './transports/sse.js';
import { setupStreamableHttpTransport } from './transports/streamableHttp.js';
import { guardProtocolVersion } from './transports/protocol-version-guard.js';
import { getRequestStateCodec } from './utils/request-state.js';
import { allowLocalFiles } from './utils/local-files.js';

/**
 * Parse command line arguments
 */
function parseArgs(): { transport: string; port: number; host: string } {
  const args = process.argv.slice(2);

  // Default values
  let transport = 'stdio';
  let port = 3000;
  let host = '0.0.0.0';

  // Parse --transport
  const transportIndex = args.indexOf('--transport');
  if (transportIndex !== -1 && transportIndex + 1 < args.length) {
    transport = args[transportIndex + 1];
  }

  // Parse --port
  const portIndex = args.indexOf('--port');
  if (portIndex !== -1 && portIndex + 1 < args.length) {
    const parsedPort = parseInt(args[portIndex + 1], 10);
    if (!isNaN(parsedPort)) {
      port = parsedPort;
    }
  }

  // Parse --host
  const hostIndex = args.indexOf('--host');
  if (hostIndex !== -1 && hostIndex + 1 < args.length) {
    host = args[hostIndex + 1];
  }

  return { transport, port, host };
}

/**
 * On a network transport the caller's Bearer token is the only one used —
 * `QASE_API_TOKEN` no longer backs an unauthenticated request. Say so at
 * startup: an operator upgrading from 2.4.x sees this before the first 401.
 */
function warnAboutOperatorToken(transport: string): void {
  if (!process.env.QASE_API_TOKEN) return;
  console.error(
    `⚠ QASE_API_TOKEN is set but is not used by the ${transport} transport. Clients must send ` +
      'their own token as "Authorization: Bearer <token>" — the same operator token works if ' +
      'you put it in the client config. The variable still applies to stdio.',
  );
  console.error('');
}

/**
 * Main function - Start the MCP server
 */
async function main() {
  const { transport, port, host } = parseArgs();

  // Log server information to stderr (stdout is used for MCP protocol)
  const title = `Qase MCP Server v${VERSION}`;
  const padding = 60 - title.length;
  const paddedTitle = `║  ${title}${' '.repeat(Math.max(padding - 2, 0))}║`;
  console.error('╔══════════════════════════════════════════════════════════════╗');
  console.error(paddedTitle);
  console.error('╚══════════════════════════════════════════════════════════════╝');
  console.error('');
  console.error(`✓ Registered ${toolRegistry.getToolCount()} tools`);
  console.error('');

  try {
    // Build (and validate) the request-state codec now, rather than letting
    // it happen lazily on the first request. `createServer()` is called by
    // `createMcpHandler` per HTTP request and by `serveStdio` at `initialize`
    // — both well after this function's try/catch has returned — so a
    // misconfigured QASE_MCP_REQUEST_STATE_KEY would otherwise leave a
    // process that starts, answers `/health`, and 500s on every single MCP
    // request. Doing it here means a bad key fails startup instead.
    getRequestStateCodec();

    switch (transport) {
      case 'stdio': {
        // serveStdio owns the era decision for the connection: the opening
        // exchange picks it, one instance from the factory is pinned for the
        // connection's lifetime, and everything after passes through to it.
        // A 2025-era opening is served as before (`legacy: 'serve'`, the
        // default), so nothing regresses for a client that has not moved yet.
        //
        // The returned handle is only a teardown (`close()`); the process stays
        // alive on the transport's own stdin handle, exactly as it did when the
        // transport was connected by hand, and exits when the client closes the
        // pipe. Closing on the termination signals is new: it ends the pinned
        // instance rather than leaving it to process death.
        // Only here is the server's disk the user's own disk.
        allowLocalFiles(true);
        // The guard answers a request claiming an unsupported protocol
        // revision with -32022 on every message, not just the opening one:
        // serveStdio checks the claim only until the connection is pinned.
        const handle = serveStdio(() => createServer(), {
          transport: guardProtocolVersion(new StdioServerTransport()),
        });

        for (const signal of ['SIGINT', 'SIGTERM'] as const) {
          process.once(signal, () => {
            void handle.close().finally(() => process.exit(0));
          });
        }

        console.error(`✓ Server started successfully`);
        console.error(`✓ Transport: stdio`);
        console.error(`✓ Ready to receive requests`);
        console.error('');
        console.error('Note: This server uses stdio transport for communication.');
        console.error('      It is designed to be run by MCP clients (Claude, Cursor, etc.)');
        console.error('');
        break;
      }

      case 'sse': {
        console.error(`✓ Starting server with SSE transport on http://${host}:${port}/sse`);
        warnAboutOperatorToken('SSE');
        setupSSETransport(createServer, {
          port,
          host,
          sseEndpoint: '/sse',
          messagesEndpoint: '/messages',
        });
        console.error(`✓ Server started successfully`);
        console.error(`✓ Transport: SSE (Server-Sent Events)`);
        console.error(`✓ Ready to receive requests`);
        console.error('');
        break;
      }

      case 'streamable-http': {
        console.error(
          `✓ Starting server with Streamable HTTP transport on http://${host}:${port}/mcp`,
        );
        warnAboutOperatorToken('Streamable HTTP');
        setupStreamableHttpTransport(createServer, {
          port,
          host,
          endpoint: '/mcp',
        });
        console.error(`✓ Server started successfully`);
        console.error(`✓ Transport: Streamable HTTP`);
        console.error(`✓ Ready to receive requests`);
        console.error('');
        break;
      }

      default:
        throw new Error(
          `Unsupported transport type: ${transport}. Supported types: stdio, sse, streamable-http`,
        );
    }
  } catch (error) {
    console.error('═══════════════════════════════════════════════════════════════');
    console.error('FATAL ERROR: Server failed to start');
    console.error('═══════════════════════════════════════════════════════════════');
    console.error(error);
    process.exit(1);
  }
}

/**
 * Run the server and handle errors
 */
main().catch((error) => {
  console.error('═══════════════════════════════════════════════════════════════');
  console.error('FATAL ERROR: Server failed to start');
  console.error('═══════════════════════════════════════════════════════════════');
  console.error(error);
  process.exit(1);
});
