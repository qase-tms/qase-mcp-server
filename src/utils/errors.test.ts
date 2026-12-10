/**
 * Error Handling Tests
 */

import { describe, it, expect } from '@jest/globals';
import {
  formatApiError,
  isAuthenticationError,
  isNotFoundError,
  isValidationError,
  isRateLimitError,
  ToolExecutionError,
  createToolError,
} from './errors.js';
import { AxiosError } from 'axios';
import { requestTokenStorage } from './auth-context.js';

describe('Error Utilities', () => {
  describe('formatApiError', () => {
    it('should format authentication error (401)', () => {
      const error = {
        response: {
          status: 401,
          data: { message: 'Invalid token' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Authentication failed');
      expect(formatted).toContain('QASE_API_TOKEN');
    });

    it('should tell a per-request Bearer caller to reconnect, not to set QASE_API_TOKEN', () => {
      const token = 'oauth-access-token-abc123';
      const error = {
        response: { status: 401, data: { message: 'Invalid token' } },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = requestTokenStorage.run(token, () => formatApiError(error));
      expect(formatted).toContain('Authentication failed');
      expect(formatted).toMatch(/expired or was revoked/);
      expect(formatted).toMatch(/re-authorize the Qase connector/);
      expect(formatted).not.toContain('QASE_API_TOKEN');
      expect(formatted).not.toContain(token);
      expect(formatted).not.toContain(token.slice(0, 8));
    });

    // Shapes the Qase API returned on a live workspace (2026-12-01).
    it('names the field a 400 refused, from errorFields', () => {
      const error = {
        response: {
          status: 400,
          data: {
            status: false,
            errorMessage: 'Data is invalid.',
            errorFields: [{ field: 'cases.0', error: 'The cases.0 must be an integer.' }],
          },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;
      expect(formatApiError(error)).toBe(
        'Invalid request: Data is invalid. cases.0: The cases.0 must be an integer.',
      );
    });

    it('names the field a 422 refused, from errors', () => {
      const msg = 'The selected field value is invalid. Allowed values: 0, 1, 2, 3.';
      const error = {
        response: { status: 422, data: { message: msg, errors: { severity: [msg] } } },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;
      expect(formatApiError(error)).toBe(`Validation error: ${msg} severity: ${msg}`);
    });

    it('should format forbidden error (403)', () => {
      const error = {
        response: {
          status: 403,
          data: { message: 'Access denied' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Access forbidden');
    });

    it('should keep permission wording for a plain forbidden error (403)', () => {
      const error = {
        response: {
          status: 403,
          data: { message: 'Access denied' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain("You don't have permission");
      expect(formatted).not.toContain('Plan restriction');
    });

    it('should format a plan restriction (403) as a plan problem, not a permission problem', () => {
      const error = {
        response: {
          status: 403,
          data: {
            status: false,
            errorMessage:
              'This feature isn\u2019t available on your current plan. Please upgrade to access it.',
          },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Plan restriction');
      expect(formatted).toContain('available on your current plan');
      expect(formatted).not.toMatch(/permission/i);
    });

    it('should name the self-run remedy in a plan restriction (403)', () => {
      const error = {
        response: {
          status: 403,
          data: { message: 'Upgrade your plan to use this feature.' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('QASE_API_TOKEN');
      expect(formatted).toMatch(/run the server yourself/i);
    });

    it('should name paid plans, not Enterprise, as the hosted connector requirement', () => {
      const error = {
        response: {
          status: 402,
          data: { status: false, errorMessage: 'Upgrade required.' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('every paid plan');
      expect(formatted).not.toMatch(/enterprise/i);
    });

    it('should format a plan refusal sent as 402', () => {
      const error = {
        response: {
          status: 402,
          data: {
            status: false,
            errorMessage:
              'This feature isn\u2019t available on your current plan. Please upgrade to access it.',
          },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Plan restriction');
      expect(formatted).toContain('available on your current plan');
      expect(formatted).not.toMatch(/permission/i);
      expect(formatted).toContain('QASE_API_TOKEN');
    });

    it('should treat a 402 as a plan refusal whatever its message says', () => {
      const error = {
        response: {
          status: 402,
          data: { status: false, errorMessage: 'Forbidden' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Plan restriction');
      expect(formatted).not.toMatch(/permission/i);
    });

    it('should word a 402 and a 403 plan refusal identically', () => {
      const body = {
        status: false,
        errorMessage: 'Please upgrade your plan to use this feature.',
      };
      const as = (status: number) =>
        formatApiError({
          response: { status, data: body },
          message: 'Request failed',
          isAxiosError: true,
        } as AxiosError);

      expect(as(402)).toBe(as(403));
    });

    it('should treat code "plan_required" as a plan restriction (403)', () => {
      const error = {
        response: {
          status: 403,
          data: { code: 'plan_required', message: 'Forbidden' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Plan restriction');
      expect(formatted).not.toMatch(/permission/i);
    });

    it('should treat errorCode "plan_required" as a plan restriction (403)', () => {
      const error = {
        response: {
          status: 403,
          data: { status: false, errorMessage: 'Forbidden', errorCode: 'plan_required' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Plan restriction');
    });

    it('should keep permission wording for a 403 carrying an unrelated code', () => {
      const error = {
        response: {
          status: 403,
          data: { code: 'access_denied', message: 'Forbidden' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Access forbidden');
      expect(formatted).not.toContain('Plan restriction');
    });

    it('should not mistake a forbidden test plan for a plan restriction (403)', () => {
      const error = {
        response: {
          status: 403,
          data: { message: 'You do not have access to this test plan' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Access forbidden');
      expect(formatted).not.toContain('Plan restriction');
    });

    it('should format not found error (404)', () => {
      const error = {
        response: {
          status: 404,
          data: { message: 'Project not found' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Resource not found');
    });

    it('should format validation error (400)', () => {
      const error = {
        response: {
          status: 400,
          data: { message: 'Invalid input' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Invalid request');
    });

    it('should format unprocessable entity error (422)', () => {
      const error = {
        response: {
          status: 422,
          data: { message: 'Validation failed' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Validation error');
    });

    it('should format rate limit error (429)', () => {
      const error = {
        response: {
          status: 429,
          data: { message: 'Too many requests' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Rate limit exceeded');
    });

    // Seen in the logs (2026-12-08): "API rate limit exceeded.. Please try again later."
    it('says how long to wait on a 429, without a doubled full stop', () => {
      const error = {
        response: {
          status: 429,
          data: { message: 'API rate limit exceeded.' },
          headers: { 'retry-after': '12' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as unknown as AxiosError;

      expect(formatApiError(error)).toBe(
        'Rate limit exceeded: API rate limit exceeded. Retry after 12s.',
      );
    });

    it('should format server error (500)', () => {
      const error = {
        response: {
          status: 500,
          data: { message: 'Internal server error' },
        },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toContain('Qase API server error');
    });

    it('should handle non-Axios errors', () => {
      const error = new Error('Generic error');
      const formatted = formatApiError(error);
      expect(formatted).toBe('Generic error');
    });

    it('should handle errors without response', () => {
      const error = {
        message: 'Network error',
        isAxiosError: true,
      } as AxiosError;

      const formatted = formatApiError(error);
      expect(formatted).toBe('Network error');
    });
  });

  describe('isAuthenticationError', () => {
    it('should return true for 401 errors', () => {
      const error = {
        response: { status: 401 },
        isAxiosError: true,
      } as AxiosError;
      expect(isAuthenticationError(error)).toBe(true);
    });

    it('should return false for non-401 errors', () => {
      const error = {
        response: { status: 404 },
        isAxiosError: true,
      } as AxiosError;
      expect(isAuthenticationError(error)).toBe(false);
    });

    it('should return false for non-Axios errors', () => {
      const error = new Error('Not an Axios error');
      expect(isAuthenticationError(error)).toBe(false);
    });
  });

  describe('isNotFoundError', () => {
    it('should return true for 404 errors', () => {
      const error = {
        response: { status: 404 },
        isAxiosError: true,
      } as AxiosError;
      expect(isNotFoundError(error)).toBe(true);
    });

    it('should return false for non-404 errors', () => {
      const error = {
        response: { status: 500 },
        isAxiosError: true,
      } as AxiosError;
      expect(isNotFoundError(error)).toBe(false);
    });
  });

  describe('isValidationError', () => {
    it('should return true for 400 errors', () => {
      const error = {
        response: { status: 400 },
        isAxiosError: true,
      } as AxiosError;
      expect(isValidationError(error)).toBe(true);
    });

    it('should return true for 422 errors', () => {
      const error = {
        response: { status: 422 },
        isAxiosError: true,
      } as AxiosError;
      expect(isValidationError(error)).toBe(true);
    });

    it('should return false for other errors', () => {
      const error = {
        response: { status: 500 },
        isAxiosError: true,
      } as AxiosError;
      expect(isValidationError(error)).toBe(false);
    });
  });

  describe('isRateLimitError', () => {
    it('should return true for 429 errors', () => {
      const error = {
        response: { status: 429 },
        isAxiosError: true,
      } as AxiosError;
      expect(isRateLimitError(error)).toBe(true);
    });

    it('should return false for non-429 errors', () => {
      const error = {
        response: { status: 401 },
        isAxiosError: true,
      } as AxiosError;
      expect(isRateLimitError(error)).toBe(false);
    });
  });

  describe('ToolExecutionError', () => {
    it('should create error with message only', () => {
      const error = new ToolExecutionError('Operation failed');
      expect(error.message).toBe('Operation failed');
      expect(error.name).toBe('ToolExecutionError');
      expect(error.suggestion).toBeUndefined();
    });

    it('should create error with message and suggestion', () => {
      const error = new ToolExecutionError(
        'Project not found',
        'Use list_projects to check existing projects',
      );
      expect(error.message).toBe('Project not found');
      expect(error.suggestion).toBe('Use list_projects to check existing projects');
    });

    it('should format user message without suggestion', () => {
      const error = new ToolExecutionError('Operation failed');
      expect(error.toUserMessage()).toBe('Operation failed');
    });

    it('should format user message with suggestion', () => {
      const error = new ToolExecutionError('Project not found', 'Check the project code');
      expect(error.toUserMessage()).toBe('Project not found\n\nSuggestion: Check the project code');
    });

    it('should be instanceof Error', () => {
      const error = new ToolExecutionError('Test');
      expect(error instanceof Error).toBe(true);
      expect(error instanceof ToolExecutionError).toBe(true);
    });
  });

  describe('createToolError', () => {
    it('should create error with authentication suggestion', () => {
      const error = createToolError('Authentication failed: Invalid token');
      expect(error.suggestion).toContain('QASE_API_TOKEN');
    });

    it('should suggest reconnecting for a 401 under a per-request Bearer token', () => {
      const error = requestTokenStorage.run('oauth-access-token-abc123', () =>
        createToolError('Authentication failed: Invalid token'),
      );
      expect(error.suggestion).toMatch(/re-authorize the Qase connector/);
      expect(error.suggestion).not.toContain('QASE_API_TOKEN');
    });

    it('should create error with permission suggestion for 403', () => {
      const error = createToolError('Access forbidden: No access to project');
      expect(error.suggestion).toContain('permission');
    });

    it('should suggest self-run instead of permissions for a plan restriction', () => {
      const error = createToolError(
        "Plan restriction: This feature isn't available on your current plan.",
      );
      expect(error.suggestion).toMatch(/run the server yourself/i);
      expect(error.suggestion).toContain('QASE_API_TOKEN');
      expect(error.suggestion).not.toMatch(/permission/i);
    });

    it('should suggest self-run for a 402-sourced plan restriction', () => {
      const formatted = formatApiError({
        response: { status: 402, data: { status: false, errorMessage: 'Upgrade required.' } },
        message: 'Request failed',
        isAxiosError: true,
      } as AxiosError);

      const error = createToolError(formatted, 'project context');
      expect(error.suggestion).toMatch(/run the server yourself/i);
      expect(error.suggestion).not.toMatch(/permission/i);
    });

    it('should create error with not found suggestion', () => {
      const error = createToolError('Resource not found: Project DEMO');
      expect(error.suggestion).toContain('Verify the resource exists');
    });

    it('should create error with validation suggestion for projects', () => {
      const error = createToolError('Invalid request: Data is invalid', 'creating project');
      expect(error.suggestion).toContain('project code may already exist');
    });

    it('should create error with validation suggestion for cases', () => {
      const error = createToolError('Invalid request: Data is invalid', 'case operation');
      expect(error.suggestion).toContain('project code exists');
    });

    it('should create error with rate limit suggestion', () => {
      const error = createToolError('Rate limit exceeded: Too many requests');
      expect(error.suggestion).toContain('Wait');
    });

    it('tells an agent paging in parallel to read larger pages one after another', () => {
      const error = createToolError('Rate limit exceeded: API rate limit exceeded.');
      expect(error.suggestion).toMatch(/parallel/);
      expect(error.suggestion).toMatch(/limit 100/);
    });

    it('should create error with server error suggestion', () => {
      const error = createToolError('Qase API server error: 500');
      expect(error.suggestion).toContain('temporary');
    });

    it('should create error without suggestion for unknown errors', () => {
      const error = createToolError('Some unknown error');
      expect(error.suggestion).toBeUndefined();
    });
  });
});
