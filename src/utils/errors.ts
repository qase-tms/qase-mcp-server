/**
 * Error Handling Utilities
 *
 * Provides comprehensive error handling for Qase API interactions:
 * - Custom error classes
 * - Error formatting with user-friendly messages
 * - Type guards for specific error types
 * - Integration with neverthrow Result type
 */

import { AxiosError } from 'axios';
import { ResultAsync } from 'neverthrow';
import { hasRequestToken } from './auth-context.js';

/**
 * Custom error class for Qase API errors
 */
export class QaseApiError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public errorCode?: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'QaseApiError';
    Object.setPrototypeOf(this, QaseApiError.prototype);
  }
}

/**
 * Error class for tool execution errors
 *
 * Use this for expected failures during tool execution (API errors, validation errors,
 * business logic errors). These errors are returned to the LLM with isError: true,
 * allowing the LLM to understand the failure and take corrective action.
 *
 * Protocol errors (unknown tool, invalid schema) should use regular Error instead.
 */
export class ToolExecutionError extends Error {
  constructor(
    message: string,
    public suggestion?: string,
  ) {
    super(message);
    this.name = 'ToolExecutionError';
    Object.setPrototypeOf(this, ToolExecutionError.prototype);
  }

  /**
   * Format the error message for LLM consumption
   */
  toUserMessage(): string {
    if (this.suggestion) {
      return `${this.message}\n\nSuggestion: ${this.suggestion}`;
    }
    return this.message;
  }
}

/**
 * Docs for running the server yourself — the remedy for every plan restriction.
 */
const SELF_RUN_DOCS = 'https://github.com/qase-tms/qase-mcp-server/blob/main/docs/self-run.md';

/**
 * A 403 from Qase means one of two unrelated things: the workspace's plan does not
 * include the feature (the hosted connector requires a paid plan), or the user really
 * lacks permission. Only the first is a plan problem, and describing it as a missing
 * permission sends people hunting for a role or license that is already correct.
 */
const PLAN_RESTRICTION_PATTERN = /\b(?:current|your)\s+plan\b|\bupgrade\b|\bplan\s+tier\b/i;

/**
 * Machine-readable codes the API sends for a plan restriction. Preferred over the
 * message text, which is free to be reworded at any time.
 */
const PLAN_RESTRICTION_CODES = new Set(['plan_required']);

function planRestrictionMessage(message: string): string {
  return (
    `Plan restriction: ${message} The hosted Qase MCP connector is available on every ` +
    `paid plan, not on Free — this is a workspace plan limit, not an account or role ` +
    `misconfiguration. Run the server yourself with your own QASE_API_TOKEN instead: ` +
    `Qase MCP works on every plan that way.`
  );
}

/**
 * A 401 means different things per token source: a per-request Bearer token was
 * revoked or expired and only re-authorizing the connector helps, while for a
 * self-run server the operator's QASE_API_TOKEN is wrong. The 401 message and its
 * suggestion both come from here so they cannot disagree.
 */
function authFailureAdvice(): { message: string; suggestion: string } {
  if (hasRequestToken()) {
    return {
      message:
        'The access token was rejected: it has expired or was revoked. ' +
        'Reconnect or re-authorize the Qase connector in your MCP client or gateway.',
      suggestion:
        'Reconnect or re-authorize the Qase connector in your MCP client or gateway, then retry.',
    };
  }
  return {
    message: 'Please check your QASE_API_TOKEN environment variable.',
    suggestion: 'Check that QASE_API_TOKEN environment variable is set correctly.',
  };
}

function isPlanRestriction(data: unknown, message: string): boolean {
  const body = data as { code?: unknown; errorCode?: unknown } | undefined;
  const code = body?.code ?? body?.errorCode;
  if (typeof code === 'string' && PLAN_RESTRICTION_CODES.has(code.toLowerCase())) {
    return true;
  }
  return PLAN_RESTRICTION_PATTERN.test(message);
}

/**
 * The API names the refused field separately — `errorFields` on a 400, `errors`
 * on a 422 — and the top-level message alone ("Data is invalid.") does not.
 */
function withFieldErrors(message: string, data: any): string {
  const details: string[] = [];
  if (Array.isArray(data?.errorFields)) {
    for (const f of data.errorFields) {
      if (f?.field && f?.error) details.push(`${f.field}: ${f.error}`);
    }
  } else if (data?.errors && typeof data.errors === 'object') {
    for (const [field, errors] of Object.entries(data.errors)) {
      const text = Array.isArray(errors) ? errors.join(' ') : String(errors);
      details.push(`${field}: ${text}`);
    }
  }
  return details.length ? `${message} ${details.join('; ')}` : message;
}

/**
 * Format API error into a user-friendly message
 *
 * @param error - The error to format
 * @returns Formatted error message
 */
export function formatApiError(error: unknown): string {
  // Handle Axios errors (most common from API calls)
  const axiosError = error as AxiosError;
  if (axiosError.isAxiosError || error instanceof AxiosError) {
    const status = axiosError.response?.status;
    const data = axiosError.response?.data as any;
    const message = withFieldErrors(
      data?.errorMessage || data?.message || axiosError.message,
      data,
    );

    // Format based on HTTP status code
    switch (status) {
      case 401:
        return `Authentication failed: ${message}. ${authFailureAdvice().message}`;
      case 402:
        return planRestrictionMessage(String(message ?? ''));
      case 403:
        if (isPlanRestriction(data, String(message ?? ''))) {
          return planRestrictionMessage(String(message ?? ''));
        }
        return `Access forbidden: ${message}. You don't have permission to perform this action.`;
      case 404:
        return `Resource not found: ${message}`;
      case 400:
        return `Invalid request: ${message}`;
      case 422:
        return `Validation error: ${message}`;
      case 429: {
        const wait = Number(axiosError.response?.headers?.['retry-after']);
        const after = wait > 0 ? ` Retry after ${wait}s.` : ' Please try again later.';
        return `Rate limit exceeded: ${String(message ?? '').replace(/\.+$/, '')}.${after}`;
      }
      case 507:
        return `Insufficient storage: ${message}. The Qase team account has no free space left for attachments.`;
      case 500:
      case 502:
      case 503:
      case 504:
        return `Qase API server error: ${message}. Please try again later.`;
      default:
        return message || 'Unknown API error occurred';
    }
  }

  // Handle QaseApiError
  if (error instanceof QaseApiError) {
    return error.message;
  }

  // Handle generic Error
  if (error instanceof Error) {
    return error.message;
  }

  // Handle unknown error types
  return String(error);
}

