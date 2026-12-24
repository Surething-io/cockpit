import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useHistoryBackClose } from '@cockpit/shared-ui';

const root = createRoot(document.getElementById('root')!);
const closed: string[] = [];
function Overlay({ name }: { name: string }) {
  useHistoryBackClose(() => { closed.push(name); });
  return <div>{name}</div>;
}
const show = (...names: string[]) => flushSync(() => root.render(names.map((name) => <Overlay key={name} name={name} />)));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
const same = (what: string, actual: unknown, expected: unknown) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
};
const entry = () => (history.state as { cockpitOverlay?: string } | null)?.cockpitOverlay;

/** Run `next` once the closing overlay has asked to go back, before the browser has done it. */
const originalBack = history.back.bind(history);
const whileGoingBack = (next: () => void) => {
  history.back = () => { history.back = originalBack; originalBack(); next(); };
};
const systemBack = async () => { originalBack(); await settle(); };

(async () => {
  // Opened while the previous one is still leaving the history: stays open, and Back closes it.
  show('first');
  whileGoingBack(() => show('second'));
  show();
  await settle();
  same('closed by the first overlay leaving', closed, []);
  same('second owns an entry', !!entry(), true);
  await systemBack();
  same('closed by Back', closed, ['second']);
  show(); await settle();
  same('entries left', entry(), undefined);

  // The same with an overlay underneath, which must stay open too.
  closed.length = 0;
  show('under', 'top');
  whileGoingBack(() => show('under', 'next'));
  show('under');
  await settle();
  same('closed under a replaced overlay', closed, []);
  await systemBack();
  same('Back closes only the top one', closed, ['next']);
  show('under'); await settle();
  await systemBack();
  same('then the one underneath', closed, ['next', 'under']);
  show(); await settle();

  // Opened and closed again before the browser has gone back: nothing is left behind.
  closed.length = 0;
  show('brief-first');
  whileGoingBack(() => { show('brief-second'); show(); });
  show();
  await settle();
  same('closed after a brief overlay', closed, []);
  same('entries left by a brief overlay', entry(), undefined);

  document.getElementById('result')!.textContent = 'PASSED';
})().catch((error) => { document.getElementById('result')!.textContent = String(error); });
