import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import '@cockpit/shared-i18n';
import { MessageBubble } from '../MessageBubble';

declare const __PROJECTS__: string[];
const root = createRoot(document.getElementById('root')!);
const results: string[] = [];
const waitFor = async (check: () => boolean) => {
  // The first text preview also starts the code highlighter, which is slow on a loaded CI runner.
  // captureBrowserDom bounds the whole run.
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Preview did not reach the expected state; page: ${document.body.innerText.slice(0, 500)}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

async function preview(path: string, cwd: string | undefined, expected: 'image' | 'text' | 'missing' | 'disabled') {
  flushSync(() => root.render(<MessageBubble key={`${cwd}:${path}`} cwd={cwd} snapshotsEnabled={false} message={{
    id: 'read-image', role: 'assistant', content: '', timestamp: new Date().toISOString(),
    toolCalls: [{ id: 'read', name: 'Read', input: { file_path: path }, result: 'Read succeeded' }],
  }} />));
  const button = [...document.querySelectorAll<HTMLButtonElement>('#root button')].find(b => b.textContent?.trim() === path.split('/').pop());
  if (!button) throw new Error(`Missing file button: ${path}`);
  if (expected === 'disabled') {
    if (!button.disabled) throw new Error('Relative preview needs its owning cwd');
  } else {
    button.click();
    if (expected === 'image') {
      await waitFor(() => !!document.querySelector<HTMLImageElement>('img')?.naturalWidth);
      const image = document.querySelector<HTMLImageElement>('img')!;
      const requested = new URL(image.src).searchParams.get('path');
      const absolute = path.startsWith('/') ? path : `${cwd}/${path}`;
      if (requested !== absolute) throw new Error(`Wrong project: ${requested}`);
      if (image.naturalWidth !== (requested!.startsWith(__PROJECTS__[1]) ? 2 : 1)) throw new Error('Read another project image');
    } else if (expected === 'text') {
      await waitFor(() => document.body.textContent!.includes('owner text fixture'));
    } else {
      await waitFor(() => !!document.querySelector('[role="alert"]'));
      if (document.querySelector<HTMLImageElement>('img')?.naturalWidth) throw new Error('Missing file unexpectedly loaded');
    }
  }
  results.push(`${expected}: ${path}`);
}

(async () => {
  await preview('./assets/image #1%.png', __PROJECTS__[0], 'image');
  await preview('./assets/image #1%.png', __PROJECTS__[1], 'image');
  await preview(`${__PROJECTS__[0]}/assets/image #1%.png`, __PROJECTS__[1], 'image');
  await preview('README', __PROJECTS__[0], 'text');
  await preview('missing.png', __PROJECTS__[0], 'missing');
  await preview('assets/image.png', undefined, 'disabled');
  document.getElementById('result')!.textContent = JSON.stringify({ passed: results });
})().catch(error => { document.getElementById('result')!.textContent = JSON.stringify({ error: String(error), passed: results }); });