/**
 * Type guard to check if an error is an authentication error (401)
 *
 * @param error - The error to check
 * @returns True if the error is a 401 authentication error
 */
export function isAuthenticationError(error: unknown): boolean {
  const axiosError = error as AxiosError;
  return (
    (axiosError.isAxiosError || error instanceof AxiosError) && axiosError.response?.status === 401
  );
}

/**
 * Type guard to check if an error is a not found error (404)
 *
 * @param error - The error to check
 * @returns True if the error is a 404 not found error
 */
export function isNotFoundError(error: unknown): boolean {
  const axiosError = error as AxiosError;
  return (
    (axiosError.isAxiosError || error instanceof AxiosError) && axiosError.response?.status === 404
  );
}

/**
 * Type guard to check if an error is a validation error (400 or 422)
 *
 * @param error - The error to check
 * @returns True if the error is a validation error
 */
export function isValidationError(error: unknown): boolean {
  const axiosError = error as AxiosError;
  return (
    (axiosError.isAxiosError || error instanceof AxiosError) &&
    (axiosError.response?.status === 400 || axiosError.response?.status === 422)
  );
}

/**
 * Type guard to check if an error is a rate limit error (429)
 *
 * @param error - The error to check
 * @returns True if the error is a rate limit error
 */
export function isRateLimitError(error: unknown): boolean {
  const axiosError = error as AxiosError;
  return (
    (axiosError.isAxiosError || error instanceof AxiosError) && axiosError.response?.status === 429
  );
}

/**
 * Helper to wrap promises in neverthrow Result type
 *
 * Converts Promise<T> to ResultAsync<T, string> with formatted error messages
 *
 * @param promise - The promise to wrap
 * @returns ResultAsync with formatted error on rejection
 *
 * @example
 * ```typescript
 * const result = await toResultAsync(apiClient.projects.getProjects());
 * result.match(
 *   (projects) => console.log(projects),
 *   (error) => console.error(error)
 * );
 * ```
 */
export function toResultAsync<T>(promise: Promise<T>): ResultAsync<T, string> {
  return ResultAsync.fromPromise(promise, formatApiError);
}

/**
 * Create a ToolExecutionError from an API error with helpful suggestions
 *
 * @param error - The formatted error message
 * @param context - Optional context about the operation (e.g., "creating project")
 * @returns ToolExecutionError with suggestion for recovery
 */
export function createToolError(error: string, context?: string): ToolExecutionError {
  const suggestion = getSuggestionForError(error, context);
  return new ToolExecutionError(error, suggestion);
}

/**
 * Get a helpful suggestion based on the error message
 */
function getSuggestionForError(error: string, context?: string): string | undefined {
  const lowerError = error.toLowerCase();

  // Authentication errors
  if (lowerError.includes('authentication failed') || lowerError.includes('401')) {
    return authFailureAdvice().suggestion;
  }

  // Plan restrictions — a 403 no change of role or permission can fix
  if (lowerError.includes('plan restriction')) {
    return (
      `Run the server yourself with your own QASE_API_TOKEN instead of the hosted connector — ` +
      `it works on every plan. Setup: ${SELF_RUN_DOCS}`
    );
  }

  // Permission errors
  if (lowerError.includes('forbidden') || lowerError.includes('403')) {
    return 'Verify you have the required permissions for this operation.';
  }

  // Storage exhausted (507) — retrying changes nothing until space is freed.
  if (lowerError.includes('insufficient storage') || lowerError.includes('507')) {
    return 'Free up space by deleting attachments you no longer need, or upgrade the plan, then retry.';
  }

  // Not found errors
  if (lowerError.includes('not found') || lowerError.includes('404')) {
    return 'Verify the resource exists. Use the appropriate list or get tool to check.';
  }

  // Validation errors - try to provide context-specific suggestions
  if (lowerError.includes('invalid') || lowerError.includes('validation')) {
    if (context?.includes('project')) {
      return 'The project code may already exist, or the input data is invalid. Use list_projects or get_project to check existing projects.';
    }
    if (context?.includes('case')) {
      return 'Verify the project code exists and the case data is valid. Use get_project to check the project.';
    }
    if (context?.includes('run')) {
      return 'Verify the project code exists and the run configuration is valid.';
    }
    return 'Check that all required fields are provided and values are in the correct format.';
  }

  // Rate limiting
  if (lowerError.includes('rate limit') || lowerError.includes('429')) {
    return (
      'Wait a moment before retrying, and do not page through a list in parallel: read the ' +
      'pages one after another with limit 100, narrowed by filters (a run, a status, a time ' +
      'range) so fewer pages are needed.'
    );
  }

  // Server errors
  if (lowerError.includes('server error') || lowerError.includes('5')) {
    return 'This is a temporary server issue. Please try again later.';
  }

  return undefined;
}
