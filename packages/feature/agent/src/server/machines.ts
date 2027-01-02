/**
 * Other computers a chat session can work on with `cockpit --on NAME` (PDR-0016).
 *
 * The desktop app, which shows the Cockpit of several computers, tells each of them the
 * names and addresses of the others (`saveMachines`). That list opens nothing. The first
 * `--on` of a session puts a card in its chat; when the user allows it, the app has the
 * other computer issue a credential for this one session and delivers it here
 * (`acceptGrant`), and `forward` passes the session's requests on with it.
 *
 * A grant is keyed by session and computer: another session, a fork or a session this one
 * starts finds none and asks for itself.
 */
import { Effect } from 'effect';
import { AppError, FSError, NotFoundError, ValidationError } from '@cockpit/effect-core';
import { processState } from '@cockpit/effect-runtime/server/processState';
import { MACHINES_FILE, MACHINE_GRANTS_CREDENTIALS_FILE, mutateJsonFile, readJsonFile, withFileLock, writeJsonFile } from '@cockpit/shared-utils';
import { CONFIRMED } from '../shared/userQuestion';
import { answerSecret, awaitSecret, machineRequest } from './secretRequests';
import { getRunInfo, isRunActive } from './sessionRunHub';

export interface Machine {
  /** Its Cockpit's server id: the same however it is reached or called. */
  id: string;
  name: string;
  address: string;
  online: boolean;
}

export interface MachineEntry extends Machine {
  /** What `--on` takes. */
  on: string;
}

interface Grant {
  sessionId: string;
  machineId: string;
  /** Where it answered when the user allowed it. */
  origin: string;
  /** Named so that it is registered as a secret (redactSecrets.mjs `secretLeaves`). */
  token: string;
  grantedAt: number;
}

const MAX_MACHINES = 100;
const MAX_GRANTS = 500;
const PROBE_TIMEOUT_MS = 6_000;
/** A search over every transcript there may take a while. */
const FORWARD_TIMEOUT_MS = 120_000;

const text = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
const readError = (path: string) => (cause: unknown) => new FSError({ op: 'read', path, cause });
const writeError = (path: string) => (cause: unknown) => new FSError({ op: 'write', path, cause });

// ─── the list ───────────────────────────────────────────────────────────────

/** `Windows PC` → `windows-pc`; letters of any script stay. */
const slug = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'computer';

/** Each with a name of its own for `--on`; two of the same name get a number. */
export function withOnNames(machines: Machine[]): MachineEntry[] {
  const taken = new Set<string>();
  return machines.map((m) => {
    const base = slug(m.name);
    let on = base;
    for (let n = 2; taken.has(on); n++) on = `${base}-${n}`;
    taken.add(on);
    return { ...m, on };
  });
}

export const saveMachines = (raw: unknown): Effect.Effect<MachineEntry[], FSError | ValidationError> => Effect.gen(function* () {
  if (!Array.isArray(raw) || raw.length > MAX_MACHINES) {
    return yield* new ValidationError({ field: 'machines', reason: `a list of at most ${MAX_MACHINES}` });
  }
  const own = process.env.COCKPIT_SERVER_ID;
  const seen = new Set<string>();
  const machines = raw.flatMap((m): Machine[] => {
    const id = text(m?.id, 100);
    const name = text(m?.name, 100);
    if (!id || !name || id === own || seen.has(id)) return [];
    seen.add(id);
    return [{ id, name, address: text(m.address, 300), online: m.online === true }];
  });
  yield* Effect.tryPromise({
    try: () => withFileLock(MACHINES_FILE, () => writeJsonFile(MACHINES_FILE, { machines })),
    catch: writeError(MACHINES_FILE),
  });
  return withOnNames(machines);
});

export const listMachines: Effect.Effect<MachineEntry[], FSError> = Effect.tryPromise({
  try: () => readJsonFile<{ machines?: Machine[] }>(MACHINES_FILE, {}),
  catch: readError(MACHINES_FILE),
}).pipe(Effect.map((saved) => withOnNames(Array.isArray(saved.machines) ? saved.machines : [])));

