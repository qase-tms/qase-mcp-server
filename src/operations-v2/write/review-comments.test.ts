/**
 * Tests for the review comment tools: what is sent, what comes back, and that
 * each refusal of the API is answered with the step that fixes it.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();

jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    reviews: {
      createReviewComment: mockCreate,
      updateReviewComment: mockUpdate,
      deleteReviewComment: mockDelete,
    },
  }),
}));

import './review-comments.js';
import { toolRegistry } from '../../utils/registry.js';

const HASH = '0198ad2c-d802-70ff-82ac-b1ff13ddd576';
const COMMENT = {
  hash: HASH,
  content: 'Looks good',
  author_uuid: '0198ad2c-0000-70ff-82ac-b1ff13ddd576',
  attachments: [],
  created_at: '2026-12-30T10:00:00+00:00',
  updated_at: '2026-12-30T10:00:00+00:00',
};

const invoke = (tool: string, args: Record<string, unknown>) =>
  toolRegistry.getHandler(tool)!({ code: 'DEMO', review_id: 12, ...args });

const reject = (mock: jest.Mock, status: number, errorMessage: string) =>
  mock.mockReturnValue(
    Promise.reject({
      isAxiosError: true,
      message: `Request failed with status code ${status}`,
      response: { status, data: { status: false, errorMessage } },
    }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockReturnValue(Promise.resolve({ data: { status: true, result: COMMENT } }));
  mockUpdate.mockReturnValue(Promise.resolve({ data: { status: true, result: COMMENT } }));
  mockDelete.mockReturnValue(Promise.resolve({ data: { status: true, result: { hash: HASH } } }));
});

describe('qase_review_comment_create', () => {
  it('sends the text alone and returns the comment with its review', async () => {
    const result = await invoke('qase_review_comment_create', { content: 'Looks good' });

    expect(mockCreate).toHaveBeenCalledWith('DEMO', 12, { content: 'Looks good' });
    expect(result).toEqual({ review_id: 12, ...COMMENT });
  });

  it('sends attachment hashes', async () => {
    await invoke('qase_review_comment_create', { content: 'See file', attachments: ['abc'] });

    expect(mockCreate).toHaveBeenCalledWith('DEMO', 12, {
      content: 'See file',
      attachments: ['abc'],
    });
  });

  it('publishes the limits of the API', () => {
    const { properties, required } = toolRegistry.getTool('qase_review_comment_create')!
      .inputSchema as any;

    expect(properties.content).toMatchObject({ minLength: 1, maxLength: 5000 });
    expect(properties.attachments).toMatchObject({ maxItems: 10 });
    expect(required).toEqual(['code', 'review_id', 'content']);
  });

  it('says that a comment is not an approval', () => {
    expect(toolRegistry.getTool('qase_review_comment_create')!.description).toMatch(
      /does not approve or decline/,
    );
  });
});

describe('qase_review_comment_update', () => {
  it('sends only the fields passed', async () => {
    await invoke('qase_review_comment_update', { hash: HASH, content: 'Edited' });

    expect(mockUpdate).toHaveBeenCalledWith('DEMO', 12, HASH, { content: 'Edited' });
  });

  it('sends an empty attachment list, which removes them', async () => {
    await invoke('qase_review_comment_update', { hash: HASH, attachments: [] });

    expect(mockUpdate).toHaveBeenCalledWith('DEMO', 12, HASH, { attachments: [] });
  });

  it.each([
    ['nothing to change', {}, /Nothing to update/],
    ['only a null', { content: null }, /Nothing to update/],
    ['a misspelt field', { text: 'Edited' }, /Unknown field "text"/],
  ])('refuses %s before calling the API', async (_name, extra, message) => {
    await expect(invoke('qase_review_comment_update', { hash: HASH, ...extra })).rejects.toThrow(
      message,
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('qase_review_comment_delete', () => {
  it('deletes by review and hash', async () => {
    const result = await invoke('qase_review_comment_delete', { hash: HASH });

    expect(mockDelete).toHaveBeenCalledWith('DEMO', 12, HASH);
    expect(result).toEqual({ success: true, review_id: 12, hash: HASH });
  });
});

// ".." in a path segment rewrites the request path. As a hash it addresses the
// review itself: a comment delete sent DELETE /review/DEMO/12/.
describe('path arguments', () => {
  const hashes = ['..', '.', '', '../..', `${HASH}/..`, 12, null, undefined];
  const tools = [
    ['qase_review_comment_create', mockCreate, { content: 'x' }],
    ['qase_review_comment_update', mockUpdate, { hash: HASH, content: 'x' }],
    ['qase_review_comment_delete', mockDelete, { hash: HASH }],
  ] as const;
  const cases = tools.flatMap(([tool, mock, args]) => [
    // A missing code is answered by the registry, for every tool.
    ...['..', '.', '', 'A/B', null].map((v) => [tool, 'code', v, mock, args] as const),
    ...['..', '.', '', '12', 0, 1.5, null, undefined].map(
      (v) => [tool, 'review_id', v, mock, args] as const,
    ),
    ...('hash' in args ? hashes : []).map((v) => [tool, 'hash', v, mock, args] as const),
  ]);

  it.each(cases)('%s refuses %s %p before calling the API', async (tool, field, v, mock, args) => {
    await expect(invoke(tool, { ...args, [field]: v })).rejects.toMatchObject({
      message: expect.stringContaining(`Invalid ${field}:`),
      suggestion: expect.stringContaining(`Pass ${field} as:`),
    });
    expect(mock).not.toHaveBeenCalled();
  });

  it.each(['qase_review_comment_update', 'qase_review_comment_delete'])(
    'a hash that is not a UUID is refused by the published schema of %s',
    (tool) => {
      const { hash } = toolRegistry.getTool(tool)!.inputSchema.properties as any;

      expect(hash).toMatchObject({ type: 'string', format: 'uuid' });
      expect(new RegExp(hash.pattern).test(HASH)).toBe(true);
      expect(new RegExp(hash.pattern).test('..')).toBe(false);
    },
  );
});

describe('error guidance', () => {
  const create = ['qase_review_comment_create', mockCreate, { content: 'x' }] as const;
  const update = ['qase_review_comment_update', mockUpdate, { hash: HASH, content: 'x' }] as const;
  const del = ['qase_review_comment_delete', mockDelete, { hash: HASH }] as const;

  it.each([
    [create, 403, 'Review is not enabled for this project.', /enabled in the project settings/],
    [create, 422, 'Comments can be added to open requests.', /merged or declined/],
    [create, 422, 'Attachment not found: abc', /qase_attachment_upload/],
    [update, 403, 'No access to update comment', /Only the author/],
    [update, 404, 'Comment not found.', /review_comment/],
    [del, 403, 'No access to delete comment', /workspace owner/],
    [del, 404, 'Comment not found.', /review_comment/],
  ])('%#: %s', async ([tool, mock, args], status, message, suggestion) => {
    reject(mock, status, message);

    await expect(invoke(tool, args)).rejects.toMatchObject({
      message: expect.stringContaining(message),
      suggestion: expect.stringMatching(suggestion),
    });
  });

  it('falls back to the general advice for any other refusal', async () => {
    reject(mockCreate, 403, 'Only workspace members can access this method.');

    await expect(invoke('qase_review_comment_create', { content: 'x' })).rejects.toMatchObject({
      suggestion: 'Verify you have the required permissions for this operation.',
    });
  });
});
