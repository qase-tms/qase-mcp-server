# Host a shared Qase MCP server

Run the server as a network service that several people or web-based clients connect to by URL, instead of each person's tool starting its own copy.

**You probably don't need this page.** To use Qase from your own AI tool, follow [Run the Qase MCP server yourself](self-run.md), where your tool starts the server over stdio and nothing listens on the network. On a paid plan, [the hosted Qase MCP](connect.md) already provides a shared URL that Qase runs for you.

This page is for operators who run the server for a team on Qase's clouds, behind a VPN, or next to a dedicated instance.

> **Note:** This page covers running the server yourself. It does not cover operating the Qase-hosted OAuth proxy behind `mcp.qase.io`; that is internal operator documentation.

## Getting the server

Either run the published package:

```bash
npx -y @qase/mcp-server --transport streamable-http --port 3000
```

or build from source and use the npm scripts below:

```bash
git clone https://github.com/qase-tms/qase-mcp-server.git
cd qase-mcp-server
npm install
npm run build
```

The source build is the same one described in [CONTRIBUTING.md](../CONTRIBUTING.md).

A container image is published to `ghcr.io/qase-tms/qase-mcp-server`. Its default command starts the streamable HTTP transport on port 3000, and it has a health check on `/health`.

## Configuration

Set environment variables in the service's environment, or in a `.env` file in the directory the server starts from:

```bash
# Optional: Custom API domain for enterprise customers
QASE_API_DOMAIN=api.qase.io

# Optional: Scheme used to reach that domain — http or https (default: https)
QASE_API_PROTOCOL=https
```

