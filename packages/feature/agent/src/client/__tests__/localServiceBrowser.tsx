import { useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { LocalServiceContext, LocalServiceHost } from '../LocalServiceHost';

const target = { host: 'localhost', port: 5173, path: '/a#b' };
const calls: string[] = [];
let opened = false;
let holdOpening: Promise<void> | null = null;
window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as never;
// Stands in for /api/opened-ports, which outlives any page that asked it.
window.fetch = (async (_url: string, init?: RequestInit) => {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  calls.push(method === 'POST' ? `POST ${body.confirmed}` : method);
  if (method === 'POST' && body.confirmed) {
    await holdOpening;
    opened = true;
  }
  if (method === 'DELETE') opened = false;
  return new Response(JSON.stringify({
    ports: opened ? [{ host: 'localhost', port: 5173, url: 'about:blank?' }] : [],
    failure: method === 'POST' && !opened ? 'closed' : null,
  }), { headers: { 'Content-Type': 'application/json' } });
}) as never;

function Row() {
  const show = useContext(LocalServiceContext);
  return <button id="link" onClick={() => show?.(target)}>link</button>;
}
const root = createRoot(document.getElementById('root')!);
const render = (rowId: string) => flushSync(() => root.render(<LocalServiceHost><Row key={rowId} /></LocalServiceHost>));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
const dialog = () => document.querySelector('[role=dialog]');
const page = () => dialog()?.querySelector('iframe') ?? null;
const tap = async (label: string) => {
  const button = [...document.querySelectorAll<HTMLElement>('button, a')]
    .find((element) => element.id === label || element.textContent === label || element.getAttribute('aria-label') === label);
  if (!button) throw new Error(`no ${label} in ${document.body.textContent}`);
  button.click();
  await settle();
};
const same = (what: string, actual: unknown, expected: unknown) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};

(async () => {
  render('streaming');
  await tap('link');
  same('asks before opening', [calls, !!dialog(), !!page()], [['POST false'], true, false]);

  // The reply finishes and its row is replaced: the overlay and its page stay.
  await tap('localService.open');
  const shown = page();
  same('page shown after a yes', [calls, !!shown], [['POST false', 'POST true'], true]);
  render('history');
  await settle();
  same('same page after the row was replaced', page() === shown && !!shown?.isConnected, true);

  // Dismissing leaves the port open, and the next tap needs no question.
  await tap('common.close');
  same('dismissed, still open', [!!dialog(), opened], [false, true]);
  await tap('link');
  same('no question for an open port', [!!page(), calls.at(-1)], [true, 'POST false']);
  await tap('localService.close');
  same('closed by its button', [!!dialog(), opened, calls.at(-1)], [false, false, 'DELETE']);

  // Dismissed while opening: nothing is taken back.
  calls.length = 0;
  let finish = () => {};
  holdOpening = new Promise((resolve) => { finish = resolve; });
  await tap('link');
  await tap('localService.open');
  await tap('common.close');
  finish();
  await settle();
  same('dismissed while opening', [!!dialog(), opened, calls], [false, true, ['POST false', 'POST true']]);

  document.getElementById('result')!.textContent = 'PASSED';
})().catch((error) => { document.getElementById('result')!.textContent = String(error); });
