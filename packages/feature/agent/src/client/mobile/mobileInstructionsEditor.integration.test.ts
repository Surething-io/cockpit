// Back, the sheet under the editor and the question about unsaved text share one history, which
// is the browser's, so the sheet and its editor run in a real one.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../../../constraints/findBrowser';
import { sleep, startTouchPage, type TouchPage } from '../../../../../../constraints/touchPage';

const browser = findBrowser();
const APP = `
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { MobileQuickInstructionsSheet } from './MobileQuickInstructionsSheet';
window.saved = []; window.failProject = true;
window.fetch = async (url, options) => {
  if (options?.method === 'POST') {
    const body = JSON.parse(String(options.body));
    window.saved.push(body);
    return Response.json({ success: true, instructions: body.instructions });
  }
  if (!String(url).includes('global')) return window.failProject ? Response.json({ error: 'no' }, { status: 500 }) : Response.json({ instructions: [] });
  return Response.json({ instructions: [{ id: 'a', text: 'First' }, { id: 'g', name: 'Group', items: [{ id: 'b', text: 'Inner' }] }] });
};
function App() {
  const [open, setOpen] = useState(true);
  return open ? <MobileQuickInstructionsSheet cwd="/work" onInsert={() => {}} onClose={() => setOpen(false)} /> : <p id="closed" />;
}
createRoot(document.getElementById('root')).render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
window.named = (key) => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === i18n.t(key) || b.textContent === i18n.t(key));
window.text = () => document.querySelector('[role=dialog] textarea');
window.type = (value) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(window.text(), value); window.text().dispatchEvent(new Event('input', { bubbles: true })); };`;

describe.skipIf(!browser)('editing quick instructions on /m', () => {
  let page: TouchPage;
  const until = async (expression: string) => {
    for (let i = 0; i < 150; i++) { if (await page.evaluate(expression)) return; await sleep(20); }
    throw new Error(`never true: ${expression}`);
  };
  const click = async (key: string) => {
    await until(`!!window.named("${key}")`);
    await page.evaluate(`window.named("${key}").click()`);
  };

  beforeAll(async () => {
    page = await startTouchPage(browser!, { script: APP, css: '.fixed { position: fixed } .inset-0 { inset: 0 }', resolveDir: fileURLToPath(new URL('.', import.meta.url)), build: {
      platform: 'browser', external: ['fs', 'fs/promises', 'path', 'os', 'crypto', 'module'], loader: { '.css': 'empty' }, logLevel: 'error',
      define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}', 'process.platform': '"browser"' },
      // The utils barrel also re-exports server-only filesystem modules.
      plugins: [{ name: 'browser-utils', setup(build) {
        build.onLoad({ filter: /shared[/\\]utils[/\\]src[/\\](piPaths|paths)\.ts$/ }, () => ({ contents: '' }));
      } }],
      alias: { '@cockpit/shared-ui': resolve('packages/shared/ui/src/index.ts') },
    } });
  }, 60_000);
  afterAll(async () => { await page?.close(); });

  it('saves the whole list as edited and shows it in the sheet', async () => {
    await page.open('!!window.named?.("chat.editGlobalInstructions")');
    await click('chat.editGlobalInstructions');
    await until('!!window.text()');
    // A page dimmed once more, or resized by the keyboard, as the editor opens reads as a flash.
    await sleep(100);
    expect(await page.evaluate('document.querySelectorAll(".bg-scrim").length')).toBe(0);
    expect(await page.evaluate('document.activeElement === window.text()')).toBe(false);
    expect(await page.evaluate('window.text().value')).toBe('First\nGroup\n- Inner');
    await page.evaluate('window.type("- no group")');
    await until('window.named("common.save").disabled');
    await page.evaluate('window.type("Changed\\nGroup\\n- Inner")');
    await until('!window.named("common.save").disabled');
    await click('common.save');
    await until('!window.text() && document.body.textContent.includes("Changed")');
    expect(await page.evaluate('JSON.stringify(window.saved.map((b) => [b.scope, b.instructions.map((n) => n.text ?? n.name)]))')).toBe('[["global",["Changed","Group"]]]');
    expect(await page.evaluate('!!document.getElementById("closed")')).toBe(false);
  }, 30_000);

  it('Back asks before dropping edits, and leaves the sheet open', async () => {
    await page.open('!!window.named?.("chat.editGlobalInstructions")');
    await click('chat.editGlobalInstructions');
    await until('!!window.text()');
    await sleep(200);
    await page.evaluate('window.type("Changed")');
    await sleep(50);
    await page.evaluate('history.back()');
    await click('fileEditor.continueEditing');
    await sleep(300);
    expect(await page.evaluate('window.text().value')).toBe('Changed');
    await page.evaluate('history.back()');
    await click('fileEditor.discardChanges');
    await until('!window.text()');
    await sleep(300);
    expect(await page.evaluate('!!document.getElementById("closed")')).toBe(false);
    await page.evaluate('history.back()');
    await until('!!document.getElementById("closed")');
  }, 30_000);

  it('offers no editing of a list that failed to load, until a retry brings it; an empty one can be filled', async () => {
    await page.open('!!window.named?.("common.retry")');
    expect(await page.evaluate('!!window.named("chat.editProjectInstructions")')).toBe(false);
    await page.evaluate('window.failProject = false');
    await click('common.retry');
    await click('chat.editProjectInstructions');
    await until('!!window.text()');
    await page.evaluate('window.type("New")');
    await sleep(50);
    await click('common.save');
    await until('!window.text()');
    expect(await page.evaluate('JSON.stringify(window.saved.map((b) => [b.cwd, b.instructions[0].text]))')).toBe('[["/work","New"]]');
  }, 30_000);
});
