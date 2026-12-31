// Launcher page: what a machine's view shows while its Cockpit cannot be —
// this computer's server starting, another one not answering. Renders the main
// process's state and forwards button clicks. All logic lives in main.mjs; this file only draws.
const api = window.cockpitLauncher;
const $ = (id) => document.getElementById(id);
let s = {};

const fill = (text, vars = {}) => String(text || '').replace(/\{(\w+)\}/g, (w, k) => (k in vars ? String(vars[k]) : w));

// Per phase: [title key, body, spinner?, buttons as [label key, action, primary?]]
function view(state) {
  const machine = state.machine || {};
  switch (state.phase) {
    case 'offline':
      return {
        title: fill(s.offlineTitle, machine),
        body: s.offlineBody,
        note: machine.address,
        buttons: [
          ['tryAgain', 'retry', true],
          ['newLinkAction', 'new-link'],
        ],
      };
    case 'signin':
      return {
        title: fill(s.signInTitle, machine),
        body: s.signInBody,
        note: machine.address,
        buttons: [
          ['newLinkAction', 'new-link', true],
          ['tryAgain', 'retry'],
        ],
      };
    case 'connected':
      // Only for the moment before the page itself loads.
      return { title: machine.address ? fill(s.connectingTo, machine) : s.starting, spinner: true };
    case 'need-node':
      return {
        title: s.needNodeTitle,
        body: fill(s.needNodeBody, { minNode: state.minNode }),
        note: state.nodeVersion ? fill(s.needNodeFound, { version: state.nodeVersion }) : null,
        buttons: [
          ['getNode', 'open-node-site', true],
          ['retry', 'retry'],
        ],
      };
    case 'need-install':
      return {
        title: s.needInstallTitle,
        body: s.needInstallBody,
        buttons: [
          ['install', 'install', true],
          ['retry', 'retry'],
        ],
      };
    case 'install-failed':
      return {
        title: s.failedTitle,
        body: state.message,
        buttons: [
          ['install', 'install', true],
          ['retry', 'retry'],
        ],
      };
    case 'failed':
      return {
        title: s.failedTitle,
        body: state.message,
        buttons: [
          ['retry', 'retry', true],
          ['openLogs', 'open-logs'],
        ],
      };
    case 'stopped':
      return {
        title: s.stopped,
        buttons: [
          ['start', 'start', true],
          ['openLogs', 'open-logs'],
        ],
      };
    case 'installing':
      return { title: s.installing, spinner: true };
    case 'restarting':
      return { title: s.restarting, spinner: true };
    case 'stopping':
      return { title: s.stopping, spinner: true };
    case 'checking':
      return { title: s.checking, spinner: true };
    default:
      // starting
      return { title: s.starting, spinner: true };
  }
}

function render(state) {
  if (state.strings) s = state.strings; // the language may have changed
  const v = view(state);
  $('title').textContent = v.title || '';
  $('body').textContent = v.body || '';
  $('body').hidden = !v.body;
  $('note').textContent = v.note || '';
  $('note').hidden = !v.note;
  $('spinner').hidden = !v.spinner;

  const actions = $('actions');
  actions.replaceChildren(
    ...(v.buttons || []).map(([label, action, primary]) => {
      const b = document.createElement('button');
      b.textContent = s[label] || label;
      b.className = primary ? 'button primary' : 'button';
      b.addEventListener('click', () => {
        for (const other of actions.querySelectorAll('button')) other.disabled = true;
        // Back on once it is over, unless a new state has replaced the buttons.
        api.action(action).finally(() => {
          for (const other of actions.querySelectorAll('button')) other.disabled = false;
        });
      });
      return b;
    }),
  );

  const log = $('log');
  const lines = state.log || [];
  log.hidden = lines.length === 0;
  log.textContent = lines.join('\n');
  log.scrollTop = log.scrollHeight;
}

(async () => {
  s = (await api.getStrings()) || {};
  document.title = s.appName || 'OpenCockpit';
  api.onState(render);
  render((await api.getState()) || { phase: 'checking' });
})();
