/**
 * What a `cockpit ask` (or `--confirm`) card shows besides its text. It travels
 * as a user request like `cockpit secret` does (server/secretRequests.ts), but
 * the answer is ordinary text: shown on the card, never treated as a secret.
 */
export interface UserQuestion {
  /** Answers offered as buttons; the user may always type another one. */
  options?: string[];
  /** More context, under the question. */
  detail?: string;
  /** `--confirm`: approve or decline the command on the card, nothing to type. */
  confirm?: true;
  /** With `confirm`: what the registry says is at stake (bin/cli/registry.mjs `tierOf`). */
  tier?: string;
  /**
   * May this session use that computer (`cockpit --on`, PDR-0016)? Only the desktop app can
   * allow it, by delivering a credential; an answer alone opens nothing.
   */
  machine?: { id: string; name: string; address: string };
}

/** The answer an approved `confirm` card gives. */
export const CONFIRMED = 'yes';
