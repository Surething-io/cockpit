import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@cockpit/shared-ui';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { MobileApp } from '../mobile/MobileApp';
import { mobileSessionPath } from '../mobile/mobileRoute';
import { globalStateFeedUrlForPage, MOBILE_GLOBAL_STATE_FEED_URL } from '../globalStateFeed';
import { deliverSessionMessage, sessionSubscriberCount } from './chatHistoryTransport';

const sessions = ['first', 'second'].map((sessionId, index) => ({
  sessionId, cwd: '/project', title: sessionId, status: 'normal' as const, lastActive: Date.now() - index,
}));
sessions.push({ ...sessions[0], cwd: '/other' });
let sends = 0;
globalThis.fetch = async (url, options) => {
  if (url === '/api/chat') return Response.json({ runKey: 'run-' + ++sends });
  if (url === '/api/session-by-path') {
    const { sessionId } = JSON.parse(String(options?.body));
    return Response.json({ sessionId, engine: sessionId === 'second' ? 'codex' : 'claude',
      messages: [{ id: sessionId, role: 'user', content: sessionId }], totalTurns: 1, startTurnIndex: 0 });
  }
  return Response.json({}, { status: 404 });
};

const chip = () => document.querySelector<HTMLButtonElement>('[data-testid="mobile-prompt-suggestion"]');
const input = () => document.querySelector('textarea')!;
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
async function waitFor(label: string, check: () => unknown) {
  const until = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > until) throw new Error(label);
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
}
async function visit(sessionId: string, cwd = '/project') {
  const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
  button('Back').click();
  await popped;
  document.querySelector<HTMLAnchorElement>(`[data-session-row][href="${mobileSessionPath(cwd, sessionId)}"]`)!.click();
  await waitFor('Open ' + sessionId, () => sessionSubscriberCount('/ws/session-stream?sessionId=' + sessionId));
}
async function run() {
  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}><ThemeProvider><MobileApp initialCwd="/project" initialSessionId="second" initialSessions={sessions} /></ThemeProvider></I18nextProvider>,
  );
  await waitFor('Initial chat', () => sessionSubscriberCount('/ws/session-stream?sessionId=second'));
  button(i18n.t('mobile.newChat')).click();
  const claude = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Claude');
  await waitFor('New chat menu', claude);
  claude()!.click();
  await waitFor('Blank chat', () => !sessionSubscriberCount('/ws/session-stream?sessionId=second'));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), 'hello');
  input().dispatchEvent(new Event('input', { bubbles: true }));
  await waitFor('Ready to send', () => !button(i18n.t('mobile.send')).disabled);
  button(i18n.t('mobile.send')).click();
  await waitFor('First send', () => sessionSubscriberCount('/ws/session-stream?sessionId=run-1'));
  deliverSessionMessage({ type: 'run-snapshot', status: 'idle', events: [
    { type: 'system', subtype: 'init', session_id: 'first' },
    { type: 'result', result: 'Done' },
    { type: 'prompt_suggestion', suggestion: 'Preview changes' },
  ] });
  await waitFor('Initial prediction', () => chip()?.textContent === 'Preview changes' && history.state?.cockpitMobileChat?.sessionId === 'first');
  const composer = input();
  await visit('first');
  if (input() !== composer || !chip()) throw new Error('Reopening the new chat lost its composer or prediction');
  await visit('second');
  if (chip()) throw new Error('Prediction leaked to another session');
  deliverSessionMessage({ type: 'prompt-suggestion', data: { sessionId: 'second', suggestion: 'Run tests' } }, globalStateFeedUrlForPage());
  await waitFor('Codex prediction', () => chip()?.textContent === 'Run tests');
  await visit('first', '/other');
  if (chip()) throw new Error('Prediction leaked to another project');
  await visit('first');
  await waitFor('Claude prediction restored', () => chip()?.textContent === 'Preview changes');
  chip()!.click();
  await waitFor('Fill only', () => input().value === 'Preview changes' && !chip() && sends === 1);
  button(i18n.t('mobile.send')).click();
  await waitFor('Second send', () => sessionSubscriberCount('/ws/session-stream?sessionId=run-2'));
  deliverSessionMessage({ type: 'run-snapshot', status: 'idle', events: [] });
  await waitFor('Idle', () => sessionSubscriberCount('/ws/session-stream?sessionId=first'));
  await visit('second');
  await waitFor('Codex prediction restored', () => chip()?.textContent === 'Run tests');
  await visit('first');
  if (chip()) throw new Error('Consumed prediction reappeared');
  deliverSessionMessage({ type: 'global-state', data: { sessions: [sessions[0], { ...sessions[1], status: 'loading' }] } }, MOBILE_GLOBAL_STATE_FEED_URL);
  await visit('second');
  if (chip()) throw new Error('Prediction survived another turn');
}

void run().then(() => 'PASS', error => error.stack || String(error)).then(result => { document.getElementById('result')!.textContent = result; });
