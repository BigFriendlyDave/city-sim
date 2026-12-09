// End-to-end check: build, serve with vite preview, drive Chromium. Never installs browsers.
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  ({ chromium } = require(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright')));
}

const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
  s.on('error', rej);
});

function assert(cond, msg) { if (!cond) throw new Error('ASSERT: ' + msg); }

execSync('npx vite build', { cwd: root, stdio: 'inherit' });
const port = await freePort();
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-server.pid); } catch {} };
process.on('exit', stop);

let browser;
try {
  const base = `http://127.0.0.1:${port}/`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(base)).ok) break; } catch {}
    if (i > 100) throw new Error('vite preview did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(`${base}?seed=7&size=4000`);
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  console.log('city ready');

  const colours = await page.evaluate(() => {
    const c = document.getElementById('map');
    const g = c.getContext('2d');
    const set = new Set();
    for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) {
      const d = g.getImageData(Math.floor(((i + 0.5) / 50) * c.width), Math.floor(((j + 0.5) / 50) * c.height), 1, 1).data;
      set.add(`${d[0]},${d[1]},${d[2]}`);
    }
    return set.size;
  });
  assert(colours > 4, `canvas has only ${colours} distinct colours`);
  console.log('distinct colours', colours);

  // search -> panel
  const addr = await page.evaluate(() => window.__debug.sampleAddress());
  assert(addr.length > 0, 'sampleAddress is empty');
  await page.fill('#search', addr);
  await page.press('#search', 'Enter');
  await page.waitForFunction((a) => document.getElementById('panel').textContent.includes(a), addr, { timeout: 10000 });
  assert(!(await page.locator('#panel').isHidden()), 'panel hidden after search');
  console.log('panel shows', addr);

  mkdirSync(path.join(root, 'docs/screenshots'), { recursive: true });
  await page.waitForTimeout(1500); // let tiles at street zoom render
  await page.screenshot({ path: path.join(root, 'docs/screenshots/seed7.png') });

  // click empty water at the river centre
  const pt = await page.evaluate(() => {
    const city = window.__city, cam = window.__cam;
    cam.fit();
    const river = city.water.find((w) => w.kind === 'river');
    let best = river.centreline[0];
    for (const v of river.centreline) if (Math.abs(v.x - city.size / 2) < Math.abs(best.x - city.size / 2)) best = v;
    return cam.toScreen(best.x, best.y);
  });
  await page.waitForTimeout(300);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction(() => document.getElementById('panel').hidden, null, { timeout: 5000 });
  console.log('panel cleared on water click');

  // new city
  const before = await page.textContent('#stats');
  await page.fill('#seed', '8');
  await page.click('#newcity');
  await page.waitForFunction(() => location.search.includes('seed=8'), null, { timeout: 5000 });
  await page.waitForFunction((b) => { const t = document.getElementById('stats').textContent; return t !== b && !t.startsWith('Generating'); }, before, { timeout: 120000 });
  assert((await page.textContent('#stats')) !== before, 'stats unchanged');
  console.log('seed 8 stats:', await page.textContent('#stats'));

  // an underground station is searchable by name and clickable; seed 4 at size 4000 has a low-level line
  await page.goto(`${base}?seed=4&size=4000`);
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  const station = await page.evaluate(() => window.__city.rail.nodes.find((n) => n.station?.underground)?.station.name ?? '');
  assert(station.length > 0, 'no underground station at seed 4 size 4000');
  await page.fill('#search', station);
  await page.press('#search', 'Enter');
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Underground'), null, { timeout: 10000 });
  const panelText = await page.textContent('#panel');
  assert(panelText.includes(`${station} Station`) && /Lines? L/.test(panelText) && panelText.includes('Entrance'), 'station panel incomplete: ' + panelText);
  console.log('station panel:', panelText);

  assert(errors.length === 0, 'console errors: ' + errors.join(' | '));
  console.log('e2e OK');
} finally {
  await browser?.close();
  stop();
}
