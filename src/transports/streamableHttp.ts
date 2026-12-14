import express, { Express } from 'express';
import {
  createOAuthMetadata,
  mcpAuthRouter,
  metadataHandler,
} from '@modelcontextprotocol/server-legacy/auth';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, Server } from '@modelcontextprotocol/server';
import { requestTokenStorage } from '../utils/auth-context.js';
import { integrationStorage } from '../utils/integration-context.js';
import { httpHeaderNamesStorage, httpUserAgentStorage } from '../utils/protocol-telemetry.js';
import { headerNames } from '../utils/usage-trace.js';
import { getMetrics } from '../cache/index.js';
import { getOAuthConfig, type OAuthConfig } from '../auth/oauth-config.js';
import { createJwksVerifier, type JwksVerifier } from '../auth/jwks-verifier.js';
import { createProxyProvider } from '../auth/proxy-provider.js';
import { createMcpGuard } from '../auth/mcp-guard.js';
import { createBearerRequiredGuard } from '../auth/bearer-guard.js';
import { authorizeRedirectUriStorage } from '../auth/client-context.js';
import type { RequestHandler } from 'express';
import { createJsonParseErrorHandler } from './json-parse-error.js';
import { readBodyLimit, bodyLimitBytes } from './body-limit.js';
import { createMcpRateLimiter } from './rate-limit.js';
import { normalizeIntegrationMarker } from '../utils/integration-marker.js';

export interface StreamableHttpConfig {
  port: number;
  host?: string;
  endpoint?: string;
}

/**
 * Interpret TRUST_PROXY for express's `trust proxy` setting: a hop count, the
 * booleans, or anything else passed through verbatim (express also accepts a
 * subnet or a comma-separated list). Unset means one proxy hop.
 */
function readTrustProxy(raw: string | undefined): number | boolean | string {
  if (raw === undefined) return 1;
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === 'false') return false;
  if (raw === 'true') return true;
  return raw;
}

function unslashIssOnRedirect(issuer: string): RequestHandler {
  const slashed = new URL(issuer).href;
  return (_req, res, next) => {
    if (slashed === issuer) return next();
    const redirect = res.redirect.bind(res) as (status: number, url: string) => void;
    res.redirect = ((statusOrUrl: number | string, maybeUrl?: string) => {
      const status = typeof statusOrUrl === 'number' ? statusOrUrl : 302;
      const url = typeof statusOrUrl === 'number' ? (maybeUrl as string) : statusOrUrl;
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        return redirect(status, url);
      }
      if (target.searchParams.get('iss') !== slashed) return redirect(status, url);
      target.searchParams.set('iss', issuer);
      redirect(status, target.href);
    }) as typeof res.redirect;
    next();
  };
}

