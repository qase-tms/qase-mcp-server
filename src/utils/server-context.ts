/**
 * Server Context
 *
 * Per-request context for code that sits too far below a request handler to be
 * passed it, carried through AsyncLocalStorage the same way auth-context.ts
 * carries the caller's subject.
 *
 * Two stores live here: the MCP `Server` instance (for server-level features)
 * and the handler's own `ServerContext`, which is what the destructive-action
 * gate needs — it reads the retry's answers, the verified request state, and
 * the protocol era off it.
 */

import { AsyncLocalStorage } from 'async_hooks';
import {
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  inputResponse,
} from '@modelcontextprotocol/server';
import type { InputRequiredResult, Server, ServerContext } from '@modelcontextprotocol/server';
import {
  CONFIRMATION_TTL_SECONDS,
  digestArguments,
  getRequestStateCodec,
  type ConfirmationState,
} from './request-state.js';
import { noteOutcome } from './tool-telemetry.js';
import type { ConfirmationWording } from './registry.js';

/**
 * Per-request server storage.
 * Holds the Server instance for the current request context.
 */
export const serverStorage = new AsyncLocalStorage<Server>();

/**
 * Get the Server instance from the current async context.
 * Returns undefined if called outside of a serverStorage.run() scope.
 */
export function getServer(): Server | undefined {
  return serverStorage.getStore();
}

/** Per-request handler context, for code too far below the handler to be passed it. */
export const requestContextStorage = new AsyncLocalStorage<ServerContext>();

/**
 * Get the current request's handler context.
 * Returns undefined if called outside of a requestContextStorage.run() scope.
 */
export function getRequestContext(): ServerContext | undefined {
  return requestContextStorage.getStore();
}

/** The key the confirmation request and its answer are correlated by. */
const CONFIRM_KEY = 'confirm';

/**
 * Thrown by the destructive-action gate to hand an input-required result up to
 * the `tools/call` handler.
 *
 * Multi-round-trip works by RETURNING the request, but the gate runs several
 * frames below the handler that does the returning, and may be called from a
 * plain tool handler (`(args) => Promise<R>`). An exception is the only way up
 * that does not change every handler's signature.
 */
export class InputRequiredSignal extends Error {
  constructor(readonly result: InputRequiredResult) {
    super('input required');
    this.name = 'InputRequiredSignal';
  }
}

/** Why a destructive action was refused. */
export type RefusalReason =
  /** The client speaks an era on which this server cannot ask at all. */
  | 'unsupported'
  /** The client speaks the right era but never said it can show a prompt. */
  | 'incapable'
  /** The prompt was sent but no usable answer came back for this action. */
  | 'undeliverable'
  /** The human saw the prompt and said no. */
  | 'declined'
  /**
   * The client dropped the prompt instead of answering it.
   *
   * Kept apart from `declined` deliberately. Reporting a cancel as a refusal
   * tells somebody they said no to a question they were never shown — which
   * is exactly how this reached us: a tester was told they had declined a run
   * deletion they had never been asked about.
   */
  | 'cancelled'
  /** A confirm token came back that does not open this call: wrong, stale or expired. */
  | 'token_invalid';

/** Outcome of the destructive-action gate. */
export type DestructiveConfirmation =
  | { allowed: true }
  | { allowed: false; reason: RefusalReason }
  /**
   * The client cannot show a prompt, so the call is held and a token issued
   * instead: the agent asks the person in the conversation and repeats the
   * call with it. Not a refusal — nothing was refused, nothing was done yet.
   */
  | { allowed: false; reason: 'token_required'; token: string };

const REFUSED_UNSUPPORTED = { allowed: false, reason: 'unsupported' } as const;
const REFUSED_INCAPABLE = { allowed: false, reason: 'incapable' } as const;

/** The argument a held call is repeated with; stripped before any handler sees it. */
export const CONFIRM_TOKEN_ARG = 'confirm_token';

/** The confirm token the current call was made with, if any. */
export const confirmTokenStorage = new AsyncLocalStorage<string | undefined>();

/** What every deletion says; a gated tool that deletes nothing passes its own. */
export const DELETE_WORDING: ConfirmationWording = {
  kind: 'destructive action',
  consequence: 'This permanently deletes the resource and cannot be undone.',
  notDone: 'Nothing was deleted.',
  byHand: 'delete it in the Qase UI',
};

/** Options for {@link confirmDestructiveAction}. */
export interface ConfirmOptions {
  /** `strict` never falls back to a token; defaults to `token-fallback`. */
  policy?: 'token-fallback' | 'strict';
  /** Defaults to {@link DELETE_WORDING}. */
  wording?: ConfirmationWording;
}

/**
 * Check a confirm token the agent came back with.
 *
 * The token is the same signed, caller-bound, ten-minute state a prompt uses,
 * so it carries the same pinning: it opens exactly the call it was issued for —
 * this tool, these arguments — and nothing else.
 */
