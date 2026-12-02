import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import {
  confirmDestructiveAction,
  describeRefusal,
  describeTokenRequest,
} from '../../utils/server-context.js';
import { noteApiCall } from '../../utils/tool-telemetry.js';
import { ToolExecutionError } from '../../utils/errors.js';
import { qaseApiReplacement, UNMAPPED_ROUTE_HINT } from './api-replacements.js';

/**
 * The /v1/ prefix used to live only in the description, where it was advice to
 * the model rather than a rule, and `path` is model-controlled: it carries
 * whatever the model read, including text planted in a case, a defect or a
 * linked issue. A path that names another host — `@evil.example/v1/x`,
 * `//evil.example/v1/x`, a full URL — would send the Qase credential there.
 *
 * Requiring a `/v<n>/` prefix rules all of those out: a path whose second
 * character must be `v` cannot open an authority component, which is what every
 * one of those forms needs. The version is matched as a number rather than
 * pinned to `v1` — this tool exists to reach endpoints no dedicated tool covers,
 * and the API version is not the security property, so pinning it would only
 * refuse future endpoints for no gain. The request layer checks the resolved
 * origin regardless, and that is the check that decides where a request may go.
 *
 * Kept separate from the object schema so the handler can parse it on its own:
 * tools/call passes the client's arguments to a handler as they arrived, without
 * parsing them against the advertised schema, so a rule stated only in the
 * schema binds the client and not this server.
 */
const PathSchema = z
  .string()
  .regex(
    /^\/v\d+\/\S*$/,
    'path must start with a version segment such as /v1/ and stay on the Qase API host: ' +
      'pass an endpoint path, not a full URL and not a prefix that names another host',
  );

/** The same removals the dedicated tools keep strict: a whole project, a workspace-wide field. */
const STRICT_DELETE = /^\/v\d+\/(project|custom_field)\//;

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type HttpMethod = (typeof HTTP_METHODS)[number];

function isHttpMethod(value: string | undefined): value is HttpMethod {
  return (HTTP_METHODS as readonly string[]).includes(value ?? '');
}

const Schema = z.object({
  method: z.enum(HTTP_METHODS).default('GET').describe('HTTP method'),
  path: PathSchema.describe(
    'API path starting with a version segment (e.g., "/v1/project/DEMO/run")',
  ),
  body: z.record(z.string(), z.any()).optional().describe('Request body for POST/PUT/PATCH'),
  query: z.record(z.string(), z.string()).optional().describe('Query parameters'),
  confirm_token: z
    .string()
    .optional()
    .describe(
      'Only when a DELETE answered with one: repeat the same call with it after the user agrees',
    ),
});

async function handler(args: z.infer<typeof Schema>) {
  const client = getApiClient();
  const { body, query } = args;
  // Raw arguments reach the handler, and axios sends any casing of a method
  // name, so `delete` would skip the DELETE confirmation below unless the
  // method is normalized here. A missing one is a GET, axios's default.
  const requested: unknown = args.method ?? 'GET';
  const method = typeof requested === 'string' ? requested.toUpperCase() : undefined;
  if (!isHttpMethod(method)) {
    throw new ToolExecutionError(
      `Invalid method for qase_api: ${JSON.stringify(requested)}`,
      'Pass one of GET, POST, PUT, PATCH or DELETE.',
    );
  }

  // Checked here and not left to the schema: see PathSchema. This runs before
  // the confirmation gate, so a malformed path is refused without prompting.
  const validated = PathSchema.safeParse(args.path);
  if (!validated.success) {
    throw new ToolExecutionError(
      `Invalid path for qase_api: ${validated.error.issues[0]?.message ?? 'bad path'}`,
      'Pass an endpoint path on the Qase API host, such as "/v1/project/DEMO/run".',
    );
  }
  const path = validated.data;
  noteApiCall(method, path);

  // No tool-level confirmation, because most calls through this tool read and
  // a GET must not prompt. A DELETE here reaches endpoints no dedicated tool
  // covers, up to removing a whole project, so ask on the method actually used.
  if (method === 'DELETE') {
    // Everything that decides WHAT this request removes goes into the
    // confirmation, because the confirmation is pinned to exactly what it was
    // shown. `path` is the obvious half; `query` and `body` are the other one
    // — both reach the wire (`params` and `data` on the request below), and on
    // endpoints that take a filter or a list of ids they are what selects the
    // records. Confirming `DELETE /v1/x?id=1` must not authorise `?id=2`.
    const confirmed = { method, path, query, body };
    const confirmation = await confirmDestructiveAction('qase_api', confirmed, {
      policy: STRICT_DELETE.test(path) ? 'strict' : 'token-fallback',
    });
    if (!confirmation.allowed && confirmation.reason === 'token_required') {
      const held = describeTokenRequest('qase_api', confirmed, confirmation.token);
      return { message: held.message, ...held.structured };
    }
    if (!confirmation.allowed) {
      const text = describeRefusal(`qase_api (DELETE ${path})`, confirmation.reason);
      // A decline is the user's decision, so it comes back as an ordinary
      // result; the other reasons are failures the caller has to act on, and
      // throwing is what gets them `isError: true` from the tools/call handler.
      if (confirmation.reason === 'declined') return { cancelled: true, message: text };
      throw new ToolExecutionError(text);
    }
  }

  return client.request(path, {
    method,
    data: body,
    params: query,
  });
}

toolRegistry.register({
  name: 'qase_api',
  title: 'Call Qase API',
  description:
    'Call any Qase REST endpoint directly, for the few things no dedicated tool covers: method, a /v1/… path on the configured host, optional body or query. Prefer a dedicated tool where one exists — they normalize enums and validate before spending a call. JSON only; uploads go through qase_attachment_upload. A DELETE asks for confirmation like the dedicated delete tools. Cost: one API call, 0.3-1.5s.',
  help:
    'Call any Qase REST endpoint directly, for the few things no dedicated tool covers. Pass the ' +
    'HTTP method, a path starting with a version segment such as /v1/, and an optional body or ' +
    'query. The path must be an ' +
    'endpoint path on the configured Qase host; a full URL, or one that resolves to another host, ' +
    'is refused. See ' +
    'developers.qase.io for the reference. Prefer a dedicated tool wherever one exists: they ' +
    'normalize enums, validate arguments before spending a round trip, and shape the response for ' +
    'a model. This one hands back whatever the API returns. It sends JSON only and cannot upload ' +
    'files — multipart uploads go through qase_attachment_upload. A DELETE through this tool asks ' +
    'for confirmation the same way the dedicated delete tools do. Cost: one API call, typically ' +
    '0.3-1.5s depending on the endpoint. No caching, no pagination help, no retries beyond the ' +
    'client defaults.',
  schema: Schema,
  handler,
  effect: 'any',
  deprecated: {
    replacedBy: ['qase_list', 'qase_get'],
    hint: (args) =>
      (typeof args.path === 'string' &&
        qaseApiReplacement(
          String(args.method ?? 'GET'),
          args.path,
          args.body as Record<string, unknown> | undefined,
        )) ||
      UNMAPPED_ROUTE_HINT,
  },
});
