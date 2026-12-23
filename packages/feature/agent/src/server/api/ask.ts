/**
 * POST /api/ask
 * Headers: as /api/secret/request — x-cockpit-run-id puts the card in that run's
 *          chat, otherwise it is a board card naming x-cockpit-caller.
 * Body:    { prompt, options?: string[], detail?, confirm?: true, tier?, command? }
 *
 * Held open until the user answers. Responds { value, outcome }: the answer, or
 * null when declined or expired. Backs `cockpit ask` and the `--confirm` option.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import type { UserQuestion } from '../../shared/userQuestion';
import { awaitExternalSecret, awaitSecret } from '../secretRequests';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_PROMPT = 2000;
const MAX_DETAIL = 10_000;
const MAX_COMMAND = 20_000;
const MAX_OPTIONS = 8;
const MAX_OPTION = 200;

/** Never cut in silence: the user decides on what the card shows. */
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}\n… (${s.length - max} more characters not shown)`);
const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
const invalid = (field: string, reason: string) => Effect.fail(new ValidationError({ field, reason }));

export const POST = handler((req) =>
  Effect.gen(function* () {
    const raw = yield* parseJsonRaw(req);
    const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const prompt = text(body.prompt);
    if (!prompt) return yield* invalid('prompt', 'a non-empty string is required');
    const options = Array.isArray(body.options) ? body.options.map(text) : [];
    if (options.length > MAX_OPTIONS || options.some((o) => !o || o.length > MAX_OPTION)) {
      return yield* invalid('options', `at most ${MAX_OPTIONS}, each 1-${MAX_OPTION} characters`);
    }
    const confirm = body.confirm === true;
    const command = text(body.command);
    if (confirm && !command) return yield* invalid('command', 'confirm needs the command to approve');
    const detail = text(body.detail);
    const question: UserQuestion = {
      ...(options.length ? { options: [...new Set(options)] } : {}),
      ...(detail ? { detail: clip(detail, MAX_DETAIL) } : {}),
      ...(confirm ? { confirm } : {}),
      ...(confirm && text(body.tier) ? { tier: text(body.tier) } : {}),
    };
    const request = { prompt: clip(prompt, MAX_PROMPT), question, ...(command ? { command: clip(command, MAX_COMMAND) } : {}) };
    const runKey = req.headers.get('x-cockpit-run-id');
    const caller = text(req.headers.get('x-cockpit-caller')).slice(0, 100) || 'unknown';
    return ok(runKey
      ? yield* awaitSecret(runKey, request, req.signal)
      : yield* awaitExternalSecret({ ...request, caller }, req.signal));
  })
);