const findMachine = (name: string) => Effect.gen(function* () {
  const all = yield* listMachines;
  const wanted = name.trim().toLowerCase();
  const found = all.find((m) => m.on === wanted) ?? all.find((m) => m.on === slug(wanted));
  if (found) return found;
  const known = all.length
    ? `known: ${all.map((m) => m.on).join(', ')}`
    : 'none is known yet: the user adds computers in the OpenCockpit desktop app';
  return yield* new NotFoundError({ resource: 'computer', id: `${name} (${known})` });
});

// ─── grants ─────────────────────────────────────────────────────────────────

/** The session a run belongs to: its id once the engine named it, else the run's own key. */
export const sessionOfRun = (runKey: string | null) => (runKey && isRunActive(runKey) ? getRunInfo(runKey)?.sessionId ?? runKey : null);

const grants = Effect.tryPromise({
  try: () => readJsonFile<Grant[]>(MACHINE_GRANTS_CREDENTIALS_FILE, []),
  catch: readError(MACHINE_GRANTS_CREDENTIALS_FILE),
});
const changeGrants = (change: (all: Grant[]) => Grant[]) => Effect.tryPromise({
  try: () => mutateJsonFile<Grant[]>(MACHINE_GRANTS_CREDENTIALS_FILE, [], change),
  catch: writeError(MACHINE_GRANTS_CREDENTIALS_FILE),
});
const grantFor = (sessionId: string, machineId: string) =>
  grants.pipe(Effect.map((all) => all.find((g) => g.sessionId === sessionId && g.machineId === machineId) ?? null));

/** The computers `sessionId` may use, by id. */
export const grantedMachines = (sessionId: string | null) => (sessionId
  ? grants.pipe(Effect.map((all) => new Set(all.filter((g) => g.sessionId === sessionId).map((g) => g.machineId))))
  : Effect.succeed(new Set<string>()));