async function acceptToken(
  ctx: ServerContext,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<DestructiveConfirmation> {
  let state: ConfirmationState;
  try {
    state = await getRequestStateCodec().verify(token, ctx);
  } catch {
    return { allowed: false, reason: 'token_invalid' };
  }
  if (state?.tool !== toolName || state.arguments !== digestArguments(args)) {
    return { allowed: false, reason: 'token_invalid' };
  }
  return { allowed: true };
}

/**
 * Whether a 2026 request's own envelope says the client can be shown a form.
 *
 * The capability is per request, not per connection: the SDK refuses to send
 * an input request a client never declared it can handle, and does so by
 * throwing. Reading the same declaration ourselves turns that into an answer
 * the caller can act on instead of an exception from inside the transport.
 */
function clientCanBeAsked(envelope: Record<string, unknown>): boolean {
  const declared = envelope[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: unknown } | undefined;
  return declared?.elicitation !== undefined;
}

/**
 * Ask the user to confirm a destructive action, across a round trip.
 *
 * On the first round there is no answer, so the gate signals an input-required
 * result and the `tools/call` handler returns it; the client collects the
 * answer and retries the same call carrying it. On the retry the answer is
 * read straight off the request.
 *
 * Fail-closed: the action proceeds only on an explicit accept whose signed
 * state names this very call — this tool, with these arguments. No request
 * context, a client on a protocol revision this server cannot ask, a decline,
 * a cancel, an answer belonging to some other confirmation — all refuse, and
 * name the reason so the caller can say what happened.
 */
export async function confirmDestructiveAction(
  toolName: string,
  args: Record<string, unknown>,
  options: ConfirmOptions = {},
): Promise<DestructiveConfirmation> {
  const verdict = await decide(toolName, args, options);
  if (!verdict.allowed) {
    noteOutcome(
      verdict.reason === 'token_required' ? 'confirm_token_issued' : `refused_${verdict.reason}`,
    );
  }
  return verdict;
}

/** Why this client cannot be shown a prompt, or undefined when it can. */
function whyCannotAsk(
  ctx: ServerContext,
): typeof REFUSED_UNSUPPORTED | typeof REFUSED_INCAPABLE | undefined {
  const envelope = ctx.mcpReq.envelope;
  if (envelope === undefined) {
    return getServer()?.getClientCapabilities()?.elicitation ? undefined : REFUSED_UNSUPPORTED;
  }
  return clientCanBeAsked(envelope) ? undefined : REFUSED_INCAPABLE;
}

/** Round two: the client came back with an answer to the prompt. */
function judgeAnswer(
  ctx: ServerContext,
  action: 'accept' | 'decline' | 'cancel',
  toolName: string,
  args: Record<string, unknown>,
): DestructiveConfirmation {
  // The state was already verified by the seam before this handler ran — it
  // is this process's own, for this caller, unexpired. What is left is that
  // the answer belongs to THIS call: the same tool, and the same arguments
  // the human was shown. Neither alone is enough. Without the tool, one
  // confirmation would open every destructive tool; without the arguments,
  // one confirmed deletion would authorise every other deletion by the same
  // tool until the state expired.
  //
  // A plain string comparison, not `timingSafeEqual`: both operands are
  // public values derived from arguments the caller itself sent, and the one
  // from the wire is already integrity-proven, so there is no secret for a
  // timing difference to leak. `timingSafeEqual` would also throw on a
  // length mismatch, which is a shape this has to answer rather than crash.
  const state = ctx.mcpReq.requestState<ConfirmationState>();
  if (state?.tool !== toolName || state.arguments !== digestArguments(args)) {
    // Not a decline: the human never saw these arguments, so nobody said no
    // — and nobody said yes either. Unconfirmed, nothing deleted.
    return { allowed: false, reason: 'undeliverable' };
  }
  if (action === 'accept') return { allowed: true };
  // `cancel` is the client dropping the question, `decline` is a person
  // answering it. Only one of them is somebody saying no.
  return { allowed: false, reason: action === 'cancel' ? 'cancelled' : 'declined' };
}

async function decide(
  toolName: string,
  args: Record<string, unknown>,
  options: ConfirmOptions,
): Promise<DestructiveConfirmation> {
  const policy = options.policy ?? 'token-fallback';
  const wording = options.wording ?? DELETE_WORDING;
  const ctx = getRequestContext();
  if (!ctx) return REFUSED_UNSUPPORTED;

  const token = confirmTokenStorage.getStore();
  if (token !== undefined) {
    // A strict action never issues tokens, so a token offered for one is not
    // something this server handed out for it.
    if (policy === 'strict') return { allowed: false, reason: 'token_invalid' };
    return acceptToken(ctx, token, toolName, args);
  }

  // Round two: the client came back with an answer. `inputResponse` is what
  // separates a refusal from a missing answer — `acceptedContent` reads both
  // as "nothing", which would send a decline round the loop again until it hit
  // the client's maxRounds.
  const answer = inputResponse(ctx.mcpReq.inputResponses, CONFIRM_KEY);
  if (answer.kind === 'elicit') return judgeAnswer(ctx, answer.action, toolName, args);

  // Round one. A 2025-era request carries no per-request envelope. On a
  // stateless leg that is the end of it: the per-request instance never saw an
  // `initialize`, so nothing says the client could answer and there is no
  // connection to ask on — refuse, do not ask.
  //
  // A legacy connection that is still stateful (the SSE transport, and a stdio
  // connection that negotiated 2025) is the exception: that instance DID see
  // `initialize`, and the SDK's own legacy shim fulfils the same
  // input-required return by sending a real `elicitation/create` on it and
  // re-entering this handler with the answer. Declared capabilities are what
  // the shim's gate consults, so they are what decides here too.
  const cannotAsk = whyCannotAsk(ctx);
  if (cannotAsk) {
    if (policy === 'strict') return cannotAsk;
    // Refusing here left deletion broken outright in Claude.ai and every
    // 2025-era HTTP client — about two thirds of delete attempts. The token
    // keeps an explicit second step and the exact-call pinning; what it cannot
    // prove is that a person, not the model, said yes, which is why `strict`
    // exists for the removals too large to leave to that.
    const minted = await getRequestStateCodec().mint(
      { tool: toolName, arguments: digestArguments(args) },
      ctx,
    );
    return { allowed: false, reason: 'token_required', token: minted };
  }

  const argsPreview = previewArguments(args);

  throw new InputRequiredSignal(
    inputRequired({
      inputRequests: {
        [CONFIRM_KEY]: inputRequired.elicit({
          message:
            `Confirm ${wording.kind}: ${toolName}\n\n${argsPreview}\n\n` + wording.consequence,
          // No fields to fill in: accepting the prompt is the confirmation, and
          // the client's own decline button is the refusal. A checkbox on top of
          // that only produced false refusals — people accepted the dialog and
          // left the box at its default.
          requestedSchema: { type: 'object', properties: {} },
        }),
      },
      requestState: await getRequestStateCodec().mint(
        { tool: toolName, arguments: digestArguments(args) },
        ctx,
      ),
    }),
  );
}

function previewArguments(args: Record<string, unknown>): string {
  return Object.entries(args)
    .map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`)
    .join('\n');
}

/** What a held call answers with: the token and how to spend it. */
export function describeTokenRequest(
  toolName: string,
  args: Record<string, unknown>,
  token: string,
): { message: string; structured: Record<string, unknown> } {
  const message =
    `Not done yet: "${toolName}" permanently deletes the resource and cannot be undone, ` +
    `and this client cannot show a confirmation prompt.\n\n` +
    `What would be deleted:\n${previewArguments(args)}\n\n` +
    `Ask the user in the conversation whether to go ahead. Only if they say yes, call ` +
    `${toolName} again with exactly the same arguments plus ${CONFIRM_TOKEN_ARG}: "${token}". ` +
    `The token works once these arguments are unchanged and expires in ${CONFIRMATION_TTL_SECONDS / 60} minutes.`;
  return {
    message,
    structured: {
      confirmation_required: true,
      [CONFIRM_TOKEN_ARG]: token,
      expires_in_seconds: CONFIRMATION_TTL_SECONDS,
    },
  };
}

/** Human-readable explanation for a refused destructive action. */
export function describeRefusal(
  toolName: string,
  reason: RefusalReason,
  wording: ConfirmationWording = DELETE_WORDING,
): string {
  const { kind, notDone, byHand } = wording;
  switch (reason) {
    case 'token_invalid':
      return (
        `Refused "${toolName}": the ${CONFIRM_TOKEN_ARG} does not match this call — it was issued ` +
        `for different arguments, has expired, or was never issued for this action. ${notDone} ` +
        `Call again without ${CONFIRM_TOKEN_ARG} to get a fresh one.`
      );
    case 'unsupported':
      // Two ways out, not one. A 2025-era client CAN be asked — over a
      // long-lived connection, through elicitation — but only if it says it
      // supports it; naming just the protocol upgrade sends people looking
      // for a new client when a capability would do. Claude Desktop, measured
      // on the wire, offers neither: it negotiates 2025-11-25 and declares no
      // elicitation, so for it the UI really is the answer.
      return (
        `Refused "${toolName}": ${kind}s need confirmation, and this client cannot be ` +
        `asked for one — it speaks MCP 2025-11-25 and does not support elicitation. Use a client ` +
        `that negotiates 2026-07-28, or one that supports elicitation over stdio, or ${byHand}.`
      );
    case 'undeliverable':
      return (
        `Refused "${toolName}": the confirmation prompt was not answered, so the action ` +
        `was not confirmed. ${notDone} Retry and answer the prompt.`
      );
    case 'incapable':
      return (
        `Refused "${toolName}": ${kind}s need confirmation, and this client did not ` +
        `declare that it can show one, so there is nowhere to ask. Use a client that supports ` +
        `confirmation prompts, or ${byHand}.`
      );
    case 'declined':
      return `Action "${toolName}" declined by the user. ${notDone}`;
    case 'cancelled':
      return (
        `Action "${toolName}" was not confirmed: the client cancelled the confirmation request ` +
        `instead of answering it. ${notDone} If you were never shown a prompt, the ` +
        `client received the request and dropped it — check that it supports confirmation ` +
        `prompts, or ${byHand}.`
      );
  }
}
