/**
 * Qase API Client Configuration
 *
 * Provides a singleton instance of the Qase API client with support for:
 * - Token-based authentication
 * - Per-request Bearer token authentication
 * - Custom enterprise domains
 * - Environment-based configuration
 */

import {
  Configuration,
  ProjectsApi,
  CasesApi,
  SuitesApi,
  RunsApi,
  ResultsApi,
  PlansApi,
  MilestonesApi,
  DefectsApi,
  EnvironmentsApi,
  AttachmentsApi,
  SharedStepsApi,
  AuthorsApi,
  CustomFieldsApi,
  SearchApi,
  ConfigurationsApi,
  SystemFieldsApi,
  UsersApi,
  SharedParametersApi,
  ReviewsApi,
} from 'qase-api-client';
import {
  Configuration as ConfigurationV2,
  ResultsApi as ResultsApiV2,
  CustomFieldsApi as CustomFieldsApiV2,
} from 'qase-api-v2-client';
import axios, { AxiosInstance, AxiosRequestConfig } from 'axios';
import { createKeepAliveAgent, attachRetry, attachInflightDedupe } from '../http/index.js';
import { isJwt } from '../auth/token-type.js';
import FormData from 'form-data';
import { requestTokenStorage, getEffectiveToken } from '../utils/auth-context.js';
import { getServer } from '../utils/server-context.js';
import { getIntegration } from '../utils/integration-context.js';
import { getProducer } from '../utils/producer-context.js';
import { ToolExecutionError } from '../utils/errors.js';
import { buildIntegrationHeaders } from './producer-headers.js';
import { parseIntegrationMarker } from '../utils/integration-marker.js';
import { VERSION } from '../version.js';
import { currentTool } from '../utils/tool-telemetry.js';

/**
 * Build the User-Agent / source string sent to the Qase API. Qase uses this to
 * attribute the request source. Defaults to `qase-mcp`; the hosted deployment
 * sets `QASE_MCP_SOURCE=qase-mcp-hosted` to distinguish it from the self-run CLI.
 */
export function getUserAgent(): string {
  const source = process.env.QASE_MCP_SOURCE?.trim() || 'qase-mcp';
  return `${source}/${VERSION}`;
}

/**
 * Configuration for the Qase API client
 */
interface ApiClientConfig {
  token: string;
  host: string;
}

/**
 * Wrapper around qase-api-client that preserves the `client.resource.method()` interface.
 */
class QaseApiClient {
  readonly projects: ProjectsApi;
  readonly cases: CasesApi;
  readonly suites: SuitesApi;
  readonly runs: RunsApi;
  readonly results: ResultsApi;
  readonly plans: PlansApi;
  readonly milestones: MilestonesApi;
  readonly defects: DefectsApi;
  readonly environment: EnvironmentsApi;
  readonly attachments: AttachmentsApi;
  readonly sharedSteps: SharedStepsApi;
  readonly authors: AuthorsApi;
  readonly customFields: CustomFieldsApi;
  readonly search: SearchApi;
  readonly configurations: ConfigurationsApi;
  readonly systemFields: SystemFieldsApi;
  readonly users: UsersApi;
  readonly sharedParameters: SharedParametersApi;
  readonly reviews: ReviewsApi;
  readonly resultsV2: ResultsApiV2;
  readonly customFieldsV2: CustomFieldsApiV2;

  private readonly token: string;
  private readonly host: string;
  private readonly axiosInstance: AxiosInstance;

