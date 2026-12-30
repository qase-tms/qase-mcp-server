/**
 * Review Comment Operations
 *
 * The discussion on a test case review: add a comment, change it, delete it.
 * Reading goes through qase_list (entity "review_comment"); the API has no
 * endpoint for one comment.
 *
 * A comment belongs to the owner of the API token. Only that person can edit
 * it; the workspace owner can delete it too.
 */

import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError, ToolExecutionError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { ReviewCommentOutput } from '../../utils/output-schemas.js';
import { REVIEW_SETTING } from './reviews.js';
import { changesOf } from './update-guard.js';

/** Limits of the API. */
const MAX_CONTENT = 5000;
const MAX_ATTACHMENTS = 10;

const NOT_A_VERDICT =
  'A comment does not approve, decline or request changes: those actions exist only in the Qase UI.';

const ContentSchema = z.string().min(1).max(MAX_CONTENT);
const AttachmentsSchema = z.array(z.string()).max(MAX_ATTACHMENTS);

const ReviewIdSchema = IdSchema.describe('Review ID, from qase_list {entity: "review"}');
const CommentHashSchema = z
  .guid()
  .describe('Comment hash (a UUID), from qase_list {entity: "review_comment"}');

/** The arguments that become segments of the request path. */
const ReviewPathSchema = z.object({ code: ProjectCodeSchema, review_id: ReviewIdSchema });
const CommentPathSchema = ReviewPathSchema.extend({ hash: CommentHashSchema });

const CreateSchema = ReviewPathSchema.extend({
  content: ContentSchema.describe('Comment text in Markdown'),
  attachments: AttachmentsSchema.optional().describe('Hashes from qase_attachment_upload'),
});

const UpdateSchema = CommentPathSchema.extend({
  content: ContentSchema.optional().describe('New text in Markdown; omit to keep the current one'),
  attachments: AttachmentsSchema.optional().describe(
    'Hashes from qase_attachment_upload. Replaces the list; [] removes all; omit to keep it',
  ),
});

/**
 * Checked here, not only by the schema: tools/call hands the handler raw
 * arguments, and ".." in a path segment rewrites the request path. As a hash it
 * resolves to the review itself, so a comment delete would delete the review.
 */
function checkPath(schema: z.ZodObject, args: Record<string, unknown>): void {
  const parsed = schema.safeParse(args);
  if (parsed.success) return;
  const field = String(parsed.error.issues[0].path[0]);
  throw new ToolExecutionError(
    `Invalid ${field}: ${JSON.stringify(args[field])}.`,
    `Pass ${field} as: ${schema.shape[field].description}.`,
  );
}

/** What to do about the refusals specific to comments, by the API's wording. */
const ADVICE: Array<[RegExp, string]> = [
  [/review is not enabled for this project/i, `${REVIEW_SETTING} Turn it on, then retry.`],
  [
    /no access to update comment/i,
    'Only the author of a comment can edit it, and this server acts as the owner of the API ' +
      'token. Add a new comment with qase_review_comment_create instead.',
  ],
  [
    /no access to delete comment/i,
    'Only the author of a comment or the workspace owner can delete it, and this server acts as ' +
      'the owner of the API token.',
  ],
  [
    /comments can be added to open requests/i,
    'The review is merged or declined, so it takes no new comments. Read its status with ' +
      'qase_get {entity: "review"}.',
  ],
  [
    /attachment not found/i,
    'Upload the file to the same project with qase_attachment_upload and pass the hash it returns.',
  ],
  [
    /comment not found/i,
    'List the comments of this review with qase_list {entity: "review_comment", filters: ' +
      '{"review_id": …}}. A deleted comment is not listed.',
  ],
];

function commentError(error: string, operation: string): never {
  const advice = ADVICE.find(([pattern]) => pattern.test(error))?.[1];
  if (advice) throw new ToolExecutionError(error, advice);
  throw createToolError(error, operation);
}

async function create(args: z.infer<typeof CreateSchema>) {
  checkPath(ReviewPathSchema, args);
  const { code, review_id, content, attachments } = args;
  const result = await toResultAsync(
    getApiClient().reviews.createReviewComment(code, review_id, {
      content,
      ...(attachments && { attachments }),
    }),
  );
  return result.match(
    (r) => ({ review_id, ...r.data.result }),
    (e) => commentError(e, 'review comment creation'),
  );
}