`QASE_API_DOMAIN` and `QASE_API_PROTOCOL` work exactly as for a single user. See [Other regions and custom domains](self-run.md#other-regions-and-custom-domains) and [Self-hosted deployments over plain HTTP](self-run.md#self-hosted-deployments-over-plain-http).

Optional limits on the network transports:

- `QASE_MCP_RATE_LIMIT_PER_MINUTE` — requests per minute from one client IP (default `600`; `0` turns the limit off)
- `QASE_MCP_BODY_LIMIT_MB` — largest request body, in MB (default `10`)
- `TRUST_PROXY` — how many proxies sit in front of the server, or `true`/`false` (default `1`); the rate limit reads the client IP through them
- `CORS_ORIGIN` — the `Access-Control-Allow-Origin` value (default `*`)

`QASE_API_TOKEN` applies to the stdio transport only. On a network transport each client sends its own token; see [Security of network transports](#security-of-network-transports).

## Transports

The server supports multiple transport types for different use cases.

### Stdio Transport (Default)

Used by MCP clients like Claude Desktop and Cursor:

```bash
npm start
# or
npm run start:stdio
```

### SSE Transport

> **Deprecated.** The SSE transport was deprecated in the MCP specification on
> 2025-03-26 and will be removed in a future release. Use
> `--transport streamable-http` instead.

Server-Sent Events for web-based clients:

```bash
npm run start:sse
# Server runs on http://localhost:3000/sse
# Health check: http://localhost:3000/health
# Metrics: http://localhost:3000/metrics
```

Clients must send a bearer token — see [Security of network transports](#security-of-network-transports).

### Streamable HTTP Transport

Full HTTP-based transport — there is no session; every request is served on its own:

```bash
npm run start:http
# Server runs on http://localhost:3000/mcp
# Health check: http://localhost:3000/health
# Metrics: http://localhost:3000/metrics
```

Clients must send a bearer token — see [Security of network transports](#security-of-network-transports).

**Deleting anything requires a modern client.** Destructive tools (`qase_case_delete` and the rest) are confirmed through a multi-round-trip exchange: the first call returns a request for input instead of deleting anything, and the client must retry with the answer. That round trip needs capabilities a client declares during `initialize`, which only a client that negotiates the **2026-07-28** revision of MCP provides. A client still on the 2025-11-25 revision — the common case on a stateless HTTP connection — cannot complete it, so its deletion is refused with an explanation naming the two ways out: use a client that negotiates 2026-07-28, or delete in the Qase UI. This is specific to the HTTP transports; stdio and SSE are long-lived connections where confirmation always works, though a stdio client that itself negotiates 2026-07-28 goes through the same round trip rather than the old single-call flow.

### Custom Configuration

```bash
# Custom port and host
node build/index.js --transport streamable-http --port 8080 --host 0.0.0.0

# Available options:
# --transport: stdio | sse | streamable-http (default: stdio)
# --port: Port number (default: 3000)
# --host: Host address (default: 0.0.0.0)
```

## Security of network transports

`stdio` has no network listener: the client starts the process and the token
lives in the client's configuration. The `sse` and `streamable-http` transports
listen on a port, and two things follow from that.

**The client supplies the token.** Every request must carry
`Authorization: Bearer <token>`; the server does not fall back to its own
`QASE_API_TOKEN` when a request arrives without one. Sharing a single operator
token across a team is still fine — it just belongs in the client config:

```json
{
  "mcpServers": {
    "qase": {
      "url": "http://your-host:3000/mcp",
      "headers": { "Authorization": "Bearer YOUR_QASE_API_TOKEN" }
    }
  }
}
```

**Bind deliberately.** `--host` defaults to `0.0.0.0`, which accepts connections
from anywhere that can route to the machine. Pass `--host 127.0.0.1` unless the
server is meant to be reachable from the network, and keep OAuth on
(`QASE_OAUTH_ENABLED` defaults to enabled) unless you have a specific reason to
turn it off.

OAuth applies to `streamable-http` only: on `--transport sse` a token is
required but not validated by the server — any non-empty value passes, and a
bad one only fails later when the Qase API rejects it.

## Running more than one replica

Two pieces of state used to live inside a single process. From 3.0.0 both can be shared, and on a
multi-replica deployment both **must** be, because there are no sessions any more — consecutive
requests from the same client land on whichever replica the load balancer picks.

```bash
# Required when running more than one replica: the HMAC key that signs a pending
# destructive-action confirmation. At least 32 bytes, identical on every replica.
QASE_MCP_REQUEST_STATE_KEY=<a shared random string of 32+ bytes>

# Optional: share the L2 cache across replicas.
QASE_MCP_REDIS_URL=redis://host:6379
```

`QASE_MCP_REQUEST_STATE_KEY` is what makes a confirmation survive the trip through the client. The
server asks, the client answers, and the answer comes back carrying server-minted state that is
verified before anything is deleted. Without a shared key each replica generates its own at startup,
so a confirmation minted by one replica fails verification on another and the deletion is refused —
safe, but destructive tools stop working. A single replica needs nothing set.

`QASE_MCP_REDIS_URL` is optional: it shares the response cache between replicas so a repeated read is served from Valkey rather than from Qase again.

Upgrading an existing deployment from 2.x? See [2.x → 3.0.0](migration.md#2x--300) for sticky sessions, health probes and the removed `QASE_MCP_SESSION_TTL_MINUTES`.

## Monitoring

When using SSE or Streamable HTTP transport, a Prometheus-compatible `/metrics` endpoint is available:

```bash
curl http://localhost:3000/metrics
```

Metrics include:
- `qase_mcp_cache_hits_total` / `qase_mcp_cache_misses_total` - Cache hit/miss rates by tier (l1/l2)
- `qase_mcp_cache_errors_total` - Cache errors by tier
- `qase_mcp_circuit_breaker_state` - Redis circuit breaker state (0=closed, 1=half_open, 2=open)
- `qase_mcp_requests_total` - Requests served, labelled by `protocol` (the revision the client
  negotiated, e.g. `2026-07-28`, or `legacy` for 2025-11-25) and `client` (the client's own name).
  This is what tells you whether anyone still needs the older protocol revision before it is
  dropped. A 2025-era client reaches a stateless HTTP request without ever identifying itself, so
  it is counted as `client="unknown"`; on stdio and SSE the name comes from the connection's
  `initialize`. The number of distinct client names is capped at 20 per process — the label comes
  from the wire, and past the cap everything new is counted as `client="other"`.
- `qase_mcp_tool_calls_total` - Tool calls by tool, client and outcome
- `qase_mcp_tool_errors_total` - Failed tool calls by tool and `kind`, the reason from a fixed list
  (`invalid_args`, `not_found`, `unauthorized`, `plan_forbidden`, `api_4xx`, `api_5xx`, `qql_*`,
  …)
- `qase_mcp_error_followups_total` - After a failure, whether the same caller's next call of that
  tool `recovered` or `failed_again`. Kept in each process's memory, so with several replicas it is
  a sample of follow-ups, not a count of all of them
- `qase_mcp_error_next_tool_total` - After a failure, the tool the same caller called next
  (`next_tool`, any tool) and whether it succeeded (`ok`/`failed`), by the failed tool and `kind`;
  a sample in the same way
- `qase_mcp_tool_duration_seconds_bucket` / `_sum` / `_count` - Tool call time by tool; use
  `histogram_quantile` on the buckets for percentiles
- `qase_mcp_upstream_requests_total` - Qase API requests by method, route template, status class and `status` (the exact code for 400, 401, 402, 403, 404, 409, 422 and 429, the class otherwise);
  `qase_mcp_upstream_duration_seconds_sum` / `_count` give the time per route
- `qase_mcp_qql_corrections_total` - QQL queries corrected before sending, by kind of correction
- `qase_mcp_qql_queries_total` - `qql_search` queries by `route` (`qql`, or `suites_list` /
  `cases_list` when the server read a list instead), `entity`, `shape` (`filter`/`aggregate`) and
  `result` (`ok`, `empty` when it matched nothing, the error kind, `declined` or `fallback_failed`
  for a list read);
  `qase_mcp_qql_duration_seconds_bucket` / `_sum` / `_count` give the time by route, entity and shape

### Tool call log

Every tool call also writes one JSON line to stderr (`"evt":"tool_call"`): tool, client, outcome,
duration, response size, and:

- `trace` - a pseudonym for the caller that holds for one UTC day, derived from the token with
  `QASE_MCP_REQUEST_STATE_KEY`, so every replica writes the same one. It links a day's calls into a
  sequence for usage analysis; it cannot be turned back into the token, and one caller's days cannot
  be linked. Without the shared key each replica derives its own
- `args` - the argument names, never their values
- `traceparent` - `true` when the client sent W3C trace context in `_meta`
- `meta` - the names of the fields the client sent in the call's `_meta`, never their values
- `hdr` - over HTTP, the names of the request headers beyond the usual ones (standard, proxy and
  credential headers are left out), never their values
- `qql` - for `qql_search`, the query with every value replaced (`project = "…" and id = N`; a
  value of several words keeps only its word count, `"…×3"`) and the number of records found

### Tracing

The Docker image can export OpenTelemetry traces. Set `OTEL_TRACES_EXPORTER` (for example `otlp`)
and the standard `OTEL_EXPORTER_OTLP_*` variables; `OTEL_SDK_DISABLED=true` turns it off. Each MCP
call is a `tools/call <tool>` span inside the HTTP and Express spans of its request, and calls to
the Qase API and Redis are child spans. `/health` and `/metrics` are not traced and no request
headers are recorded. Without `OTEL_TRACES_EXPORTER` nothing is loaded.

The image does this by starting node with `--import ./build/instrumentation.js`. A run without that
flag (`npx`, `npm start`, stdio) sends no telemetry.

The npm package does not install the tracing packages. To trace an HTTP deployment that runs from
npm, install the optional peers listed under `peerDependencies` in `package.json` (Node.js 22.15
or later), then start the server with
`NODE_OPTIONS="--import <path>/node_modules/@qase/mcp-server/build/instrumentation.js"` and the
`OTEL_*` variables. `OTEL_SERVICE_NAME` overrides the default service name `qase-mcp-server`.

## Troubleshooting

Server not starting, authentication errors, or connection issues? See [Troubleshooting](troubleshooting.md).
