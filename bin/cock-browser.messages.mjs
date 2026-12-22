/**
 * Centralized messages & generic example pool for the browser CLI.
 *
 * ALL user-facing text (errors / warnings) MUST source examples from
 * EXAMPLES below. Never inline business-specific selectors or API paths.
 *
 * Single source of truth — PR review greps for case-specific leakage:
 *   grep -E '<known case keywords>' bin/cock-browser.* chrome-extension/page-core.js
 *
 * The extension generates a few messages locally (stale ref, unknown action)
 * in chrome-extension/page-core.js. Templates here are CLI-side only.
 */

// ─────────────────────────────────────────────────────────
// Generic example pool. DO NOT add case-specific values.
// ─────────────────────────────────────────────────────────

export const EXAMPLES = Object.freeze({
  selectorEmail: 'input[name="email"]',
  selectorPassword: 'input[type="password"]',
  selectorSubmit: 'button[type="submit"]',
  selectorAriaSave: 'button[aria-label="Save"]',
  selectorSearchBox: 'input[role="searchbox"]',
  selectorStatus: '[role="status"]',
  selectorContentEditable: '[contenteditable="true"]',
  selectorLoginForm: 'form#login',
  textSignIn: 'Sign in',
  textSave: 'Save',
  textSubmit: 'Submit',
  apiUsersMe: '/api/users/me',
  apiItems: '/api/items',
  apiItemsId: '/api/items/123',
});

// ─────────────────────────────────────────────────────────
// CLI-side error / warn templates
// (server-side errors come back as data.error and are printed verbatim;
//  the templates below cover errors the CLI itself originates.)
// ─────────────────────────────────────────────────────────

export const TIMEOUT_MSG = (timeoutMs, id) =>
`Timeout: no response within ${timeoutMs}ms.
  Likely cause: the page is busy (long render / streaming / network).
  Diagnose:
    cockpit browser ${id} health                    # is extension alive? (server-side, never blocks)
    cockpit browser ${id} wait --extension-ready    # wait until responsive
    cockpit browser ${id} wait --network-idle       # wait for the page to settle
  If health returns alive but evaluate still hangs, the page itself is blocked.
  Consider a service-level test if the page is driven by an async LLM/agent flow.`;

export const CONNECT_REFUSED_MSG = (baseUrl) =>
`Connection refused: Cockpit server not reachable at ${baseUrl}.
  Recover:
    1. Start the server: \`cockpit\` (prod, default port 3457) or \`cockpit-dev\` (dev, default 3456)
    2. Or set COCKPIT_PORT env var if your server runs on a non-default port.`;

// Used by F1.7 post-verify when click / key / submit succeeded per CDP
// but no observable side-effect happened in the verify window.
export const CLICK_NO_OP_WARN = (action, id, observed) =>
`⚠ ${action} succeeded per CDP but no DOM mutation / URL change / network request in ${observed.windowMs}ms.
  Likely a no-op (no real handler / portal-rendered / framework not listening).
  Observed: url-changed=${observed.urlChanged} dom-changed=${observed.domChanged} new-requests=${observed.newRequests}
  Try one of:
    cockpit browser ${id} evaluate "(() => { const el = document.querySelector('${EXAMPLES.selectorAriaSave}'); el.click(); return el.outerHTML.slice(0,200); })()"
    cockpit browser ${id} submit --form-selector '${EXAMPLES.selectorLoginForm}'
    cockpit browser ${id} fetch ${EXAMPLES.apiItems} --method POST --body '{}'`;
