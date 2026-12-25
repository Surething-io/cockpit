import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useHistoryBackClose } from '@cockpit/shared-ui';

const root = createRoot(document.getElementById('root')!);
const closed: string[] = [];
function Overlay({ name }: { name: string }) {
  useHistoryBackClose(() => { closed.push(name); });
  return <div>{name}</div>;
}
function FramedOverlay() {
  useHistoryBackClose(() => { closed.push('framed'); });
  return <iframe srcDoc="<p>page</p>" />;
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
  const navigation = (window as unknown as { navigation: { traverseTo: (key: string) => unknown } }).navigation;
  const originalTraverse = navigation.traverseTo.bind(navigation);
  navigation.traverseTo = (key) => {
    navigation.traverseTo = originalTraverse;
    const result = originalTraverse(key);
    next();
    return result;
  };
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

  // A page shown inside an overlay adds its own entries on top; closing still leaves none behind.
  closed.length = 0;
  flushSync(() => root.render(<FramedOverlay />));
  await settle();
  const page = document.querySelector('iframe')!.contentWindow!;
  for (const hash of ['#one', '#two']) { page.location.hash = hash; await settle(); }
  show();
  await settle();
  same('entries left by a framed page', entry(), undefined);
  same('closed by its own leaving', closed, []);

  // Going back can fail or go unreported: the next overlay still gets its entry, and Back closes it.
  const failsToGoBack = async (what: string, hashes: number) => {
    closed.length = 0;
    flushSync(() => root.render(<FramedOverlay />));
    await settle();
    const framed = document.querySelector('iframe')!.contentWindow!;
    for (let i = 0; i < hashes; i++) { framed.location.hash = `#${what}${i}`; await new Promise((resolve) => setTimeout(resolve, 20)); }
    const stale = entry();
    show();
    await settle();
    show('after');
    await new Promise((resolve) => setTimeout(resolve, 700));
    same(`${what}: next overlay owns an entry`, !!entry() && entry() !== stale, true);
    await systemBack();
    same(`${what}: Back closes the next overlay`, closed, ['after']);
    show(); await settle();
  };
  const { navigation } = window as unknown as { navigation: unknown };
  Object.defineProperty(window, 'navigation', { value: undefined, configurable: true });
  await failsToGoBack('without the Navigation API', 2);
  Object.defineProperty(window, 'navigation', { value: navigation, configurable: true });
  await failsToGoBack('entry below dropped', 60);

  document.getElementById('result')!.textContent = 'PASSED';
})().catch((error) => { document.getElementById('result')!.textContent = String(error); });