  constructor(config: ApiClientConfig, axiosInstance?: AxiosInstance) {
    this.token = config.token;
    this.host = config.host;

    const jwtToken = isJwt(config.token);

    const agent = createKeepAliveAgent({ maxSockets: 20 });
    this.axiosInstance = axiosInstance ?? axios.create({ httpsAgent: agent });

    // The generated SDK puts its own `User-Agent: qase-api-client-js/x.y.z` into
    // Configuration.baseOptions, and the generator merges those headers over the
    // axios instance defaults — so setting the source as a default silently loses
    // to it on every SDK call, leaving only the qase_api escape hatch correctly
    // attributed. A request interceptor runs after that merge, so it is the one
    // place the header can be asserted for both paths.
    this.axiosInstance.interceptors.request.use((req) => {
      req.headers = req.headers ?? {};
      // The tool rides after a space: the backend reads the version as `\S+`
      // after the source, so the suffix never changes what it parses there,
      // while the access log gains which tool made each request.
      const tool = currentTool();
      req.headers['User-Agent'] = tool ? `${getUserAgent()} tool/${tool}` : getUserAgent();
      return req;
    });

    // For JWTs, forward verbatim as Authorization: Bearer on every request.
    // Opaque tokens keep using the Qase `Token` header via Configuration.apiKey.
    if (jwtToken) {
      this.axiosInstance.interceptors.request.use((req) => {
        req.headers = req.headers ?? {};
        req.headers['Authorization'] = `Bearer ${config.token}`;
        return req;
      });
    }

    // Tag each Qase API request with the MCP client identity (which AI host/model
    // is using the connector) for backend metrics. Sourced per-request from the
    // MCP `initialize` clientInfo, read via serverStorage during tool execution.
    this.axiosInstance.interceptors.request.use((req) => {
      const client = getServer()?.getClientVersion();
      if (client?.name) {
        req.headers = req.headers ?? {};
        req.headers['X-MCP-Client-Name'] = client.name;
        if (client.version) {
          req.headers['X-MCP-Client-Version'] = client.version;
        }
      }
      return req;
    });

    // Tag each Qase API request with the integration built on top of this server
    // (a plugin/agent/wrapper — e.g. the quality-supervisor Claude Code plugin).
    // A third axis, independent of the User-Agent source and of the AI host in
    // X-MCP-Client-*: the same integration can run on any host, on either
    // deployment. Sourced per-request from integrationStorage, falling back to
    // QASE_MCP_INTEGRATION. Nothing is sent unless the marker is well-formed and
    // allowlisted — see integration-marker.ts. The producer is a fourth axis
    // under the integration, naming which part of it ran — a skill, a slash
    // command, an agent — and it is never sent alone, since a producer without
    // an integration attributes the call to nobody.
    this.axiosInstance.interceptors.request.use((req) => {
      const headers = buildIntegrationHeaders(
        parseIntegrationMarker(getIntegration()),
        getProducer(),
      );
      if (Object.keys(headers).length > 0) {
        req.headers = req.headers ?? {};
        Object.assign(req.headers, headers);
      }
      return req;
    });

    attachRetry(this.axiosInstance);
    attachInflightDedupe(this.axiosInstance);

    const basePath = `${config.host}/v1`;
    const cfg = new Configuration({
      ...(jwtToken ? {} : { apiKey: config.token }),
      basePath,
      formDataCtor: FormData as any,
    });

    this.projects = new ProjectsApi(cfg, basePath, this.axiosInstance);
    this.cases = new CasesApi(cfg, basePath, this.axiosInstance);
    this.suites = new SuitesApi(cfg, basePath, this.axiosInstance);
    this.runs = new RunsApi(cfg, basePath, this.axiosInstance);
    this.results = new ResultsApi(cfg, basePath, this.axiosInstance);
    this.plans = new PlansApi(cfg, basePath, this.axiosInstance);
    this.milestones = new MilestonesApi(cfg, basePath, this.axiosInstance);
    this.defects = new DefectsApi(cfg, basePath, this.axiosInstance);
    this.environment = new EnvironmentsApi(cfg, basePath, this.axiosInstance);
    this.attachments = new AttachmentsApi(cfg, basePath, this.axiosInstance);
    this.sharedSteps = new SharedStepsApi(cfg, basePath, this.axiosInstance);
    this.authors = new AuthorsApi(cfg, basePath, this.axiosInstance);
    this.customFields = new CustomFieldsApi(cfg, basePath, this.axiosInstance);
    this.search = new SearchApi(cfg, basePath, this.axiosInstance);
    this.configurations = new ConfigurationsApi(cfg, basePath, this.axiosInstance);
    this.systemFields = new SystemFieldsApi(cfg, basePath, this.axiosInstance);
    this.users = new UsersApi(cfg, basePath, this.axiosInstance);
    this.sharedParameters = new SharedParametersApi(cfg, basePath, this.axiosInstance);
    this.reviews = new ReviewsApi(cfg, basePath, this.axiosInstance);

    // Same axios instance, so v2 calls share auth, User-Agent, retries and headers.
    const basePathV2 = `${config.host}/v2`;
    const cfgV2 = new ConfigurationV2({
      ...(jwtToken ? {} : { apiKey: config.token }),
      basePath: basePathV2,
    });
    this.resultsV2 = new ResultsApiV2(cfgV2, basePathV2, this.axiosInstance);
    this.customFieldsV2 = new CustomFieldsApiV2(cfgV2, basePathV2, this.axiosInstance);
  }

  /**
   * Make a direct API call for endpoints not fully covered by the SDK.
   */
  async request<T = any>(path: string, options: AxiosRequestConfig = {}): Promise<T> {
    const authHeaders = isJwt(this.token)
      ? { Authorization: `Bearer ${this.token}` }
      : { Token: this.token };

    const { headers: optionHeaders, ...restOptions } = options;

    const response = await this.axiosInstance.request({
      method: options.method || 'GET',
      url: resolveApiUrl(this.host, path),
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        ...optionHeaders,
      },
      ...restOptions,
    });

    return response.data;
  }
}

/**
 * A 404 from the framework's router — the host serves no such endpoint, as an
 * older self-hosted Qase without API v2 would. A missing run or project is also
 * a 404, but with `errorMessage`, and must surface as an error.
 */
