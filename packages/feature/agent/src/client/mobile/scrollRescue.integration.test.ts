// Whether the browser scrolls a drag by itself is what the rescue turns on, so a real one gets real
// touches. `touch-action: pan-x` stands in for the freeze: touches arrive, nothing scrolls vertically.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBrowser } from '../../../../../../constraints/findBrowser';
import { sleep, startTouchPage, type Fingers, type TouchPage } from '../../../../../../constraints/touchPage';

const browser = findBrowser();
const APP = `
import { attachScrollRescue } from './scrollRescue';
window.reports = [];
document.getElementById('root').innerHTML = '<div id="list"><p>secret words</p><pre id="code"><div></div></pre><div id="tall"></div></div>';
attachScrollRescue((report) => window.reports.push(report));`;
const CSS = `body { margin: 0 } #list { height: 600px; overflow-y: auto } #tall { height: 5000px }
  #code { height: 100px; margin: 0; overflow-x: auto } #code div { width: 3000px; height: 50px }
  .frozen, .frozen * { touch-action: pan-x }`;

describe.skipIf(!browser)('scroll rescue', () => {
  let page: TouchPage;
  const freeze = (on: boolean) => page.evaluate(`void document.getElementById('list').classList.toggle('frozen', ${on})`);
  const top = async () => await page.evaluate('document.getElementById("list").scrollTop') as number;
  const reports = async () => JSON.parse(await page.evaluate('JSON.stringify(window.reports)') as string) as Array<{ trail: unknown[] }>;
  const drag = (from: Fingers, to: Fingers) => page.gesture(from, to, 20);

  beforeAll(async () => { page = await startTouchPage(browser!, { script: APP, css: CSS, resolveDir: fileURLToPath(new URL('.', import.meta.url)) }); }, 60_000);
  afterAll(() => page?.close());

  it('stays out of the way while the browser scrolls', async () => {
    await page.open('!!window.reports');
    await drag([[200, 500]], [[200, 200]]);
    expect(await top()).toBeGreaterThan(200);
    await drag([[200, 200]], [[200, 300]]);
    expect(await reports()).toEqual([]);
  }, 30_000);

  it('scrolls a frozen list, both ways, and reports once without content', async () => {
    await page.open('!!window.reports');
    await freeze(true);
    await drag([[200, 500]], [[200, 150]]);
    const down = await top();
    expect(down).toBeGreaterThan(150);
    await sleep(1500);
    const settled = await top();
    expect(settled).toBeGreaterThan(down);
    await drag([[200, 200]], [[200, 400]]);
    expect(await top()).toBeLessThan(settled - 100);
    const sent = await reports();
    expect(sent).toHaveLength(1);
    expect(sent[0].trail.length).toBeGreaterThan(1);
    expect(JSON.stringify(sent)).not.toContain('secret');
  }, 30_000);

  it('hands back to the browser once it scrolls again', async () => {
    await page.open('!!window.reports');
    await freeze(true);
    await drag([[200, 500]], [[200, 150]]);
    await sleep(1500);
    await freeze(false);
    const before = await top();
    await drag([[200, 500]], [[200, 300]]);
    // Its own scrolling only: twice the travel would mean both moved the list.
    expect(await top() - before).toBeLessThan(260);
    expect(await top() - before).toBeGreaterThan(150);
    expect(await reports()).toHaveLength(1);
  }, 30_000);

  it('leaves a sideways drag, a held finger and a list with nowhere to go alone', async () => {
    await page.open('!!window.reports');
    await freeze(true);
    await drag([[350, 80]], [[50, 95]]);
    await drag([[200, 200]], [[200, 500]]);
    await page.touch('touchStart', [[200, 500]]);
    await sleep(500);
    for (let y = 490; y >= 200; y -= 15) { await page.touch('touchMove', [[200, y]]); await sleep(16); }
    await page.touch('touchEnd', []);
    expect(await top()).toBe(0);
    expect(await reports()).toEqual([]);
  }, 30_000);
});