async function update(args: z.infer<typeof UpdateSchema>) {
  const { code, review_id, hash, ...data } = changesOf(
    args,
    UpdateSchema,
    ['code', 'review_id', 'hash'],
    'qase_review_comment_update',
  );
  checkPath(CommentPathSchema, args);
  const result = await toResultAsync(
    getApiClient().reviews.updateReviewComment(code, review_id, hash, data),
  );
  return result.match(
    (r) => ({ review_id, hash, ...r.data.result }),
    (e) => commentError(e, 'review comment update'),
  );
}

async function del(args: z.infer<typeof CommentPathSchema>) {
  checkPath(CommentPathSchema, args);
  const { code, review_id, hash } = args;
  const result = await toResultAsync(
    getApiClient().reviews.deleteReviewComment(code, review_id, hash),
  );
  return result.match(
    () => ({ success: true, review_id, hash }),
    (e) => commentError(e, 'review comment deletion'),
  );
}

toolRegistry.register({
  name: 'qase_review_comment_create',
  title: 'Comment on case review',
  description:
    'Add a comment to an open test case review, in Markdown, with optional attachments. The comment is posted as the owner of the API token. It does not approve or decline the review — those are UI-only. Read the comments with qase_list (entity "review_comment"). Cost: one API call, about 0.5s.',
  help:
    `Add a comment to a test case review. \`content\` is Markdown, 1 to ${MAX_CONTENT} characters; ` +
    `\`attachments\` takes up to ${MAX_ATTACHMENTS} hashes of files uploaded to the same project ` +
    'with qase_attachment_upload. The comment is posted as the owner of the API token and Qase ' +
    'notifies people as it does for a comment written in the UI. Only an open review takes ' +
    `comments; a merged or declined one refuses them. ${NOT_A_VERDICT} ${REVIEW_SETTING} ` +
    'Returns the comment with its `hash`, which ' +
    'qase_review_comment_update and qase_review_comment_delete take. To read the discussion, use ' +
    'qase_list with entity "review_comment" and filters {"review_id": …}. Cost: one API call, ' +
    'about 0.5s.',
  schema: CreateSchema,
  handler: create,
  effect: 'create',
  outputSchema: ReviewCommentOutput,
});

toolRegistry.register({
  name: 'qase_review_comment_update',
  title: 'Update review comment',
  description:
    'Change the text or the attachments of a comment on a test case review, by review ID and comment hash. Only the fields you pass change; `attachments` replaces the whole list. Only the author of the comment (the owner of the API token) can edit it. Cost: one API call, about 0.5s.',
  help:
    'Change a comment on a test case review. Comments are addressed by review ID and hash; find ' +
    'the hash with qase_list (entity "review_comment", filters {"review_id": …}). Pass `content`, ' +
    '`attachments` or both; what you leave out keeps its value. `attachments` replaces the whole ' +
    'list, and [] removes every attachment. Only the author can ' +
    'edit a comment, and this server acts as the owner of the API token, so comments of other ' +
    'people are refused even to the workspace owner. A call with nothing to change is refused ' +
    'before it reaches the API, and a null value counts as not passed. Cost: one API call, about ' +
    '0.5s.',
  schema: UpdateSchema,
  handler: update,
  effect: 'update',
  outputSchema: ReviewCommentOutput,
});

toolRegistry.register({
  name: 'qase_review_comment_delete',
  title: 'Delete review comment',
  description:
    'Delete one comment from a test case review, by review ID and comment hash. The review and its other comments are untouched. Only the author of the comment or the workspace owner can do it. Cannot be undone through the API; asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete one comment from a test case review, addressed by review ID and hash; find the hash ' +
    'with qase_list (entity "review_comment", filters {"review_id": …}). The review ' +
    'and its other comments are untouched. Only the author of the comment or the ' +
    'workspace owner can delete it, and this server acts as the owner of the API token. The API ' +
    'cannot restore a deleted comment; to correct one, use qase_review_comment_update. Deletion ' +
    'asks the user for confirmation and does not proceed without it. Cost: one API call, about ' +
    '0.4s.',
  schema: CommentPathSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
