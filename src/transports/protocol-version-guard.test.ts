/**
 * An unknown protocol revision is refused with -32022 (UnsupportedProtocolVersion),
 * carrying data.supported and data.requested, on every request of a
 * connection — not only on the one that opens it.
 */

import { describe, it, expect, afterEach } from '@jest/globals';
import { PassThrough } from 'node:stream';
import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import {
  guardProtocolVersion,
  SUPPORTED_MODERN_PROTOCOL_VERSIONS,
} from './protocol-version-guard.js';
import { createServer } from '../server.js';
import { setTestEnv } from '../utils/test-helpers.js';

setTestEnv();

const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';

function envelope(version: unknown): Record<string, unknown> {
  return {
    [VERSION_KEY]: version,
    'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
}

function request(id: number, method: string, version?: unknown): JSONRPCMessage {
  return {
    jsonrpc: '2.0',
    id,
    method,
    ...(version === undefined ? {} : { params: { _meta: envelope(version) } }),
  } as JSONRPCMessage;
}

/** A transport that records what is sent and lets the test deliver messages. */
function fakeTransport(): Transport & { sent: JSONRPCMessage[]; deliver(m: JSONRPCMessage): void } {
  const sent: JSONRPCMessage[] = [];
  const t = {
    sent,
    start: async () => {},
    close: async () => {},
    send: async (m: JSONRPCMessage) => {
      sent.push(m);
    },
    deliver(m: JSONRPCMessage) {
      t.onmessage?.(m);
    },
  } as Transport & { sent: JSONRPCMessage[]; deliver(m: JSONRPCMessage): void };
  return t;
}

describe('guardProtocolVersion', () => {
  function setup() {
    const inner = fakeTransport();
    const guarded = guardProtocolVersion(inner);
    const received: JSONRPCMessage[] = [];
    guarded.onmessage = (m) => received.push(m);
    return { inner, guarded, received };
  }

  it('passes through a request that names a supported revision', () => {
    const { inner, received } = setup();
    inner.deliver(request(1, 'tools/list', '2026-07-28'));
    expect(received).toHaveLength(1);
    expect(inner.sent).toHaveLength(0);
  });

  it('passes through 2025-era traffic, which carries no envelope claim', () => {
    const { inner, received } = setup();
    const initialize = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    } as JSONRPCMessage;
    inner.deliver(initialize);
    inner.deliver(request(2, 'tools/list'));
    expect(received).toEqual([initialize, request(2, 'tools/list')]);
    expect(inner.sent).toHaveLength(0);
  });

  it('answers an unknown revision with -32022 naming supported and requested', () => {
    const { inner, received } = setup();
    inner.deliver(request(5, 'tools/list', '2099-01-01'));
    expect(received).toHaveLength(0);
    expect(inner.sent).toEqual([
      {
        jsonrpc: '2.0',
        id: 5,
        error: {
          code: -32022,
          message: 'Unsupported protocol version: 2099-01-01',
          data: { supported: ['2026-07-28'], requested: '2099-01-01' },
        },
      },
    ]);
  });

  it('refuses a 2025 revision claimed in a modern envelope, as the SDK does', () => {
    const { inner, received } = setup();
    inner.deliver(request(6, 'tools/list', '2025-11-25'));
    expect(received).toHaveLength(0);
    expect((inner.sent[0] as { error: { code: number } }).error.code).toBe(-32022);
  });

  it('reports a non-string claim as requested "unknown"', () => {
    const { inner } = setup();
    inner.deliver(request(7, 'tools/list', 42));
    expect((inner.sent[0] as { error: { data: unknown } }).error.data).toEqual({
      supported: ['2026-07-28'],
      requested: 'unknown',
    });
  });

  it('passes notifications through, whatever they claim', () => {
    const { inner, received } = setup();
    const note = {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 1, _meta: envelope('2099-01-01') },
    } as JSONRPCMessage;
    inner.deliver(note);
    expect(received).toEqual([note]);
    expect(inner.sent).toHaveLength(0);
  });

  it('forwards errors and close from the wire', () => {
    const { inner, guarded } = setup();
    const errors: Error[] = [];
    let closed = false;
    guarded.onerror = (e) => errors.push(e);
    guarded.onclose = () => {
      closed = true;
    };
    inner.onerror?.(new Error('boom'));
    inner.onclose?.();
    expect(errors.map((e) => e.message)).toEqual(['boom']);
    expect(closed).toBe(true);
  });
});

/**
 * The real stdio entry, end to end: serveStdio over in-process streams, with
 * the same server the binary runs.
 */
describe('stdio entry', () => {
  const handles: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all(handles.splice(0).map((h) => h.close().catch(() => {})));
  });

  function connect(guarded: boolean) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const wire = new StdioServerTransport(stdin, stdout);
    handles.push(
      serveStdio(() => createServer(), {
        transport: guarded ? guardProtocolVersion(wire) : wire,
      }),
    );

    const waiting = new Map<number, (m: Record<string, unknown>) => void>();
    let buffer = '';
    stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const message = JSON.parse(line) as Record<string, unknown>;
        const resolve = waiting.get(message.id as number);
        if (resolve) {
          waiting.delete(message.id as number);
          resolve(message);
        }
      }
    });

    return (message: JSONRPCMessage): Promise<Record<string, unknown>> =>
      new Promise((resolve) => {
        waiting.set((message as { id: number }).id, resolve);
        stdin.write(JSON.stringify(message) + '\n');
      });
  }

  it('refuses an unknown revision after the connection is pinned to 2026-07-28', async () => {
    // The exact sequence mcpscore sends: a discover, a valid request that
    // pins the connection, then a request naming a revision that does not exist.
    const send = connect(true);
    await send(request(1, 'server/discover', '2026-07-28'));
    const listed = await send(request(2, 'tools/list', '2026-07-28'));
    expect(listed.result).toBeDefined();

    const refused = await send(request(5, 'tools/list', '2099-01-01'));
    expect(refused.error).toEqual({
      code: -32022,
      message: 'Unsupported protocol version: 2099-01-01',
      data: { supported: ['2026-07-28'], requested: '2099-01-01' },
    });

    // The refusal does not cost the connection anything.
    const again = await send(request(6, 'tools/list', '2026-07-28'));
    expect(again.result).toBeDefined();
  }, 30000);

  it('still serves a 2025-era client', async () => {
    const send = connect(true);
    const init = await send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    } as JSONRPCMessage);
    expect((init.result as { protocolVersion: string }).protocolVersion).toBe('2025-11-25');

    const listed = await send(request(2, 'tools/list'));
    expect(listed.result).toBeDefined();
  }, 30000);

  it('lists the same supported revisions the SDK lists on the opening exchange', async () => {
    // Without the guard, the SDK refuses an unknown revision only when it opens
    // the connection. Its answer names its own (internal) list of modern
    // revisions; ours must not drift from it on an SDK upgrade.
    const send = connect(false);
    const refused = await send(request(1, 'tools/list', '2099-01-01'));
    const error = refused.error as { code: number; data: { supported: string[] } };
    expect(error.code).toBe(-32022);
    expect(error.data.supported).toEqual([...SUPPORTED_MODERN_PROTOCOL_VERSIONS]);
  }, 30000);
});
