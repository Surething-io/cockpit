/**
 * Keep a Pi session's system prompt fixed while its environment changes.
 *
 * The environment block (date, branch, scripting languages, see piWorkingRules) sits
 * at the end of the system prompt, which starts every request. Rebuilding it on each
 * run would change the first bytes of a resumed session the day after or on another
 * branch, and the whole history behind them would be re-read at full price.
 *
 * So a session records the block it started with and is always resumed with that
 * block. When the environment differs from what the model can still see, the run
 * adds a hidden message carrying the whole current block: new facts go at the end of
 * the context, where they cost nothing that is already cached.
 *
 * "What the model can still see" is judged by what reaches it, not by what was ever
 * sent. Each update is the complete block, so the latest one still in context is the
 * whole truth on its own. Compaction replaces the messages before its kept tail with a
 * summary, so an update that fell into the summarized part no longer counts; a run
 * that sends no earlier history (noHistory) sees only the system prompt's block.
 */
import { systemReminder } from '../shared/systemReminder';

/** Custom entry (outside model context) holding the block the session started with. */
export const ENVIRONMENT_BASELINE_ENTRY = 'cockpit.environment';
/** Custom message (in model context, not displayed) telling the model what changed. */
export const ENVIRONMENT_UPDATE_MESSAGE = 'cockpit.environment-update';

/** The parts of a Pi session entry this module reads. */
export interface EnvironmentEntry {
  type: string;
  id: string;
  customType?: string;
  data?: unknown;
  details?: unknown;
  firstKeptEntryId?: string | null;
}

const blockOf = (value: unknown): string | undefined => {
  const block = (value as { block?: unknown } | undefined)?.block;
  return typeof block === 'string' ? block : undefined;
};

/**
 * From a session branch, oldest first: the block its system prompt carries, and the
 * block the model last saw (the baseline, or the latest update still in its context).
 * `isolated`: the run sends none of the earlier messages, so only the baseline is seen.
 */
export function environmentState(branch: readonly EnvironmentEntry[], isolated = false): { baseline?: string; told?: string } {
  let baseline: string | undefined;
  let told: string | undefined;
  const updates: Array<{ index: number; block: string }> = [];
  const indexOf = new Map(branch.map((entry, index) => [entry.id, index]));
  branch.forEach((entry, index) => {
    if (entry.type === 'custom' && entry.customType === ENVIRONMENT_BASELINE_ENTRY && baseline === undefined) {
      baseline = blockOf(entry.data);
      told = baseline;
    } else if (entry.type === 'custom_message' && entry.customType === ENVIRONMENT_UPDATE_MESSAGE && !isolated) {
      const block = blockOf(entry.details);
      if (block !== undefined) { updates.push({ index, block }); told = block; }
    } else if (entry.type === 'compaction') {
      const kept = entry.firstKeptEntryId ? indexOf.get(entry.firstKeptEntryId) ?? index : index;
      told = updates.findLast((update) => update.index >= kept && update.index < index)?.block ?? baseline;
    }
  });
  return { baseline, told };
}

/** The message telling the model the environment is now `current`; undefined when it already knows. */
export function environmentUpdate(told: string, current: string): string | undefined {
  if (told === current) return undefined;
  return systemReminder(`The environment has changed since this session started. This replaces the Environment section of the system prompt:\n\n${current}`);
}

/** What a run should do with a session's environment before it starts. */
export function planEnvironment(branch: readonly EnvironmentEntry[], current: string, { isolated = false } = {}): {
  /** The block for the system prompt. */
  prompt: string;
  /** Record `current` as the session's baseline (a session that has none yet). */
  recordBaseline: boolean;
  /** A message to append before the next prompt. */
  update?: { text: string; block: string };
} {
  const { baseline, told } = environmentState(branch, isolated);
  if (baseline === undefined) return { prompt: current, recordBaseline: true };
  const text = environmentUpdate(told ?? baseline, current);
  return { prompt: baseline, recordBaseline: false, ...(text && { update: { text, block: current } }) };
}