export function setupStreamableHttpTransport(
  createServer: () => Server,
  config: StreamableHttpConfig,
  oauthDeps?: { config: OAuthConfig; verifier: JwksVerifier },
): Express {
  const app = express();

  // Behind a reverse proxy (k8s ingress, load balancer, ngrok) the client's
  // X-Forwarded-For header is set. The SDK's OAuth router uses express-rate-limit,
  // which throws on rate-limited endpoints (/register, /authorize, /token) unless
  // Express `trust proxy` is configured — otherwise those endpoints return 500.
  // Default to trusting 1 proxy hop; override with TRUST_PROXY (a hop count, or
  // 'false' to disable when running with no proxy in front).
  app.set('trust proxy', readTrustProxy(process.env.TRUST_PROXY));

  // CORS middleware for inspector
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
    // This middleware is mounted with no path, so it answers the preflight for
    // every route on this app, not just `/mcp`: `/health`, `/metrics`, and the
    // OAuth well-known/metadata routes (plus mcpAuthRouter, when OAuth is on)
    // are all GET, so GET stays advertised. DELETE is the one method that
    // drops out: it was the session-end operation on `/mcp`, no other route
    // here ever served it, and there is no session left to end — verified
    // with curl against a running server that GET and DELETE on `/mcp` both
    // answer 405, on the legacy-stateless leg and on a modern-negotiated
    // request alike.
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    // Mcp-Method / Mcp-Name are required request headers as of MCP spec 2026-07-28
    // (gateway routing without body parsing) — allow them ahead of client adoption.
    // X-Qase-Integration is ours: without it a browser-based client's preflight
    // strips the marker and only the ?integration= fallback would work.
    // mcp-session-id is kept even though we no longer issue one: allowing a
    // header nobody sends is harmless, and dropping it breaks preflight for a
    // client that still sends it.
    res.header(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, mcp-session-id, Mcp-Method, Mcp-Name, X-Qase-Integration',
    );
    // Expose the auth challenge so browser-based MCP clients (Inspector,
    // Claude.ai web) can read it from cross-origin responses. Without this the
    // 401 WWW-Authenticate challenge is invisible to client JS and OAuth never
    // starts. mcp-session-id is not exposed: we no longer issue one, and
    // exposing a header we never send only invites a client to reconstruct
    // session behaviour that does not exist.
    res.header('Access-Control-Expose-Headers', 'WWW-Authenticate');

    if (req.method === 'OPTIONS') {
      res.sendStatus(200);
      return;
    }

    // Log request (omit headers to avoid exposing Authorization token in logs).
    // Method and path go in as format arguments, never inside the format string:
    // a path carrying `%s`/`%d` would otherwise swallow the query object.
    console.error('[StreamableHTTP] %s %s', req.method, req.path, { query: req.query });
    next();
  });

  app.use(express.json({ limit: readBodyLimit() }));
  app.use(createJsonParseErrorHandler());

  // OAuth: mount proxy auth router + protected-resource metadata, and guard /mcp.
  const oauthConfig = oauthDeps?.config ?? getOAuthConfig();
  let mcpGuard: RequestHandler | null = null;

  if (oauthConfig.enabled) {
    const verifier = oauthDeps?.verifier ?? createJwksVerifier(oauthConfig);
    const provider = createProxyProvider(oauthConfig, verifier);

    // Seed per-request redirect_uri so the proxy's getClient can echo it during /authorize.
    app.use((req, _res, next) => {
      const redirectUri =
        typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri : undefined;
      authorizeRedirectUriStorage.run(redirectUri, () => next());
    });

    // RFC 9728 protected-resource metadata — served at TWO paths by OUR OWN handlers:
    //
    //  - `/.well-known/oauth-protected-resource/mcp` (resource="https://mcp.qase.io/mcp")
    //    for clients that use the full endpoint URL as the resource identifier (VS Code).
    //  - `/.well-known/oauth-protected-resource` (root, resource=origin) for clients that
    //    discover at the root (Claude, Cursor, Codex). Backward compatible.
    //
    // Why our own handlers instead of the SDK's mcpAuthMetadataRouter: the SDK derives
    // authorization_servers from `new URL(issuer).href`, which appends a trailing slash
    // ("https://auth.qase.io/"). The AS's own metadata advertises the issuer WITHOUT the
    // slash ("https://auth.qase.io"), and RFC 8414 §3.3 requires the issuer a client used
    // to discover the AS to match the metadata's `issuer` EXACTLY. That slash mismatch
    // makes strict clients (VS Code) reject the AS metadata and refuse automatic client
    // registration (DCR). So authorization_servers must be exactly oauthConfig.issuer,
    // un-normalized. These routes are registered BEFORE mcpAuthRouter so they take
    // precedence over the SDK's own (slash-normalized) PRM mount; the SDK still serves the
    // AS metadata document + the proxy authorize/token/register endpoints.
    const authorizationServers = [oauthConfig.issuer];
    const rootResourceMetadata = {
      resource: new URL(oauthConfig.publicUrl).href,
      authorization_servers: authorizationServers,
    };
    const mcpResourceMetadata = {
      resource: new URL(oauthConfig.resourceUrl).href,
      authorization_servers: authorizationServers,
    };
    app.get('/.well-known/oauth-protected-resource', (_req, res) => {
      res.json(rootResourceMetadata);
    });
    app.get('/.well-known/oauth-protected-resource/mcp', (_req, res) => {
      res.json(mcpResourceMetadata);
    });

    const authRouterOptions = {
      provider,
      issuerUrl: new URL(oauthConfig.issuer),
      // baseUrl = the public ORIGIN: the OAuth proxy endpoints (/authorize, /token,
      // /register) and AS metadata mount here. MUST stay the origin — decoupled from
      // resourceUrl — or the resource's `/mcp` path would leak into these paths.
      baseUrl: new URL(oauthConfig.publicUrl),
      // Still passed so the SDK generates its AS-metadata document; its own PRM mount is
      // shadowed by the explicit routes above.
      resourceServerUrl: new URL(oauthConfig.resourceUrl),
    };

    // The same trailing-slash problem hits the AS metadata legacy clients discover here,
    // and the `iss` the SDK puts on its own /authorize error redirects. Passport sends
    // `iss` as its unslashed issuer (RFC 9207), and SDK clients reject any mismatch with
    // the metadata issuer even when the flag is not advertised.
    app.use(
      '/.well-known/oauth-authorization-server',
      metadataHandler({ ...createOAuthMetadata(authRouterOptions), issuer: oauthConfig.issuer }),
    );
    app.use('/authorize', unslashIssOnRedirect(oauthConfig.issuer));

    app.use(mcpAuthRouter(authRouterOptions));

    mcpGuard = createMcpGuard(verifier, oauthConfig);
    console.error('[StreamableHTTP] OAuth proxy enabled');
  }

  const endpoint = config.endpoint || '/mcp';
  const host = config.host || '0.0.0.0';
  // With OAuth on, mcpGuard validates JWTs and passes opaque tokens through.
  // With OAuth off there used to be no guard at all, which meant an
  // unauthenticated request ran under the operator's QASE_API_TOKEN. The
  // fallback guard keeps that door shut without pulling OAuth into a
  // deployment that deliberately turned it off.
  // The rate limiter comes first: it has to reject a flood before the guard
  // spends a JWT signature verify on it. Our edge limit lives on api.qase.io,
  // downstream of this process, so it never sees these requests.
  const guards: RequestHandler[] = [
    createMcpRateLimiter(),
    mcpGuard ?? createBearerRequiredGuard(),
  ];

  // One handler serves both protocol eras.
  //
  // `createMcpHandler` is per-request by construction: it calls the factory for
  // every request it serves and throws the instance away with the response. The
  // session map that used to live here — with its TTL sweep, its 404 for an
  // unknown id and its `mcp-session-id` header — has no counterpart in the
  // 2026-07-28 era, and the handler answers the two operations that only made
  // sense with a session (`GET` and `DELETE` on this endpoint) with 405.
  //
  // `legacy: 'stateless'` keeps 2025-era clients working: their requests are
  // routed to the handler's stateless legacy leg, which builds the same kind of
  // streamable-HTTP transport the hand-wired code did, minus the session.
  const mcpHandler = createMcpHandler(() => createServer(), {
    legacy: 'stateless',
    // Without this the SDK caps bodies at its own 4 MiB default and silently
    // undoes the 10 MB limit configured for attachment uploads.
    maxRequestBodySize: bodyLimitBytes(),
    onerror: (err) => console.error('[StreamableHTTP] handler error:', err),
  });
  // The adapter applies its own bound to bodies it reads off the Node stream.
  // Every request here arrives behind `express.json()` and is handed over as a
  // parsed body, so that path is not taken — but the two caps are set from the
  // same place so they cannot drift if it ever is.
  const nodeHandler = toNodeHandler(mcpHandler, {
    maxRequestBodySize: bodyLimitBytes(),
    onerror: (err) => console.error('[StreamableHTTP] adapter error:', err),
  });

  // Health check endpoint
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', transport: 'streamable-http' });
  });

  // Domain verification for the OpenAI plugin directory: it expects the token
  // from its portal back verbatim, as plain text. Unset means no route.
  const openaiChallenge = process.env.OPENAI_APPS_CHALLENGE_TOKEN?.trim();
  if (openaiChallenge) {
    app.get('/.well-known/openai-apps-challenge', (_req, res) => {
      res.type('text/plain').send(openaiChallenge);
    });
  }

  // Prometheus metrics endpoint
  app.get('/metrics', (_req, res) => {
    res.set('Content-Type', 'text/plain; version=0.0.4');
    res.send(getMetrics().renderPrometheus());
  });

  // MCP endpoint — one route for every method.
  //
  // `GET` and `DELETE` used to have hand-written routes of their own: resume
  // the standalone stream, end the session. Both are 2025-era session
  // operations and there is no session to do either to, so the handler answers
  // them `405`. They stay mounted here — rather than left to express's own
  // 404 — precisely so that the handler's 405 is what a client receives, and
  // so that an unauthenticated probe of either still meets the guard chain
  // first.
  //
  // The guard chain is unchanged and stays in this order: rate limiter (reject a
  // flood before spending a signature verify on it) → auth guard → the two
  // AsyncLocalStorage scopes → the handler.
  app.all(endpoint, ...guards, async (req, res): Promise<void> => {
    console.error(`[StreamableHTTP] ${req.method} ${endpoint} received`);

    // Extract per-request token from Authorization header (Bearer <token>)
    const authHeader = (req.headers['authorization'] as string) || '';
    const requestToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (requestToken) {
      console.error('[StreamableHTTP] Using per-request Bearer token');
    }

    // Read per request, not per session — there is no session to remember it
    // for. Header first, since a browser-based client's preflight strips a
    // query-string marker but not a declared request header; the query
    // parameter is the fallback for clients that cannot set headers.
    // normalizeIntegrationMarker() re-validates against ALLOWED_INTEGRATIONS,
    // so an unknown or malformed marker resolves to '', same as no marker at
    // all — and getIntegration() falls through to QASE_MCP_INTEGRATION,
    // exactly as it does on stdio.
    const rawIntegration = (req.headers['x-qase-integration'] as string) || req.query.integration;
    const integration =
      normalizeIntegrationMarker(typeof rawIntegration === 'string' ? rawIntegration : undefined) ??
      '';

    // Run the handler inside AsyncLocalStorage context so getApiClient() can read the token
    try {
      await requestTokenStorage.run(requestToken, () =>
        integrationStorage.run(integration, () =>
          httpUserAgentStorage.run(req.headers['user-agent'], () =>
            httpHeaderNamesStorage.run(headerNames(req.headers), () =>
              // `req.auth` is the pass-through authInfo: the adapter forwards
              // whatever upstream middleware attached, and the handler never reads
              // a header or verifies a token itself. `req.body` is what
              // express.json() already parsed, so nothing re-reads the stream.
              nodeHandler(req, res, req.body),
            ),
          ),
        ),
      );
    } catch (error) {
      console.error('[StreamableHTTP] Error handling request:', error);
      if (!res.headersSent) {
        res.status(500).json({
          error: 'Internal server error',
        });
      }
    }
  });

  // Start server and store reference to keep it alive
  const httpServer = app.listen(config.port, host, () => {
    console.error(`[StreamableHTTP] Server listening on http://${host}:${config.port}${endpoint}`);
    console.error(`[StreamableHTTP] Health check: http://${host}:${config.port}/health`);
  });

  // Handle server errors
  httpServer.on('error', (error: Error) => {
    console.error('[StreamableHTTP] Server error:', error);
  });

  // Handle client connections
  httpServer.on('connection', (socket) => {
    console.error(
      `[StreamableHTTP] New client connection from ${socket.remoteAddress}:${socket.remotePort}`,
    );
  });

  // Keep server reference alive (prevent garbage collection)
  (app as any)._httpServer = httpServer;

  return app;
}
