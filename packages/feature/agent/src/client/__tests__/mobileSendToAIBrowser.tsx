import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@cockpit/shared-ui';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { MobileChat } from '../mobile/MobileChat';
import { deliverSessionMessage, sessionSubscriberCount } from './chatHistoryTransport';

// The assistant popup's chat: a MobileChat with nothing around it that knows about chats.
const REPLY = 'The build is green on every system.';
const prompts: { prompt: string; inject?: boolean }[] = [];
globalThis.fetch = async (url, options) => {
  if (String(url) === '/api/chat') {
    const body = JSON.parse(String(options?.body));
    prompts.push(body);
    return Response.json({ runKey: `run-${prompts.length}`, startedAt: Date.now() });
  }
  if (String(url) === '/api/session-by-path') {
    return Response.json({ sessionId: 'assistant', engine: 'claude', totalTurns: 1, startTurnIndex: 0, messages: [
      { id: 'u1', role: 'user', content: 'How is the build?' },
      { id: 'a1', role: 'assistant', content: REPLY },
    ] });
  }
  if (String(url).startsWith('/api/comments')) return Response.json({ comments: [] });
  return Response.json({}, { status: 404 });
};

async function waitFor<T>(label: string, check: () => T): Promise<NonNullable<T>> {
  const until = Date.now() + 4000;
  for (;;) {
    const found = check();
    if (found) return found as NonNullable<T>;
    if (Date.now() > until) throw new Error(`${label}; sent: ${JSON.stringify(prompts)}`);
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

const buttonNamed = (name: string) =>
  [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === name);

async function selectReply() {
  const paragraph = await waitFor('Reply shown', () =>
    [...document.querySelectorAll('p')].find((p) => p.textContent === REPLY));
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const { left, top } = paragraph.getBoundingClientRect();
  paragraph.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: left + 5, clientY: top + 5 }));
}

async function ask(question: string) {
  await selectReply();
  (await waitFor('Ask AI action', () => buttonNamed(i18n.t('floatingToolbar.sendToAI')))).click();
  const box = await waitFor('Question card', () =>
    document.querySelector<HTMLTextAreaElement>(`textarea[placeholder="${i18n.t('comments.inputQuestion')}"]`));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, question);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

const expectSent = (index: number, question: string, inject: boolean) => waitFor(`Message ${index + 1}`, () => {
  const sent = prompts[index];
  return sent && sent.prompt.includes(REPLY) && sent.prompt.includes(question) && !!sent.inject === inject;
});

async function run() {
  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}><ThemeProvider>
      <div style={{ height: 600, width: 420 }}>
        <MobileChat cwd="/project" initialSessionId="assistant" globalSessions={[]} popupHeader={(title) => <div>{title}</div>} />
      </div>
    </ThemeProvider></I18nextProvider>,
  );
  await waitFor('Chat open', () => sessionSubscriberCount('/ws/session-stream?sessionId=assistant'));

  await ask('Which systems?');
  await expectSent(0, 'Which systems?', false);

  // The turn that started is live now: the next question joins it, as a typed message would.
  await waitFor('Turn live', () => sessionSubscriberCount('/ws/session-stream?sessionId=run-1'));
  await ask('And the lint?');
  await expectSent(1, 'And the lint?', true);

  deliverSessionMessage({ type: 'run-snapshot', status: 'idle', events: [] }, '/ws/session-stream?sessionId=run-1');
  await waitFor('Idle again', () => sessionSubscriberCount('/ws/session-stream?sessionId=assistant'));
  await selectReply();
  (await waitFor('Explain action', () => buttonNamed(i18n.t('explain.action')))).click();
  await expectSent(2, i18n.t('explain.selectionMessage'), false);
}

void run().then(() => 'PASS', (error) => error.stack || String(error)).then((result) => {
  document.getElementById('result')!.textContent = result;
});