const send = (origin: string, token: string, path: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) => Effect.tryPromise({
  try: () => fetch(`${origin}${path}`, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` },
    // Followed, a redirect would carry the credential to wherever it points.
    redirect: 'manual',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  }),
  catch: (cause) => new AppError({ message: 'no answer', cause }),
});

/** The first address where the computer `machineId` answers, from here, to this credential. */
const reachableAt = (addresses: string[], token: string, machineId: string) => Effect.gen(function* () {
  for (const address of addresses) {
    const health = yield* send(address, token, '/api/health', {}, PROBE_TIMEOUT_MS).pipe(
      Effect.flatMap((res) => Effect.tryPromise(() => res.json() as Promise<{ serverId?: unknown }>)),
      Effect.orElseSucceed(() => null),
    );
    if (health?.serverId === machineId) return address;
  }
  return null;
});

const originOf = (address: unknown) => {
  if (typeof address !== 'string') return null;
  const url = URL.canParse(address) ? new URL(address) : null;
  return url && /^https?:$/.test(url.protocol) ? url.origin : null;
};

/**
 * The user allowed request `requestId`: keep the credential for the session that asked and
 * let its command go on. `reachable: false` when this computer cannot get there; the card
 * then stays open. A plain answer to the card, without a credential, allows nothing.
 */
export const acceptGrant = (body: { requestId?: unknown; token?: unknown; machineId?: unknown; addresses?: unknown }) => Effect.gen(function* () {
  const request = typeof body.requestId === 'string' ? machineRequest(body.requestId) : null;
  if (!request) return yield* new NotFoundError({ resource: 'request', id: String(body.requestId) });
  const sessionId = sessionOfRun(request.runKey);
  if (body.machineId !== request.machineId || !sessionId) {
    return yield* new ValidationError({ field: 'machineId', reason: 'not the computer that was asked for' });
  }
  const token = text(body.token, 200);
  const addresses = Array.isArray(body.addresses) ? body.addresses.map(originOf).filter((a): a is string => a !== null).slice(0, 5) : [];
  if (!token) return yield* new ValidationError({ field: 'token', reason: 'required' });
  const origin = yield* reachableAt([...new Set(addresses)], token, request.machineId);
  if (!origin) return { reachable: false };
  const { machineId } = request;
  yield* changeGrants((all) => [
    ...all.filter((g) => g.sessionId !== sessionId || g.machineId !== machineId),
    { sessionId, machineId, origin, token, grantedAt: Date.now() },
  ].slice(-MAX_GRANTS));
  yield* answerSecret(request.id, CONFIRMED);
  return { reachable: true };
});

/** Questions open now, by session and computer: two commands at once share one card. */
const asking = processState('machineQuestions', () => new Map<string, Promise<unknown>>());

const askFor = (runKey: string, sessionId: string, machine: MachineEntry, signal: AbortSignal) => Effect.gen(function* () {
  const key = JSON.stringify([sessionId, machine.id]);
  const open = asking.get(key);
  if (open) {
    yield* Effect.promise(() => open);
    return;
  }
  let settle!: () => void;
  asking.set(key, new Promise<void>((resolve) => { settle = resolve; }));
  yield* awaitSecret(runKey, {
    prompt: `Let this session use ${machine.name} (${machine.address})?`,
    question: { machine: { id: machine.id, name: machine.name, address: machine.address } },
  }, signal).pipe(Effect.ensuring(Effect.sync(() => { asking.delete(key); settle(); })));
});

// ─── passing requests on ────────────────────────────────────────────────────

const refused = (status: number, error: string) => Response.json({ error, tag: 'MachineAccess' }, { status });

/**
 * Every root-relative `link` made absolute: the CLI would otherwise complete it with this
 * computer's address. A tool's recorded input or result is left as it was recorded.
 */
function absoluteLinks(body: unknown, origin: string): unknown {
  const walk = (v: unknown, top = false): void => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x)); return; }
    if (!v || typeof v !== 'object') return;
    const node = v as Record<string, unknown>;
    for (const [k, x] of Object.entries(node)) {
      if (top && node.toolRef && (k === 'input' || k === 'result')) continue;
      if (k === 'link' && typeof x === 'string' && x.startsWith('/') && !x.startsWith('//')) node[k] = `${origin}${x}`;
      else walk(x);
    }
  };
  walk(body, true);
  return body;
}

/** `path` (`/api/…?…`) on the computer called `name`, as the session of the calling run. */
export const forward = (req: Request, name: string, path: string) => Effect.gen(function* () {
  const machine = yield* findMachine(name);
  const runKey = req.headers.get('x-cockpit-run-id');
  const sessionId = sessionOfRun(runKey);
  if (!runKey || !sessionId) {
    return refused(403, '--on works only from a chat session running in Cockpit: the user allows it there');
  }
  const command = req.headers.get('x-cockpit-command')?.replace(/ \(on .*\)$/, '');
  const type = req.headers.get('content-type');
  const init: RequestInit = {
    method: req.method,
    headers: {
      ...(type ? { 'content-type': type } : {}),
      ...(command ? { 'x-cockpit-command': command } : {}),
    },
    ...(req.method === 'GET' ? {} : { body: yield* Effect.tryPromise({ try: () => req.text(), catch: (cause) => new AppError({ message: 'unreadable request', cause }) }) }),
  };
  // Twice at most: once with what we have, once more after the user allowed it (again).
  for (let asked = false; ; asked = true) {
    const grant = yield* grantFor(sessionId, machine.id);
    if (grant) {
      const res = yield* send(grant.origin, grant.token, path, init, FORWARD_TIMEOUT_MS, req.signal).pipe(
        Effect.mapError(() => new AppError({ message: `${machine.name} (${grant.origin}) did not answer. Is it on, with Cockpit and Tailscale running?` })),
      );
      if (res.status !== 401) {
        const body = yield* Effect.tryPromise({ try: () => res.text(), catch: (cause) => new AppError({ message: `the answer of ${machine.name} broke off`, cause }) });
        const isJson = /\bjson\b/i.test(res.headers.get('content-type') ?? '');
        if (!isJson) {
          return refused(res.status >= 400 ? res.status : 502, res.status === 404
            ? `${machine.name} has no ${path.split('?')[0]}: update Cockpit there`
            : body.trim().slice(0, 300) || `${machine.name} gave no usable answer`);
        }
        const parsed = yield* Effect.try({ try: () => JSON.parse(body) as unknown, catch: (cause) => new AppError({ message: `${machine.name} gave no usable answer`, cause }) });
        return Response.json(absoluteLinks(parsed, grant.origin), { status: res.status });
      }
      // Taken back, or a day without use.
      yield* changeGrants((all) => all.filter((g) => g.token !== grant.token));
    }
    if (asked) return refused(403, `the user did not allow this session to use ${machine.name}; do not ask again unless they bring it up`);
    yield* askFor(runKey, sessionId, machine, req.signal);
  }
});