export function isRouteMissing(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { message?: unknown } } })
    ?.response;
  const message = response?.data?.message;
  return (
    response?.status === 404 &&
    typeof message === 'string' &&
    /^The route .* could not be found\.?$/.test(message)
  );
}

/**
 * Resolve a caller-supplied API path against the configured host.
 *
 * `path` reaches here from the qase_api escape hatch, so it is model-controlled
 * and anything the model reads — a case description, a defect, a linked issue —
 * can put text in it. Every request out of this client carries the Token or
 * Bearer header, so a path that reaches another host hands the credential to
 * whoever runs it.
 *
 * Neither obvious way to build the URL is a boundary on its own, and the two
 * fail on opposite inputs. Concatenation lets a path opening with `@` turn the
 * host into URL userinfo: `https://api.qase.io` + `@evil.example/v1/x` resolves
 * to host `evil.example`. WHATWG resolution closes that one — the `@` becomes an
 * ordinary path segment — but accepts `//evil.example/x`, `\\evil.example/x` and
 * `/\\evil.example/x` as authorities, and lets an absolute `https://evil.example/x`
 * discard the base outright.
 *
 * So two checks, each covering what the other misses. Requiring a leading `/`
 * rejects the relative references outright rather than silently rewriting them
 * into a path on the Qase host; comparing the resolved origin catches the rest,
 * including the slash forms that survive the first check. URL is what makes the
 * second comparison possible at all: it yields a parsed origin, where
 * concatenation yields a string with nothing to check.
 */
function resolveApiUrl(host: string, path: string): string {
  if (!path.startsWith('/')) {
    throw new ToolExecutionError(
      `API path must start with "/", but got ${JSON.stringify(path)}`,
      'Pass a path relative to the Qase API host, such as "/v1/project/DEMO/run", not a full URL.',
    );
  }

  let resolved: URL;
  try {
    resolved = new URL(path, host);
  } catch {
    throw new ToolExecutionError(
      `Invalid API path: ${JSON.stringify(path)}`,
      'Pass a path such as "/v1/project/DEMO/run", not a full URL.',
    );
  }

  if (resolved.origin !== new URL(host).origin) {
    throw new ToolExecutionError(
      `API path must stay on ${host}, but ${JSON.stringify(path)} resolves to ${resolved.origin}`,
      'Pass a path relative to the Qase API host, starting with "/v1/". A path may not name ' +
        'another host, directly or through a protocol-relative or userinfo prefix.',
    );
  }

  return resolved.toString();
}

/**
 * Get validated API host from QASE_API_DOMAIN env var.
 *
 * The scheme comes from QASE_API_PROTOCOL and defaults to https; it exists so a
 * self-hosted API served over plain HTTP (http://api.qase.lo) can be reached.
 * A non-default port belongs in the domain (api.qase.lo:8080) — only `://` and
 * paths are rejected here.
 */
function getHost(): string {
  const domain = process.env.QASE_API_DOMAIN || 'api.qase.io';

  if (domain.includes('://') || domain.includes('/')) {
    throw new Error(
      'QASE_API_DOMAIN should only contain the domain name (e.g., api.qase.io), ' +
        'not the full URL with protocol or path',
    );
  }

  return `${getProtocol()}://${domain}`;
}

/**
 * Scheme for API requests. Accepts `http` or `https`, with or without the `://`
 * suffix; anything else falls back to https rather than failing, so a typo can
 * never downgrade the connection to something unexpected.
 */
function getProtocol(): string {
  const protocol = process.env.QASE_API_PROTOCOL?.trim().toLowerCase().replace(/:\/*$/, '');

  return protocol === 'http' ? 'http' : 'https';
}

/**
 * Get full API client config (token + host).
 */
function getConfig(): ApiClientConfig {
  return { token: getEffectiveToken(), host: getHost() };
}

/**
 * Singleton API client instance (used for shared QASE_API_TOKEN fallback).
 */
let clientInstance: QaseApiClient | null = null;

/**
 * Get or create the Qase API client instance.
 *
 * Auth priority:
 *   1. Per-request Bearer token from Authorization header (set via AsyncLocalStorage)
 *      → creates a fresh QaseApiClient instance with the user's own token
 *   2. Shared QASE_API_TOKEN env var (singleton, read-only fallback)
 *
 * @returns Configured QaseApiClient instance
 * @throws Error if neither a request token nor QASE_API_TOKEN is available
 */
export function getApiClient(): QaseApiClient {
  const requestToken = requestTokenStorage.getStore();
  if (requestToken) {
    return new QaseApiClient({ token: requestToken, host: getHost() });
  }

  if (!clientInstance) {
    const config = getConfig();
    clientInstance = new QaseApiClient({ token: config.token, host: config.host });
  }

  return clientInstance;
}

/**
 * Reset the client instance (useful for testing)
 * @internal
 */
export function resetClientInstance(): void {
  clientInstance = null;
}

export { QaseApiClient };
