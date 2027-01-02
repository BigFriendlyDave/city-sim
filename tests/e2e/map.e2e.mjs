// End-to-end check: build, serve dist below a sub-path (as the artifact viewer does: an absolute /assets/ path
// then 404s), drive Chromium. Never installs browsers.
import { execSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** Every piece of text showing inside `within` stands out from what is behind it (the page runs in a dark-themed host). */
async function readable(page, within) {
  const pale = await page.evaluate((within) => {
    const rgb = (c) => c.match(/[\d.]+/g).map(Number);
    const light = (c) => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out = [];
    let seen = 0;
    for (const e of document.querySelectorAll(`${within}, ${within} *`)) {
      const own = e.matches('input, select') || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own || !e.getClientRects().length || e.disabled || e.closest('svg')) continue;
      seen++;
      let back = [255, 255, 255];
      for (let q = e; q; q = q.parentElement) { const c = rgb(getComputedStyle(q).backgroundColor); if (c.length === 3 || c[3] > 0.5) { back = c; break; } }
      const [a, b] = [light(rgb(getComputedStyle(e).color)), light(back)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 3) out.push(`${ratio.toFixed(1)} ${e.tagName}.${e.className} "${e.textContent.slice(0, 30)}"`);
    }
    return seen ? out : ['no text at all'];
  }, within);
  assert(pale.length === 0, `text too pale to read in ${within}: ` + pale.slice(0, 6).join(' | '));
}
/** Wait two animation frames: the map redraws (and logs its stop names) on the frame after the camera moves. */
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

execSync('npx vite build', { cwd: root, stdio: 'inherit' });
const port = await freePort();
// dist is served at SUB only; anything else (the site root included) is a 404
const SUB = '/_f/artifact/';
const dist = path.join(root, 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createHttpServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!p.startsWith(SUB)) { res.writeHead(404).end(); return; }
  const file = path.join(dist, p.slice(SUB.length) || 'index.html');
  if (!file.startsWith(dist + path.sep)) { res.writeHead(404).end(); return; }
  try {
    if (!statSync(file).isFile()) throw new Error('not a file');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const stop = () => { try { server.close(); } catch {} };
process.on('exit', stop);

/** Playing a case (seed 4 at 4000): the case panel, travel, who, talk, search, reload, a wrong accusation and a win. */
async function caseCheck(page, base, scratch, errors) {
  await page.goto(`${base}?seed=4&size=4000&e2e`, { waitUntil: 'domcontentloaded' });
  await page.click('#casebtn');
  assert((await page.evaluate(() => window.__cityReady)) === false && (await page.evaluate(() => document.getElementById('notice')?.textContent)) === 'The city is still being made',
    'the Case button says why it does nothing while the city is made');
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  const state = () => page.evaluate(() => window.__debug.case.state());
  const idle = () => page.waitForFunction(() => !document.querySelector('#casepanel[data-busy]'), null, { timeout: 120000 });
  const text = (sel) => page.locator(sel).first().textContent();
  const press = async (sel) => { await page.locator(sel).first().click(); await idle(); };
  const openPlot = async (id) => { await page.evaluate((p) => window.__debug.openPlot(p), id); await page.waitForSelector('#caseplot h3', { timeout: 10000 }); };
  const MOODS = ['Nobody seems to have noticed you.', 'Word is getting round.', 'Doors are closing.', 'The whole street knows who you are.'];
  const moodShown = async (why) => assert((await page.locator('#casemood').count()) === 1 && MOODS.includes(await text('#casemood')), 'a mood line ' + why);

  // with no case open, the building panel's staff list is free
  const firmPlot = await page.evaluate(() => window.__city.businesses[0].plotId);
  await page.evaluate((p) => window.__debug.openPlot(p), firmPlot);
  await page.locator('#panel .bizlist a.staff').first().click({ timeout: 60000 });
  assert(await page.locator('#panel .bizlist ul.stafflist').first().isVisible(), 'the staff list is shown with no case');

  await page.click('#casebtn');
  await page.waitForSelector('#casepanel:not([hidden]) #casetime', { timeout: 120000 });
  await readable(page, '#casepanel');
  await idle();
  assert((await text('#casetime')) === 'Day 1, Monday 09:00 — 10 days left', 'the case starts on day 1 at 09:00: ' + (await text('#casetime')));
  assert((await text('#casewait')) === 'Wait until tomorrow 07:00' && (await text('#caseevening')) === 'Wait until evening', 'by day: tomorrow, or this evening');
  const first = await state();
  const start = first.file.start;
  assert(start.name.length > 0 && (await text('#casefile')).includes(start.name), 'the case file names a person');
  console.log('case file:', start.name, start.label);
  await moodShown('shows on start');

  // travel: from the start to a building where nobody we know lives
  const away = await page.evaluate((s) => window.__city.plots.find((p) => p.type === 'tenement' && p.id !== s && p.dwellings >= 2).id, start.plotId);
  const travelTo = async (plotId) => {
    if ((await state()).plotId === plotId) return;
    await ensureDay();
    await openPlot(plotId);
    await press('#caseplot button.gobtn');
    await page.waitForSelector('#caseplot button.travelbtn', { timeout: 60000 });
    await press('#caseplot button.travelbtn');
    assert((await state()).plotId === plotId, 'travel moves the detective');
  };
  const isNight = (t) => t % 1440 >= 23 * 60 || t % 1440 < 7 * 60;
  const ensureDay = async () => { if (isNight((await state()).t)) await press('#casewait'); };
  await travelTo(away);
  const there = await state();
  assert(there.t > first.t, 'travelling advances the clock');
  await openPlot(away);
  await page.waitForSelector('#caseplot button.search', { timeout: 60000 });
  assert(await page.locator('#caseplot button.search').first().isDisabled(), 'no search without cause');
  assert((await text('#caseplot')).includes('no cause'), 'the reason is shown');

  // back home: who is in, then talk, after a night's wait so that they are in
  await travelTo(start.plotId);
  await openPlot(start.plotId);
  await press('#caseplot button.whobtn');
  await page.waitForSelector('#caseplot .wholist', { timeout: 60000 });
  assert((await page.locator('#caseplot button.talk').count()) > 0 || (await text('#caseplot .wholist')).includes('usually'), 'someone is in, or when they usually are');
  await press('#casewait');
  assert((await text('#casetime')) === 'Day 2, Tuesday 07:00 — 9 days left', 'wait until morning: ' + (await text('#casetime')));
  await moodShown('is still there after 07:00');
  await page.waitForSelector(`#caseplot button.talk[data-person="${start.id}"]`, { timeout: 60000 });
  // the reply comes above the list, and the panel stays where it was
  await page.evaluate(() => { document.getElementById('panel').scrollTop = 40; });
  await press(`#caseplot button.talk[data-person="${start.id}"]`);
  assert((await page.evaluate(() => document.getElementById('panel').scrollTop)) === 40, 'talking does not move the panel');
  assert(await page.evaluate(() => !!(document.querySelector('#caseplot .said').compareDocumentPosition(document.querySelector('#caseplot .wholist')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'the reply is above the list');
  const talked = await state();
  assert(talked.log.length === 1 && talked.t === 1440 + 7 * 60 + 20, 'talking takes 20 minutes and is noted');
  assert((await text('#notebook details')).includes(`${start.name}: ${talked.log[0].text}`), 'the notebook has what was said');
  // only the home of someone we know can be searched
  const homes = await page.$$eval('#caseplot button.search', (bs) => bs.map((b) => ({ label: b.dataset.label, off: b.disabled })));
  assert(homes.length > 1 && homes.some((h) => h.label === start.label && !h.off), 'their home can be searched');
  assert(homes.every((h) => h.off === (h.label !== start.label)), 'and no other flat: ' + JSON.stringify(homes));
  assert(await page.locator('#panel .units').first().isHidden(), 'the flats are not listed twice');
  await frames(page);
  await page.screenshot({ path: path.join(scratch, 'case.png') });

  // a reload restores the clock, place and notebook
  const saved = await state();
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForSelector('#casepanel:not([hidden]) #casetime', { timeout: 120000 });
  await readable(page, '#casepanel');
  await idle();
  assert(JSON.stringify(await state()) === JSON.stringify(saved), 'reload restores the case');
  assert((await text('#casetime')) === 'Day 2, Tuesday 07:20 — 9 days left', 'and the time: ' + (await text('#casetime')));
  assert((await text('#notebook details')).includes(saved.log[0].text), 'and the notebook');
  await moodShown('is asked for again on resume');

  // premises: no cause where nobody you know of works; cause at the first contact's workplace
  await page.locator('#casefile a.caseperson').click();
  await page.waitForSelector(`#panel h2[data-person="${start.id}"]`, { timeout: 60000 });
  const workPlot = (await page.locator('#panel a.workplace').count()) ? await page.locator('#panel dd a.workplace').first().getAttribute('data-plot') : null;
  const otherFirm = await page.evaluate((w) => window.__city.businesses.find((b) => b.plotId !== w).plotId, workPlot);
  await travelTo(otherFirm);
  await ensureDay();
  await openPlot(otherFirm);
  await page.waitForFunction(() => !document.querySelector('#casepanel[data-jobs]'), null, { timeout: 60000 });
  assert((await page.locator('#caseplot button.premisesbtn').count()) > 0 && (await page.locator('#caseplot button.premisesbtn:not([disabled])').count()) === 0,
    'no premises search without cause');
  assert(workPlot, 'the first contact of seed 4 has a job');
  {
    await travelTo(workPlot);
    await ensureDay();
    await openPlot(workPlot);
    await page.waitForSelector('#caseplot button.premisesbtn:not([disabled])', { timeout: 60000 });
    await frames(page);
    await readable(page, '#panel');
    await page.screenshot({ path: path.join(scratch, 'case2.png') });
    const was = (await state()).t;
    await press('#caseplot button.premisesbtn:not([disabled])');
    await page.waitForSelector('#floorplan:not([hidden]) .fpplan svg', { timeout: 60000 });
    await readable(page, '#floorplan');
    assert((await state()).t === was + 60, 'a premises search takes an hour');
    const sheet = await text('#floorplan');
    assert(sheet.includes('Back room') && !sheet.includes('Residents') && !sheet.includes('sleeps'), 'the premises are one back room: ' + sheet);
    await page.screenshot({ path: path.join(scratch, 'premises.png') });
    await page.click('#floorplan .fpclose');
  }

  const holdShown = async () => {
    const n = await page.locator('#floorplan button.cluebtn').count();
    for (let i = 0; i < n; i++) await page.locator('#floorplan button.cluebtn').nth(i).click();
    await page.click('#floorplan .fpclose');
    return n;
  };
  let takenShown = 0;
  const searchHome = async (who) => {
    await travelTo(who.plotId);
    await ensureDay();
    await openPlot(who.plotId);
    await press(`#caseplot button.search[data-dwelling="${who.dwelling}"]`);
    await page.waitForSelector('#floorplan:not([hidden]) .fpplan svg', { timeout: 60000 });
    await readable(page, '#floorplan');
    const marked = await page.locator('#floorplan .cluetag').count();
    takenShown = await page.locator('#floorplan .takenline').count();
    const n = await holdShown();
    assert(n === 0 || marked > 0, 'clue things are marked');
    return n;
  };
  /** The plot of someone's workplace, from their card in the notebook. */
  const workOf = async (id) => {
    await page.locator(`#notebook ul.people a.caseperson`, { hasText: (await state()).people[id].name }).first().click();
    await page.waitForSelector(`#panel h2[data-person="${id}"]`, { timeout: 60000 });
    const a = page.locator('#panel dd a.workplace');
    return (await a.count()) ? a.first().getAttribute('data-plot') : null;
  };
  const searchWork = async (plotId) => {
    await travelTo(plotId);
    await ensureDay();
    await openPlot(plotId);
    await page.waitForSelector('#caseplot button.premisesbtn:not([disabled])', { timeout: 60000 });
    const buttons = await page.locator('#caseplot button.premisesbtn:not([disabled])').count();
    for (let i = 0; i < buttons; i++) {
      await press(`#caseplot button.premisesbtn:not([disabled]) >> nth=${i}`);
      await page.waitForSelector('#floorplan:not([hidden]) .fpplan svg', { timeout: 60000 });
      await readable(page, '#floorplan');
      await holdShown();
    }
  };
  const whoAt = async (plotId) => {
    await travelTo(plotId);
    await press('#casewait'); // 07:00: everyone is at home
    await openPlot(plotId);
    await press('#caseplot button.whobtn');
    await page.waitForSelector('#caseplot .wholist', { timeout: 60000 });
  };
  // at night travel is refused: search until then, and press "Go here" even though it is greyed out
  await travelTo(start.plotId);
  await ensureDay();
  await openPlot(start.plotId);
  while (!isNight((await state()).t)) {
    await press(`#caseplot button.search:not([disabled])`);
    await page.click('#floorplan .fpclose');
  }
  await openPlot(away);
  const night = (await state()).t;
  assert(await page.locator('#caseplot button.gobtn').isDisabled() && (await text('#caseplot')).includes('Wait until morning'), 'night is shown');
  assert((await text('#casewait')) === 'Wait until morning' && (await page.locator('#caseevening').count()) === 0, 'late at night only morning is left to wait for');
  await page.evaluate(() => { const b = document.querySelector('#caseplot button.gobtn'); b.disabled = false; b.click(); });
  await idle();
  assert((await page.locator('#caseplot ol.legs, #caseplot button.travelbtn').count()) === 0, 'no journey is offered at night');
  assert((await state()).t === night && (await state()).plotId === start.plotId, 'and the clock is unchanged');

  /** Find the car a clue describes, as a player would, and check its plate; at first from too far away. */
  let carsChecked = 0, carsOut = 0;
  const findCar = async (clue) => {
    // the place it is in outside working hours, if the clue gives two
    const car = clue.other ? { ...clue, ...clue.other, when: 'evenings' } : clue;
    const look = async (plotId) => {
      // the notebook's own link to the place
      await page.locator('#notebook ul.clues li', { hasText: car.words }).first().locator('a.streetlink').nth(clue.other ? 1 : 0).click();
      await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
      await parkedNow();
      const seen = await page.evaluate(({ words, ends }) => window.__debug.streetView.cars().filter((c) => c.words === words && c.plate.endsWith(ends)), car);
      assert(seen.length <= 1, `no two of ${car.words} ending ${car.ends} in view of ${plotId}: ${seen.length}`);
      if (seen.length) return seen[0];
      // out at the moment: come back at the time the clue gives
      await closeStreet();
      assert(tries++ < 12, `the ${car.words} ending ${car.ends} turns up near ${plotId} (${car.when})`);
      carsOut++;
      await pass();
      return look(plotId);
    };
    let tries = 0;
    /** Every space in view has been answered for. */
    const parkedNow = () => page.waitForFunction(() => window.__debug.streetView.parked() === 'known', null, { timeout: 60000 });
    const closeStreet = async () => { await page.click('#streetview .svmap'); await page.waitForFunction(() => !document.getElementById('streetview')); };
    const pass = async () => {
      return press((await state()).t % 1440 < 1080 ? '#caseevening' : '#casewait');
    };
    /** Stand in the road beside the car, turn to it and click it. */
    const click = async (it) => {
      await closeStreet();
      await page.evaluate((c) => { window.__cam.cx = c.at.x; window.__cam.cy = c.at.y; window.__cam.mpp = 0.3; }, it);
      await frames(page);
      await page.click('#streetbtn');
      const at = await page.evaluate((c) => window.__cam.toScreen(c.at.x, c.at.y), it);
      await page.mouse.click(at.x, at.y);
      await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
      await parkedNow();
      const p = await page.evaluate((id) => {
        const v = window.__debug.streetView, c = v.cars().find((x) => x.id === id);
        v.setLook(Math.atan2(c.at.y - v.vp.pos.y, c.at.x - v.vp.pos.x), -0.35);
        return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(window.__debug.streetView.cars().find((x) => x.id === id)))));
      }, it.id);
      await page.mouse.click(p.x, p.y);
      await page.waitForSelector('#streetview .svcar:not([hidden]) .plate', { timeout: 10000 });
      const card = (await text('#streetview .svcar')).toLowerCase();
      assert(card.includes(car.words) && card.includes(it.plate.toLowerCase()), `the card is about the car clicked: ${card}`);
    };
    const settled = () => page.waitForFunction(() => document.querySelector('#streetview .svcar p'), null, { timeout: 60000 });
    let it = await look(car.plotId);
    await closeStreet();
    if (!carsChecked) {
      const far = await page.evaluate(({ at }) => window.__city.plots.find((p) => p.type === 'terrace' && Math.hypot(p.footprint[0].x - at.x, p.footprint[0].y - at.y) > 600).id, it);
      await travelTo(far);
      await ensureDay();
      it = await look(car.plotId);
      const from = JSON.stringify(await state());
      await click(it);
      await page.click('#streetview .svcheck');
      await settled();
      assert((await text('#streetview .svcar')).includes('too far away to check'), 'a plate is not checked from afar: ' + (await text('#streetview .svcar')));
      assert(JSON.stringify(await state()) === from, 'and nothing passes');
      await page.click('#streetview .svgo');
      await page.waitForFunction(() => !document.getElementById('streetview') && document.querySelector('#caseplot button.gobtn'));
    }
    await travelTo(car.plotId);
    await ensureDay();
    it = await look(car.plotId);
    await click(it);
    if (!carsChecked) {
      await page.screenshot({ path: path.join(scratch, 'car1.png') });
      // beside the open notebook, at every width, the way out and the plate check can be pressed
      const full = page.viewportSize();
      for (const [width, height] of [[1280, 800], [1001, 700], [1000, 700], [761, 700], [760, 700], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await frames(page);
        const covered = await page.evaluate(() => ['.svmap', '.svcheck', '.svcarclose'].filter((sel) => {
          const e = document.querySelector('#streetview ' + sel), r = e.getBoundingClientRect();
          return [[r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]].some(([x, y]) => !e.contains(document.elementFromPoint(x, y)));
        }));
        assert(covered.length === 0, `at ${width} wide nothing covers the street view's buttons: ${covered}`);
        if (width === 390 || width === 761) await page.screenshot({ path: path.join(scratch, `car-${width}.png`) });
      }
      await page.setViewportSize(full);
      await frames(page);
    }
    const was = (await state()).t;
    await page.click('#streetview .svcheck');
    await settled();
    assert((await state()).t === was + 20, 'checking a plate takes 20 minutes');
    assert((await text('#streetview .svcar')).includes('This is the car in your clue.'), 'the right car says so: ' + (await text('#streetview .svcar')));
    assert((await text('#notebook ul.people')).includes(`; car: ${car.words}, ${it.plate}`), 'the notebook keeps the car with its owner');
    if (!carsChecked) {
      await page.screenshot({ path: path.join(scratch, 'car2.png') });
      // the same plate again, on the same visit, takes no time
      await page.click('#streetview .svcarclose');
      await click(it);
      await page.click('#streetview .svcheck');
      await settled();
      assert((await state()).t === was + 20, 'nor again on the same visit');
    }
    await closeStreet();
    carsChecked++;
  };

  // the scripted win: follow the chain the worker gives the e2e
  const ring = await page.evaluate(() => window.__debug.case.ring());
  assert(ring.chain.length === 4 && ring.chain[0].id === start.id, 'a chain of four');
  for (let k = 0; k + 1 < ring.chain.length; k++) {
    const lower = ring.chain[k], upper = ring.chain[k + 1];
    await searchHome(lower);
    if (!Object.values((await state()).clues).some((c) => c.owner.id === lower.id)) {
      console.log('nothing left at home, searching at work:', lower.name);
      assert(takenShown > 0, 'the home says something was taken away');
      await searchWork(await workOf(lower.id));
    }
    const s = await state();
    assert(Object.values(s.clues).some((c) => c.owner.id === lower.id), 'the clicked clues are held');
    for (const clue of Object.values(s.clues).filter((c) => c.owner.id === lower.id && !c.about && !c.target)) {
      if ((await state()).people[upper.id]) break;
      if (clue.firm) {
        const firms = await page.evaluate((f) => window.__city.businesses.filter((b) => b.name === f).map((b) => ({ id: b.id, plotId: b.plotId })), clue.firm);
        for (const b of firms) {
          await travelTo(b.plotId);
          await ensureDay();
          await openPlot(b.plotId);
          await press(`#caseplot button.staffbtn[data-business="${b.id}"]`);
          if ((await state()).people[upper.id]) break;
        }
      } else if (clue.car) await findCar(clue.car);
      else await whoAt(clue.address.plotId);
    }
    assert((await state()).people[upper.id], `the next one up is identified (${upper.name})`);
    if (k === 0) {
      // known of, but not yet tied: accusing them is refused at no cost
      await ensureDay();
      const before = await state();
      await page.selectOption('#accusesel', upper.id);
      await press('#accusebtn');
      assert((await text('#casemsg')) === `You have no proven chain to ${upper.name} yet.`, 'no chain, no accusation: ' + (await text('#casemsg')));
      assert(JSON.stringify(await state()) === JSON.stringify(before), 'and nothing passes');
    }
    // at home at 07:00, unless they are staying out; then at work, or another day
    const talkBtn = `#caseplot button.talk[data-person="${lower.id}"]`;
    for (let day = 0; day < 4; day++) {
      await whoAt(lower.plotId);
      if (await page.locator(talkBtn).count()) break;
      const w = await workOf(lower.id);
      if (w) {
        await travelTo(w);
        await ensureDay();
        await openPlot(w);
        await press('#caseplot button.whobtn');
        if (await page.locator(talkBtn).count()) break;
      }
    }
    await press(talkBtn);
    assert((await text('#notebook ul.ties')).includes(upper.name), `the tie to ${upper.name} is proven`);
  }
  assert(carsChecked > 0, 'the case had a car to find');
  console.log(`cars checked ${carsChecked}, out when first looked for ${carsOut}`);
  const boss = ring.chain[ring.chain.length - 1];
  await ensureDay();
  await page.selectOption('#accusesel', boss.id);
  await press('#accusebtn');
  assert((await state()).over === 'won', 'the case is won: ' + (await text('#casemsg')));
  assert((await page.locator('#notebook svg circle').count()) >= 4, 'the notebook draws the ties');
  const graph = await page.$eval('#notebook svg', (svg) => {
    const rows = [...svg.querySelectorAll('circle')].map((c) => +c.getAttribute('cy'));
    const labels = [...svg.querySelectorAll('text')].map((t) => t.getBBox());
    const lines = [...svg.querySelectorAll('path.tie')];
    let crossed = 0;
    for (const l of lines) {
      for (let d = 0, len = l.getTotalLength(); d <= len; d += 1) {
        const p = l.getPointAtLength(d);
        if (labels.some((b) => p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height)) crossed++;
      }
    }
    const all = [...svg.children].map((e) => e.tagName);
    return { rows, crossed, ties: lines.length, edgesFirst: all.lastIndexOf('path') < all.indexOf('circle') };
  });
  assert(graph.ties >= 3 && graph.crossed === 0 && graph.edgesFirst, 'edges are drawn first and cross no name: ' + JSON.stringify(graph));
  assert(graph.rows.every((y, i) => i === 0 || y > graph.rows[i - 1]), 'one row each: ' + graph.rows);
  const order = await page.evaluate(() => ({
    graph: [...document.querySelectorAll('#notebook svg text')].map((t) => t.textContent),
    met: [...document.querySelectorAll('#notebook ul.people li > a.caseperson')].map((a) => a.textContent),
  }));
  assert(JSON.stringify(order.graph) === JSON.stringify(order.met.filter((n) => order.graph.includes(n))), 'in the order met: ' + JSON.stringify(order));
  assert((await page.locator('#casewait').isDisabled()) && (await page.locator('#accusebtn').isDisabled()), 'only a new case is left');
  await page.locator('#notebook').scrollIntoViewIfNeeded();
  await frames(page);
  await page.screenshot({ path: path.join(scratch, 'notebook2.png') });
  assert(errors.length === 0, 'page errors during the case: ' + errors.join('; '));
  console.log('case won on', await text('#casetime'));

  // moved clues are said where they can be seen: a new case, with a loud first day written into its history
  await press('#casenew');
  const quiet = await state();
  const chain = (await page.evaluate(() => window.__debug.case.ring())).chain;
  await page.evaluate((known) => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('city-sim:case:'));
    const s = JSON.parse(localStorage.getItem(k));
    // everyone up the chain is known of, so that their homes can be searched
    for (const m of known.slice(1)) s.people[m.id] = { name: m.name, plotId: m.plotId, how: 'clue' };
    // forty other homes searched on day 1: enough for the ring to move its clues at 07:00
    const theirs = new Set(known.map((m) => m.plotId));
    const homes = window.__city.plots.filter((p) => p.type === 'tenement' && !theirs.has(p.id) && p.dwellings >= 1).slice(0, 40);
    s.acts = homes.map((p) => ({ t: 10 * 60, kind: 'search', target: `${p.id}|0` }));
    s.t = 1440 + 8 * 60;
    localStorage.setItem(k, JSON.stringify(s));
  }, chain);
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForSelector('#casepanel:not([hidden]) #casetime', { timeout: 120000 });
  await readable(page, '#casepanel');
  await idle();
  assert((await state()).file.start.id === quiet.file.start.id, 'the same case is taken up');
  let emptied = null;
  for (const who of chain) {
    await travelTo(who.plotId);
    await ensureDay();
    await openPlot(who.plotId);
    await press(`#caseplot button.search[data-dwelling="${who.dwelling}"]`);
    await page.waitForSelector('#floorplan:not([hidden]) .fpplan svg', { timeout: 60000 });
    await readable(page, '#floorplan');
    const side = await text('#floorplan .fpside');
    if (side.includes(`Something has been taken away (from ${who.name}’s things)`)) { emptied = side; break; }
    await page.click('#floorplan .fpclose');
  }
  assert(emptied, 'a member with a job has the sign under Clues');
  assert(!emptied.includes('Nothing here that points anywhere'), 'and not contradicted');
  assert((await page.locator('#floorplan .belongings li', { hasText: 'taken away' }).count()) > 0, 'its room is selected');
  await frames(page);
  await page.screenshot({ path: path.join(scratch, 'taken.png') });
  await page.click('#floorplan .fpclose');

  // a weekly caller: spoken of by a neighbour, found outside the home of someone known, and put in the notebook
  const visit = (await page.evaluate(() => window.__debug.case.ring())).visit;
  assert(visit, 'someone in this case calls on another');
  const spoken = await page.evaluate((v) => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('city-sim:case:'));
    const s = JSON.parse(localStorage.getItem(k));
    delete s.people[v.by.id];
    s.people[v.host.id] ??= { name: v.host.name, plotId: v.host.plotId, how: 'clue' };
    Object.assign(s, { t: v.t, plotId: v.plotId, acts: [], cars: {} });
    localStorage.setItem(k, JSON.stringify(s));
    return s.log.length;
  }, visit);
  assert(spoken === 0, 'nobody has said anything yet');
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForSelector('#casepanel:not([hidden]) #casetime', { timeout: 120000 });
  await idle();
  /** In the road beside their car. */
  const besideCaller = async () => {
    await page.evaluate((v) => { window.__cam.cx = v.at.x; window.__cam.cy = v.at.y; window.__cam.mpp = 0.3; }, visit);
    await frames(page);
    await page.click('#streetbtn');
    const q = await page.evaluate((v) => window.__cam.toScreen(v.at.x, v.at.y), visit);
    await page.mouse.click(q.x, q.y);
    await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
    await page.waitForFunction(() => window.__debug.streetView.parked() === 'known', null, { timeout: 60000 });
    return page.evaluate((id) => window.__debug.streetView.cars().find((c) => c.id === id) ?? null, visit.carId);
  };
  const leave = async () => { await page.click('#streetview .svmap'); await page.waitForFunction(() => !document.getElementById('streetview')); };
  const caller = await besideCaller();
  assert(caller, 'the car of the caller is in the street');
  const aimed = await page.evaluate((id) => {
    const v = window.__debug.streetView, c = v.cars().find((x) => x.id === id);
    v.setLook(Math.atan2(c.at.y - v.vp.pos.y, c.at.x - v.vp.pos.x), -0.35);
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(window.__debug.streetView.cars().find((x) => x.id === id)))));
  }, visit.carId);
  await page.mouse.click(aimed.x, aimed.y);
  await page.waitForSelector('#streetview .svcar:not([hidden]) .plate', { timeout: 10000 });
  await page.click('#streetview .svcheck');
  await page.waitForFunction(() => document.querySelector('#streetview .svcar p'), null, { timeout: 60000 });
  assert((await text('#streetview .svcar')).includes(`is away from home, near ${visit.host.name}’s. ${visit.by.name} is in your notebook.`), 'what the caller’s plate tells: ' + (await text('#streetview .svcar')));
  await page.screenshot({ path: path.join(scratch, 'caller.png') });
  await leave();
  assert((await text('#notebook ul.people')).includes(`${visit.by.name} — their car was seen near ${visit.host.name}’s home; `), 'and the notebook: ' + (await text('#notebook ul.people')));
  await page.locator('#casepanel').screenshot({ path: path.join(scratch, 'caller-notebook.png') });
  // gone by the morning
  await press('#casewait');
  assert((await besideCaller()) === null, 'the caller has gone home');
  await leave();
  console.log('a weekly caller found');

  // a save whose first contact the city no longer gives is dropped
  await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('city-sim:case:'));
    const s = JSON.parse(localStorage.getItem(k));
    s.file.start.id = 'nobody';
    localStorage.setItem(k, JSON.stringify(s));
  });
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForFunction(() => document.getElementById('casemsg')?.textContent.includes('no longer matches'), null, { timeout: 120000 });
  assert((await state()) === null && (await page.evaluate(() => Object.keys(localStorage).every((x) => !x.startsWith('city-sim:case:')))), 'the save is gone');
  await press('#casenew');
  assert((await text('#casetime')) === 'Day 1, Monday 09:00 — 10 days left', 'and a new case can be started');

  // a slice 1 save gets the same prompt
  await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('city-sim:case:'));
    const s = JSON.parse(localStorage.getItem(k));
    s.v = 1;
    delete s.acts;
    localStorage.setItem(k, JSON.stringify(s));
  });
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForFunction(() => document.getElementById('casemsg')?.textContent.includes('no longer matches'), null, { timeout: 120000 });
  assert((await state()) === null && (await page.locator('#casenew').count()) === 1, 'a v1 save offers a new case');
  await press('#casenew');
  await moodShown('shows on the new case');

  // an address clue says what to do, and arriving at its address looks who is in
  const fresh = await state();
  const dest = await page.evaluate((s) => window.__city.plots.find((p) => p.type === 'tenement' && p.id !== s && p.dwellings >= 2).id, fresh.plotId);
  await page.evaluate((plotId) => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('city-sim:case:'));
    const s = JSON.parse(localStorage.getItem(k));
    const { id, name, plotId: home } = s.file.start;
    s.clues.made = { id: 'made', what: 'A note', owner: { id, name, plotId: home }, about: null, firm: null,
      address: { plotId, dwelling: 0, label: 'the flat' }, car: null, target: null, confirmed: false };
    s.people['x.0.0'] = { name: 'Made Person', plotId: home, how: 'clue' };
    s.clues.firm = { id: 'firm', what: 'A slip', owner: { id, name, plotId: home }, about: null, firm: 'Nowhere Ltd', address: null, car: null, target: null, confirmed: false };
    s.clues.back = { id: 'back', what: 'A card', owner: { id, name, plotId: home }, about: { id: 'x.0.0', name: 'Made Person', plotId: home },
      firm: null, address: null, car: null, target: null, confirmed: true, at: 'Somewhere Works' };
    localStorage.setItem(k, JSON.stringify(s));
  }, dest);
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForSelector('#casepanel:not([hidden]) #casetime', { timeout: 120000 });
  await readable(page, '#casepanel');
  await idle();
  assert((await text('#notebook ul.clues')).includes('Who? Visit the flat when they are in, and check Who’s in. '), 'the row says what to do: ' + (await text('#notebook ul.clues')));
  const rows = await text('#notebook ul.clues');
  assert(rows.includes('Who? Go to Nowhere Ltd and read its staff list'), 'a firm clue says to go there: ' + rows);
  assert(rows.includes(`“A card” — back room at Somewhere Works (${fresh.file.start.name}’s).`), 'a premises clue says where it was: ' + rows);
  const tie = await text('#notebook ul.ties');
  assert(tie.includes('— back room at Somewhere Works') && !tie.includes('’s home'), 'and so does its tie: ' + tie);
  await travelTo(dest);
  assert((await page.locator('#caseplot .wholist').count()) === 1, 'who is in is shown on arrival');

  await press('#caseevening');
  assert((await text('#casetime')) === 'Day 1, Monday 18:00 — 10 days left', 'wait until evening: ' + (await text('#casetime')));
  assert((await page.locator('#caseevening').count()) === 0, 'it is evening already');

  // a saved case the worker cannot take up leaves a way on
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m?.action?.kind === 'newCase' && sessionStorage.getItem('failResume')) {
        sessionStorage.removeItem('failResume');
        m = { ...m, action: { kind: 'bogus' } };
      }
      return send.call(this, m, ...rest);
    };
  });
  await page.evaluate(() => sessionStorage.setItem('failResume', '1'));
  await page.reload();
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.click('#casebtn');
  await page.waitForFunction(() => document.getElementById('casemsg')?.textContent.includes('could not be opened'), null, { timeout: 30000 });
  await press('#casenew');
  assert((await text('#casetime')) === 'Day 1, Monday 09:00 — 10 days left', 'and a new case can be started after it');

  // the mood is asked again after a 07:00, and only then
  await page.evaluate(() => {
    window.__whos = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m?.action?.kind === 'who') window.__whos.push(m.action.t);
      return send.call(this, m, ...rest);
    };
  });
  await press('#caseevening');
  assert((await page.evaluate(() => window.__whos.length)) === 0, 'the mood is not asked again the same day');
  await press('#casewait');
  assert(JSON.stringify(await page.evaluate(() => window.__whos)) === JSON.stringify([1440 + 7 * 60]), 'the mood is asked again after 07:00');
  await moodShown('is shown for the new day');

  // a wrong accusation costs three days
  const beforeWrong = await state();
  await page.selectOption('#accusesel', beforeWrong.file.start.id);
  await press('#accusebtn');
  assert((await state()).t === beforeWrong.t + 3 * 1440 && (await state()).over === null, 'a wrong accusation takes 3 days');
  assert((await text('#casemsg')).includes('not the one in charge'), 'the verdict is shown: ' + (await text('#casemsg')));

  // the building panel's staff list in a case: elsewhere it is free and settles nothing
  const staffLink = page.locator('#panel .bizlist a.staff').first();
  const staffShown = page.locator('#panel .bizlist ul.stafflist').first();
  const staffSaid = page.locator('#panel .bizlist .staffsaid').first();
  const atFirm = () => page.evaluate((p) => window.__debug.openPlot(p), firmPlot);
  await ensureDay();
  await atFirm();
  const away0 = await state();
  assert(away0.plotId !== firmPlot, 'the detective is elsewhere');
  await staffLink.click({ timeout: 60000 });
  await staffShown.waitFor();
  assert((await staffSaid.textContent()) === 'Go there to read it properly — only a list read on the spot settles a clue.', 'and says so');
  assert(JSON.stringify(await state()) === JSON.stringify(away0), 'a list read from elsewhere costs nothing');

  // on the spot it takes 30 minutes, once, even before the case panel is opened after a reload
  const reload = async () => {
    await page.reload();
    await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
    await atFirm();
  };
  await travelTo(firmPlot);
  await ensureDay();
  await reload();
  await staffLink.waitFor({ timeout: 60000 });
  await page.waitForFunction(() => window.__debug.case.state() !== null, null, { timeout: 60000 });
  const before = await state();
  await staffLink.click();
  await staffShown.waitFor({ timeout: 60000 });
  const read = await state();
  assert(read.t === before.t + 30 && read.acts.length === before.acts.length + 1 && read.acts.at(-1).kind === 'staff', 'read on the spot: 30 minutes, recorded');
  await staffLink.click();
  await staffShown.waitFor({ state: 'hidden' });
  await staffLink.click();
  await staffShown.waitFor();
  await page.click('#casebtn');
  await page.waitForSelector('#casepanel:not([hidden]) #casetime');
  await idle();
  assert((await page.locator('#caseplot .stafflist').count()) === 1, 'the case has the list too');
  await press('#caseplot button.staffbtn');
  assert((await state()).t === read.t && (await state()).acts.length === read.acts.length, 'reading it again costs nothing');

  // at night it is refused
  await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('city-sim:case:'));
    const s = JSON.parse(localStorage.getItem(k));
    s.t = Math.floor(s.t / 1440) * 1440 + 23 * 60;
    localStorage.setItem(k, JSON.stringify(s));
  });
  await reload();
  await page.waitForFunction(() => window.__debug.case.state() !== null, null, { timeout: 60000 });
  const night2 = await state();
  await staffLink.click({ timeout: 60000 });
  await staffSaid.waitFor({ timeout: 60000 });
  assert((await staffSaid.textContent()) === 'Wait until morning' && (await staffShown.isHidden()), 'no staff list at night');
  assert(JSON.stringify(await state()) === JSON.stringify(night2), 'and nothing passes');
}

let browser;
try {
  const base = `http://127.0.0.1:${port}${SUB}`;
  assert((await fetch(base)).ok, 'the page is served below the sub-path');
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  // as a host page in a dark theme does: it marks the root and sets its own pale text colour, after the page's styles
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    document.documentElement.dataset.theme = 'dark';
    const host = document.createElement('style');
    host.textContent = ':root { color-scheme: dark; } body { color: #f5f4ef; }';
    document.head.append(host);
  }));
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  // a file the page asks for that is not there (an absolute path to the site root, say) fails the check at once
  const missing = [];
  page.on('response', (r) => { if (r.status() === 404) missing.push(r.url()); });

  await page.goto(`${base}?seed=7&size=4000`);
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 }).catch((e) => {
    throw new Error(missing.length ? `page files not found: ${missing.join(', ')}` : e.message);
  });
  assert(missing.length === 0, `page files not found: ${missing.join(', ')}`);
  console.log('city ready (served below ' + SUB + ')');
  assert((await page.evaluate(() => window.__debug.case)) === undefined, 'no case debug hook without ?e2e');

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

  // the screenshot goes to the system's temp folder; UPDATE_SCREENSHOTS=1 writes the committed one in docs/screenshots
  const shotDir = process.env.UPDATE_SCREENSHOTS === '1' ? path.join(root, 'docs/screenshots') : mkdtempSync(path.join(tmpdir(), 'city-e2e-'));
  mkdirSync(shotDir, { recursive: true });
  await frames(page);
  await page.waitForFunction(() => !window.__tiles.hasPending(), null, { timeout: 10000 }); // tiles at street zoom rendered
  await frames(page);
  await page.screenshot({ path: path.join(shotDir, 'seed7.png') });
  console.log('screenshot', path.join(shotDir, 'seed7.png'));

  // a street picked in search is highlighted along its length, until the map is clicked
  const st = await page.evaluate(() => { const c = window.__city, n = new Map(); for (const s of c.streets) n.set(s.name, (n.get(s.name) ?? 0) + 1); const s = c.streets.find((x) => n.get(x.name) === 1 && x.edgeIds.length > 3); return { id: s.id, name: s.name }; });
  await page.fill('#search', st.name);
  await page.waitForSelector('#results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#results .row', { hasText: new RegExp(`^${st.name}$`) }).first().dispatchEvent('mousedown');
  await frames(page);
  assert((await page.evaluate(() => window.__debug.pickedStreet())) === st.id, `${st.name} is highlighted`);
  assert(await page.locator('#panel').isHidden(), 'the building picked before gives way to the street');
  await page.screenshot({ path: path.join(shotDir, 'street.png') });
  await page.mouse.click(700, 500);
  assert((await page.evaluate(() => window.__debug.pickedStreet())) === null, 'a click on the map lets the street go');

  // the city name beside the seed; a university and a department from search
  const cityName = await page.evaluate(() => window.__city.name);
  assert(cityName.length > 0 && (await page.textContent('#bar #cityname')) === cityName, 'the city name beside the seed');
  console.log('city name:', cityName);
  const uni = await page.evaluate(() => {
    const c = window.__city, u = c.universities[0];
    const p = c.plots.find((q) => q.campus?.universityId === u.id && q.campus.use === 'department');
    return { name: u.name, subject: p.campus.departments[0], building: p.address.name };
  });
  await page.fill('#search', 'University of');
  await page.waitForSelector('#results:not([hidden]) .row', { timeout: 5000 });
  await readable(page, '#results');
  await readable(page, '#bar');
  const uniRows = await page.$$eval('#results .row', (r) => r.map((x) => x.textContent));
  assert(uniRows.includes(uni.name), 'searching University of lists the university: ' + uniRows.join(' | '));
  const deptLabel = `${uni.subject}, ${uni.building}, ${uni.name}`;
  await page.fill('#search', uni.subject);
  await page.waitForSelector('#results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#results .row', { hasText: deptLabel }).first().dispatchEvent('mousedown');
  await page.waitForFunction((b) => { const t = document.getElementById('panel').textContent; return t.includes(b) && t.includes('University'); }, uni.building, { timeout: 10000 });
  const deptPanel = await page.textContent('#panel');
  await readable(page, '#panel');
  assert(deptPanel.includes(uni.building) && deptPanel.includes(uni.name) && deptPanel.includes(uni.subject) && deptPanel.includes('Department'), 'department panel: ' + deptPanel);
  console.log('department panel:', deptPanel);

  // click empty water at the river centre
  const pt = await page.evaluate(() => {
    const city = window.__city, cam = window.__cam;
    cam.fit();
    const river = city.water.find((w) => w.kind === 'river');
    let best = river.centreline[0];
    for (const v of river.centreline) if (Math.abs(v.x - city.size / 2) < Math.abs(best.x - city.size / 2)) best = v;
    return cam.toScreen(best.x, best.y);
  });
  await frames(page);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction(() => document.getElementById('panel').hidden, null, { timeout: 5000 });
  console.log('panel cleared on water click');

  // a journey: from an underground stop to the sample address, once the network has arrived
  await page.waitForFunction(() => !!window.__city.transit, null, { timeout: 120000 });
  const ugName = await page.evaluate(() => {
    const t = window.__city.transit;
    const r = t.routes.find((x) => x.loop) ?? t.routes.find((x) => x.mode === 'underground');
    return t.stops.find((x) => x.id === r.stopIds[0]).name;
  });
  await page.click('#journeybtn');
  await page.fill('#from', ugName);
  await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
  await readable(page, '#journey');
  await page.locator('#journey .results .row', { hasText: `${ugName} Subway` }).first().dispatchEvent('mousedown');
  assert((await page.inputValue('#from')) === `${ugName} Subway`, 'From shows the chosen stop');
  await page.fill('#to', addr);
  await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
  await page.press('#to', 'Enter');
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Total'), null, { timeout: 30000 });
  const legs = await page.$$eval('#panel ol.legs li', (li) => li.map((x) => x.textContent));
  assert(legs.length >= 2 && legs[legs.length - 1].startsWith('Total '), 'journey legs end with the total');
  console.log('journey:', legs.join(' | '));
  await page.screenshot({ path: path.join(shotDir, 'journey7.png') });
  assert(errors.length === 0, 'page errors after the journey: ' + errors.join('; '));

  // a tram stop: found by name, its panel, then a journey from it to the sample address
  const [tramName, tramEnd] = await page.evaluate(() => {
    const t = window.__city.transit;
    const r = t.routes.find((x) => x.mode === 'tram');
    const nm = (id) => t.stops.find((x) => x.id === id).name;
    return [nm(r.stopIds[0]), nm(r.stopIds[r.stopIds.length - 1])];
  });
  await page.click('#journeybtn'); // close the Journey box
  await page.fill('#search', tramName);
  await page.waitForSelector('#results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#results .row', { hasText: `${tramName} tram stop` }).first().dispatchEvent('mousedown');
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Tram stop'), null, { timeout: 10000 });
  const tramPanel = await page.textContent('#panel');
  assert(tramPanel.includes(`${tramName} tram stop`) && tramPanel.includes('every 8 min') && !tramPanel.includes('Entrance'), 'tram stop panel: ' + tramPanel);
  console.log('tram stop panel:', tramPanel);
  await page.click('#journeybtn');
  await page.fill('#from', tramName);
  await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#journey .results .row', { hasText: `${tramName} tram stop` }).first().dispatchEvent('mousedown');
  assert((await page.inputValue('#from')) === `${tramName} tram stop`, 'From shows the chosen tram stop');
  // to the far end of the same tram route, so the journey rides a tram
  await page.fill('#to', tramEnd);
  await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#journey .results .row', { hasText: `${tramEnd} tram stop` }).first().dispatchEvent('mousedown');
  await page.waitForFunction((n) => { const p = document.getElementById('panel').textContent; return p.includes('Total') && !p.includes('every 8 min'); }, tramName, { timeout: 30000 });
  const tramLegs = await page.$$eval('#panel ol.legs li', (li) => li.map((x) => x.textContent));
  assert(tramLegs.length >= 1 && tramLegs[tramLegs.length - 1].startsWith('Total '), 'tram journey legs end with the total');
  assert(tramLegs.some((l) => l.startsWith('Tram ')), 'the tram journey rides a tram: ' + tramLegs.join(' | '));
  console.log('tram journey:', tramLegs.join(' | '));
  assert(errors.length === 0, 'page errors after the tram journey: ' + errors.join('; '));

  // a bus stop: found by name, its panel, a route picked from the panel, then a journey from it
  const bus = await page.evaluate(() => {
    const t = window.__city.transit;
    const r = t.routes.find((x) => x.mode === 'bus');
    return { name: t.stops.find((x) => x.id === r.stopIds[0]).name, id: r.id };
  });
  await page.click('#journeybtn'); // close the Journey box
  await page.fill('#search', bus.name);
  await page.waitForSelector('#results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#results .row', { hasText: `${bus.name} bus stop` }).first().dispatchEvent('mousedown');
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Bus stop'), null, { timeout: 10000 });
  const busPanel = await page.textContent('#panel');
  assert(busPanel.includes(`${bus.name} bus stop`) && busPanel.includes('every'), 'bus stop panel: ' + busPanel);
  console.log('bus stop panel:', busPanel);
  const row = page.locator('#panel .route').first();
  const rowId = await row.getAttribute('data-route');
  await row.click();
  assert((await page.evaluate(() => window.__debug.pickedRoute())) === rowId, 'the clicked row picks its route');
  assert(await row.evaluate((e) => e.classList.contains('picked')), 'the picked row is marked');
  await row.click();
  assert((await page.evaluate(() => window.__debug.pickedRoute())) === null, 'clicking the picked row again drops it');
  await row.click();
  assert((await page.evaluate(() => window.__debug.pickedRoute())) === rowId, 'picked again');
  await page.evaluate(() => window.__cam.fit()); // then click the empty water from before
  await frames(page);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction(() => document.getElementById('panel').hidden, null, { timeout: 5000 });
  assert((await page.evaluate(() => window.__debug.pickedRoute())) === null, 'closing the panel drops the picked route');
  console.log('route picked from the bus stop panel:', rowId);
  await page.click('#journeybtn');
  await page.fill('#from', bus.name);
  await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
  await page.locator('#journey .results .row', { hasText: `${bus.name} bus stop` }).first().dispatchEvent('mousedown');
  await page.fill('#to', addr);
  await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
  await page.press('#to', 'Enter');
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Total'), null, { timeout: 30000 });
  const busLegs = await page.$$eval('#panel ol.legs li', (li) => li.map((x) => x.textContent));
  console.log('bus journey:', busLegs.join(' | '));
  assert(errors.length === 0, 'page errors after the bus journey: ' + errors.join('; '));

  // stop names: none at whole-city zoom, tram/subway names at zoom 5, bus names at zoom 6
  await page.evaluate(() => window.__cam.fit());
  await frames(page);
  assert((await page.evaluate(() => window.__debug.stopLabels())).length === 0, 'no stop names at whole-city zoom');
  const railNames = await page.evaluate(() => {
    const t = window.__city.transit;
    const mode = (s) => t.routes.find((r) => r.id === s.routeIds[0])?.mode;
    return t.stops.filter((s) => s.railNode === undefined && mode(s) !== 'bus').map((s) => s.name);
  });
  const busNames = await page.evaluate(() => {
    const t = window.__city.transit;
    const mode = (s) => t.routes.find((r) => r.id === s.routeIds[0])?.mode;
    return t.stops.filter((s) => s.railNode === undefined && mode(s) === 'bus').map((s) => s.name);
  });
  const busOnly = busNames.filter((n) => !railNames.includes(n));
  const tramAt = await page.evaluate(() => {
    const t = window.__city.transit;
    const r = t.routes.find((x) => x.mode === 'tram');
    return t.stops.find((x) => x.id === r.stopIds[Math.min(2, r.stopIds.length - 1)]).at;
  });
  await page.evaluate(([p, size]) => window.__cam.flyTo(p, size / (256 * 2 ** 5)), [tramAt, await page.evaluate(() => window.__cam.size)]);
  await frames(page);
  assert((await page.evaluate(() => window.__cam.zoomLevel())) === 5, 'zoom 5 for the tram stop');
  const z5 = await page.evaluate(() => window.__debug.stopLabels());
  console.log('zoom 5 stop names:', z5.join(', '));
  assert(z5.some((n) => railNames.includes(n)), 'a tram or subway stop name at zoom 5');
  assert(!z5.some((n) => busNames.includes(n) && !railNames.includes(n)), 'no bus stop name at zoom 5');
  // busiest bus stops near the centre first; a stop whose name street labels cover shows none, so try a few
  const busAts = await page.evaluate(() => {
    const t = window.__city.transit, c = window.__city.centre;
    const bus = t.stops.filter((s) => s.railNode === undefined && t.routes.find((r) => r.id === s.routeIds[0])?.mode === 'bus');
    bus.sort((a, b) => b.routeIds.length - a.routeIds.length || Math.hypot(a.at.x - c.x, a.at.y - c.y) - Math.hypot(b.at.x - c.x, b.at.y - c.y));
    return bus.slice(0, 10).map((s) => s.at);
  });
  const camSize = await page.evaluate(() => window.__cam.size);
  let z6 = [];
  for (const at of busAts) {
    await page.evaluate(([p, size]) => window.__cam.flyTo(p, size / (256 * 2 ** 6)), [at, camSize]);
    await frames(page);
    assert((await page.evaluate(() => window.__cam.zoomLevel())) === 6, 'zoom 6 for the bus stop');
    z6 = await page.evaluate(() => window.__debug.stopLabels());
    if (z6.some((n) => busOnly.includes(n))) break;
  }
  console.log('zoom 6 stop names:', z6.join(', '));
  assert(z6.some((n) => busOnly.includes(n)), 'a bus-only stop name at zoom 6');
  assert(errors.length === 0, 'page errors after the stop names: ' + errors.join('; '));

  // new city
  const before = await page.textContent('#stats');
  await page.fill('#seed', '8');
  await page.click('#newcity');
  await page.waitForFunction(() => location.search.includes('seed=8'), null, { timeout: 5000 });
  await page.waitForFunction((b) => { const t = document.getElementById('stats').textContent; return t !== b && !t.startsWith('Generating'); }, before, { timeout: 120000 });
  assert((await page.textContent('#stats')) !== before, 'stats unchanged');
  console.log('seed 8 stats:', await page.textContent('#stats'));
  assert((await page.inputValue('#from')) === '' && (await page.inputValue('#to')) === '', 'New city empties the Journey box');

  // an underground station is searchable by name and clickable; seed 4 at size 4000 has a low-level line
  await page.goto(`${base}?seed=4&size=4000`);
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  const station = await page.evaluate(() => window.__city.rail.nodes.find((n) => n.station?.underground)?.station.name ?? '');
  assert(station.length > 0, 'no underground station at seed 4 size 4000');
  await page.fill('#search', station);
  await page.press('#search', 'Enter');
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Underground'), null, { timeout: 10000 });
  const panelText = await page.textContent('#panel');
  assert(panelText.includes(station) && /Lines? L/.test(panelText) && panelText.includes('Entrance'), 'station panel incomplete: ' + panelText);
  console.log('station panel:', panelText);

  // a subway station stands at its entrance building: its marker, its panel, and its sign in the street view
  await page.waitForFunction(() => window.__city.transit !== null, null, { timeout: 120000 });

  // a second station exit: Aberness Central to the subway across its line is 210 m on foot (1.7 km by its first exit)
  await page.click('#journeybtn');
  for (const [box, query, label] of [['#from', 'Aberness Central', 'Aberness Central'], ['#to', 'Aberness Place', 'Aberness Place Subway']]) {
    await page.fill(box, query);
    await page.waitForSelector('#journey .results:not([hidden]) .row', { timeout: 5000 });
    await page.locator('#journey .results .row', { hasText: label }).first().dispatchEvent('mousedown');
    assert((await page.inputValue(box)) === label, `${box} shows ${label}: ${await page.inputValue(box)}`);
  }
  await page.waitForFunction(() => document.getElementById('panel').textContent.includes('Total'), null, { timeout: 30000 });
  const exitLegs = await page.$$eval('#panel ol.legs li', (li) => li.map((x) => x.textContent));
  assert(exitLegs.join(' | ') === 'Walk 3 min | Total 3 min', 'the walk goes by the second exit: ' + exitLegs.join(' | '));
  console.log('second exit journey:', exitLegs.join(' | '));
  await page.click('#journeybtn'); // close the Journey box
  const sub = await page.evaluate(() => {
    const c = window.__city;
    const inside = (p, f) => f.reduce((r, a, i) => { const b = f[(i + f.length - 1) % f.length]; return (a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x ? !r : r; }, false);
    const nearRoad = (p) => c.roads.edges.some((e) => e.pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 25));
    const plot = c.plots.find((p) => p.type === 'underground_entrance' && p.entrance.line === 'subway' && nearRoad(p.entrance.door));
    const f = plot.footprint, door = plot.entrance.door;
    const mid = { x: (f[0].x + f[2].x) / 2, y: (f[0].y + f[2].y) / 2 };
    const l = Math.hypot(mid.x - door.x, mid.y - door.y);
    const under = { x: door.x + (mid.x - door.x) / l, y: door.y + (mid.y - door.y) / l };
    return {
      id: plot.id, door, mid, name: c.transit.stops.find((s) => s.id === plot.entrance.stop).name,
      under: c.plots.filter((p) => inside(under, p.footprint)).map((p) => p.id),
    };
  });
  assert(sub.under.length === 1 && sub.under[0] === sub.id, 'the building under the marker is its entrance: ' + sub.under);
  const clickWorld = async (p) => {
    await page.evaluate(([x, y]) => { window.__cam.cx = x; window.__cam.cy = y; window.__cam.mpp = 0.25; }, [sub.door.x, sub.door.y]);
    await frames(page);
    const q = await page.evaluate(([x, y]) => window.__cam.toScreen(x, y), [p.x, p.y]);
    await page.mouse.click(q.x, q.y);
  };
  const heading = () => page.textContent('#panel h2');
  for (const [what, p] of [['marker', sub.door], ['building', sub.mid]]) {
    await page.fill('#search', '');
    await page.evaluate(() => window.__debug.openPlot(window.__city.plots[0].id));
    await clickWorld(p);
    assert((await heading()) === `${sub.name} Subway`, `clicking the ${what} opens the station: ${await heading()}`);
  }
  assert((await page.textContent('#panel')).includes('Entrance'), 'the panel says where the entrance is');
  await page.click('#panel a.streetlink');
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  assert((await page.evaluate(() => window.__debug.streetView.plotIds)).includes(sub.id), 'the entrance is drawn');
  await frames(page);
  // the SUBWAY sign is in the middle of the view: a good patch of its orange
  const png = (await page.screenshot()).toString('base64');
  const orange = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 0xe8) < 6 && Math.abs(d[i + 1] - 0x73) < 6 && Math.abs(d[i + 2] - 0x1a) < 6) n++;
    return n;
  }, png);
  assert(orange > 500, `the SUBWAY sign shows in the street view (${orange} px)`);
  await page.click('#streetview .svmap');
  await clickWorld(sub.door);
  await page.click('#panel a.buildinglink');
  assert((await page.textContent('#panel')).includes('subway station)'), 'the building panel lists the station and its staff');
  console.log('subway entrance OK:', sub.name, 'sign pixels', orange);

  // an entrance on open ground: the street is behind the viewer, and a button leads back to it
  await page.evaluate(() => window.__debug.openPlot(window.__city.plots[0].id));
  const free = await page.evaluate(() => window.__city.plots.filter((p) => p.type === 'underground_entrance').map((p) => p.id));
  let opened = false;
  for (const id of free) {
    await page.evaluate((i) => window.__debug.openPlot(i), id);
    await page.click('#panel a.streetlink');
    await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
    if (await page.evaluate(() => window.__debug.streetView.vp.open === true)) { opened = true; break; }
    await page.click('#streetview .svmap');
  }
  assert(opened, 'some entrance stands on open ground');
  const eye = () => page.evaluate(() => window.__debug.streetView.vp);
  const openAt = await eye();
  await page.keyboard.press('ArrowUp');
  await frames(page);
  assert((await eye()).open === true, 'forward does not jump back to the street behind');
  await page.click('#streetview .svroad');
  await page.waitForFunction(() => window.__debug.streetView.vp.open !== true, null, { timeout: 30000 });
  assert(!(await page.isVisible('#streetview .svroad')), 'the button goes once on the road');
  await page.click('#streetview .svmap');
  console.log('open ground OK:', Math.round(Math.hypot((await page.evaluate(() => window.__cam.cx)) - openAt.pos.x, (await page.evaluate(() => window.__cam.cy)) - openAt.pos.y)), 'm back to the road');

  // ---- people: a tenement's residents, a person card, relatives, the workplace and its staff, search, a new seed
  const scratch = process.env.SCRATCH_DIR ?? '/tmp/claude-0/s/814423481296/scratchpad';
  mkdirSync(scratch, { recursive: true });
  const tenements = await page.evaluate(() => window.__city.plots.filter((p) => p.type === 'tenement' && p.dwellings >= 3 && p.dwellings <= 12).slice(0, 12).map((p) => p.id));
  assert(tenements.length > 0, 'no tenement at seed 4 size 4000');
  await page.evaluate((id) => window.__debug.openPlot(id), tenements[0]);
  await page.waitForFunction(() => document.querySelector('#panel .residents')?.textContent.includes('Residents'), null, { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('#panel a.person'), null, { timeout: 60000 });
  assert(!(await page.textContent('#panel .residents')).includes('loading'), 'the residents replace the loading line');
  await frames(page);
  await page.screenshot({ path: path.join(scratch, 'people-panel.png') });
  console.log('residents panel:', (await page.textContent('#panel')).slice(0, 200));
  const real = await page.textContent('#stats');
  assert(/residents/.test(real), 'stats show residents: ' + real);

  // ---- floor plan: each home row in the building panel has a "Floor plan" link; the overlay shows the plan
  assert((await page.locator('#panel .residents a.floorlink').count()) >= 1, 'each home row has a Floor plan link');
  const openPlan = async () => {
    await page.waitForSelector('#floorplan:not([hidden]) svg rect[data-room]', { timeout: 60000 });
  };
  await page.locator('#panel .residents a.floorlink').first().click();
  await openPlan();
  const planFromPanel = await page.innerHTML('#floorplan .fpplan');
  const planTitle = await page.textContent('#floorplan h2');
  assert((await page.locator('#floorplan svg rect[data-room]').count()) >= 2, 'the plan draws rooms');
  assert((await page.locator('#floorplan .fpside a.person').count()) >= 1, 'the side list names the residents');
  await frames(page);
  const residentNames = await page.locator('#floorplan .residentlist a.person').allTextContents();
  let itemCount = 0, ownerSeen = false;
  const roomCount = await page.locator('#floorplan svg rect[data-room]').count();
  for (let r = 0; r < roomCount; r++) {
    await page.locator('#floorplan svg rect[data-room]').nth(r).click();
    await page.waitForSelector('#floorplan svg rect.sel', { timeout: 5000 });
    const items = await page.locator('#floorplan .belongings li').allTextContents();
    itemCount += items.length;
    if (items.some((t) => residentNames.some((n) => t.includes(`(${n})`)))) ownerSeen = true;
  }
  assert(itemCount > 0, 'clicking rooms lists their belongings');
  assert(ownerSeen, "some belonging names its owner: " + residentNames.join(', '));
  await page.locator('#floorplan svg rect[data-room]').first().click();
  await page.waitForSelector('#floorplan svg rect.sel', { timeout: 5000 });
  await page.screenshot({ path: path.join(scratch, 'floorplan.png') });
  await page.keyboard.press('Escape');
  assert(await page.locator('#floorplan').isHidden(), 'Escape closes the plan');
  await page.locator('#panel .residents a.floorlink').first().click();
  await openPlan();
  await page.click('#floorplan .fpclose');
  assert(await page.locator('#floorplan').isHidden(), 'the close button closes the plan');
  await page.locator('#panel .residents a.floorlink').first().click();
  await openPlan();
  await page.locator('#floorplan').click({ position: { x: 5, y: 5 } });
  assert(await page.locator('#floorplan').isHidden(), 'a click on the backdrop closes the plan');
  // "Loading…" shows at once, and a plan closed before its answer arrives stays closed
  const loadingText = await page.evaluate(() => {
    document.querySelector('#panel .residents a.floorlink').click();
    const t = document.querySelector('#floorplan').textContent;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    return t;
  });
  assert(loadingText.includes('Loading…'), 'the plan shows Loading… while waiting: ' + loadingText);
  await page.waitForTimeout(1500);
  assert(await page.locator('#floorplan').isHidden(), 'a plan closed while loading stays closed');
  assert((await page.locator('#floorplan svg').count()) === 0, 'a stale answer is not drawn');
  console.log('floor plan from the building panel:', planTitle);

  // belongings with owners' names; a person mention opens that person's card
  let mentionOpened = false;
  for (const tid of tenements) {
    if (mentionOpened) break;
    await page.evaluate((id) => window.__debug.openPlot(id), tid);
    await page.waitForSelector('#panel .residents a.floorlink', { timeout: 60000 }).catch(() => {});
    const n = await page.locator('#panel .residents a.floorlink').count();
    for (let k = 0; k < n && !mentionOpened; k++) {
      await page.locator('#panel .residents a.floorlink').nth(k).click();
      await openPlan();
      const rooms = await page.locator('#floorplan svg rect[data-room]').count();
      for (let r = 0; r < rooms && !mentionOpened; r++) {
        await page.locator('#floorplan svg rect[data-room]').nth(r).click();
        const m = page.locator('#floorplan a.mention.person');
        if (await m.count()) {
          const pid = await m.first().evaluate((a) => a.dataset.person ?? null);
          await m.first().click();
          await page.waitForSelector('#panel .card', { timeout: 10000 });
          assert(await page.locator('#floorplan').isHidden(), 'opening a person closes the plan');
          mentionOpened = true;
        }
      }
      if (!mentionOpened) await page.keyboard.press('Escape');
    }
  }
  assert(mentionOpened, 'some belonging mentions a person who opens');
  await page.evaluate((id) => window.__debug.openPlot(id), tenements[0]);
  await page.waitForSelector('#panel .residents a.floorlink', { timeout: 60000 });

  // a house has floor tabs
  const houses = await page.evaluate(() => window.__city.plots.filter((p) => p.type === 'house' || p.type === 'terrace' || p.type === 'villa').slice(0, 40).map((p) => p.id));
  let tabbed = false;
  for (const hid of houses) {
    await page.evaluate((id) => window.__debug.openPlot(id), hid);
    await page.waitForSelector('#panel .residents a.floorlink', { timeout: 60000 }).catch(() => {});
    if (!(await page.locator('#panel .residents a.floorlink').count())) continue;
    await page.locator('#panel .residents a.floorlink').first().click();
    await openPlan();
    if ((await page.locator('#floorplan .fptab').count()) > 1) {
      const before = await page.locator('#floorplan svg rect[data-room]').count();
      await page.locator('#floorplan .fptab').nth(1).click();
      assert((await page.locator('#floorplan svg rect[data-room]').count()) > 0, 'the upper floor has rooms');
      tabbed = before > 0;
      break;
    }
    await page.keyboard.press('Escape');
  }
  assert(tabbed, 'a house offers floor tabs');
  await page.keyboard.press('Escape');
  await page.evaluate((id) => window.__debug.openPlot(id), tenements[0]);
  await page.waitForSelector('#panel .residents a.person', { timeout: 60000 });

  // find someone with a job and a relative
  let found = null;
  for (const tid of tenements) {
    await page.evaluate((id) => window.__debug.openPlot(id), tid);
    await page.waitForFunction(() => document.querySelector('#panel a.person'), null, { timeout: 60000 }).catch(() => {});
    const ids = await page.$$eval('#panel a.person', (a) => a.map((x) => x.dataset.person));
    for (const pid of ids.slice(0, 14)) {
      await page.click(`#panel a.person[data-person="${pid}"]`);
      await page.waitForSelector('#panel .card', { timeout: 10000 });
      const info = await page.evaluate(() => ({
        name: document.querySelector('#panel h2').textContent,
        work: !!document.querySelector('#panel a.workplace'),
        rel: document.querySelector('#panel a.relative')?.dataset.person ?? null,
      }));
      if (info.work && info.rel) { found = { tid, pid, ...info }; break; }
      await page.click('#panel a.back');
      await page.waitForSelector('#panel .residents a.person', { timeout: 60000 });
    }
    if (found) break;
  }
  assert(found, 'no tenement resident with a job and a relative');
  const cardText = await page.textContent('#panel');
  assert(/Age/.test(cardText) && /Home/.test(cardText) && /Works at|Job/.test(cardText) && /Relatives/.test(cardText) && /Household|Lives alone/.test(cardText), 'person card sections: ' + cardText);
  await frames(page);
  assert(/Occupation(Working|Pupil|Student|Retired|Not working|Pre-school)/.test(cardText) && !/not_working|Occupationworker/.test(cardText), 'friendly occupation label: ' + cardText);
  // the person card's Home row opens the same plan as the building panel
  assert((await page.locator('#panel a.floorlink').count()) === 1, 'the person card has a Floor plan link');
  await page.click('#panel a.floorlink');
  await openPlan();
  const planFromCard = await page.innerHTML('#floorplan .fpplan');
  assert(planFromCard.length > 100 && (await page.textContent('#floorplan h2')).length > 0, 'the card opens a plan');
  await page.keyboard.press('Escape');
  // ... and it is the same plan the building panel gives for that home
  const cardDw = await page.getAttribute('#panel a.floorlink', 'data-dwelling');
  await page.evaluate((id) => window.__debug.openPlot(id), found.tid);
  await page.waitForSelector(`#panel .residents a.floorlink[data-dwelling="${cardDw}"]`, { timeout: 60000 });
  await page.click(`#panel .residents a.floorlink[data-dwelling="${cardDw}"]`);
  await openPlan();
  assert((await page.innerHTML('#floorplan .fpplan')) === planFromCard, 'the card and the building panel give the same plan');
  await page.keyboard.press('Escape');
  await page.click(`#panel a.person[data-person="${found.pid}"]`);
  await page.waitForSelector('#panel .card', { timeout: 10000 });
  await page.screenshot({ path: path.join(scratch, 'person-card.png') });
  console.log('person card:', cardText.slice(0, 300));

  // a relative: the map flies to their home, the card is theirs and lists the first person back
  const relInfo = await page.evaluate(() => { const a = document.querySelector('#panel a.relative'); return { id: a.dataset.person, plot: a.dataset.plot, name: a.textContent }; });
  await page.click('#panel a.relative');
  await page.waitForFunction((n) => document.querySelector('#panel .card h2')?.textContent !== n && document.querySelector('#panel .card'), found.name, { timeout: 10000 });
  await page.waitForFunction((id) => document.querySelector('#panel h2')?.dataset.person === id, relInfo.id, { timeout: 10000 });
  const backLinks = await page.$$eval('#panel a.relative, #panel a.member', (a) => a.map((x) => x.dataset.person));
  assert(backLinks.includes(found.pid), 'the relative lists the first person back: ' + backLinks.join(','));
  await page.waitForFunction((pid) => {
    const c = window.__city, cam = window.__cam, p = c.plots.find((q) => q.id === pid);
    const x = p.footprint.reduce((a, v) => a + v.x, 0) / p.footprint.length, y = p.footprint.reduce((a, v) => a + v.y, 0) / p.footprint.length;
    return Math.hypot(cam.cx - x, cam.cy - y) < 30;
  }, relInfo.plot, { timeout: 10000 });
  console.log('relative card opened and map flew:', relInfo.name);
  await page.click('#panel a.back');
  await page.waitForFunction((id) => document.querySelector('#panel h2')?.dataset.person === id, found.pid, { timeout: 10000 });

  // the workplace: its building panel lists the business with a staff count and the staff names
  const workName = await page.textContent('#panel a.workplace');
  await page.click('#panel a.workplace');
  await page.waitForFunction(() => document.querySelector('#panel li.biz'), null, { timeout: 10000 });
  await page.waitForFunction(() => /\d+ staff/.test(document.querySelector('#panel li.biz a.staff')?.textContent ?? ''), null, { timeout: 60000 });
  const bizText = await page.textContent('#panel');
  assert(bizText.includes(workName.replace(/ \(.*$/, '').replace(/^.* — /, '')), 'the workplace panel lists the business: ' + bizText);
  await page.locator('#panel li.biz a.staff').first().click();
  await page.waitForSelector('#panel ul.stafflist a.person', { timeout: 10000 });
  const staff = await page.$$eval('#panel ul.stafflist a.person', (a) => a.map((x) => x.textContent));
  assert(staff.length > 0, 'the staff list names people');
  console.log('workplace panel staff:', staff.slice(0, 4).join(', '));

  // search a surname: a person result opens their card
  const surname = found.name.split(' ').pop();
  await page.fill('#search', surname);
  await page.waitForSelector('#results:not([hidden]) .row.person', { timeout: 60000 });
  await page.locator('#results .row.person').first().dispatchEvent('mousedown');
  await page.waitForSelector('#panel .card', { timeout: 10000 });
  // the search is by prefix: a longer surname (Johnstone for Johnston) is a right answer too
  assert((await page.textContent('#panel h2')).split(' ').pop().startsWith(surname), 'the searched card has the surname ' + surname);

  // a new seed while a plan is open: the plan goes with the card
  await page.click('#panel a.floorlink');
  await openPlan();
  // a new seed while a card is open: the card goes, and no late answer brings it back
  await page.fill('#seed', '9');
  await page.press('#seed', 'Enter'); // the plan's backdrop covers the button
  await page.waitForFunction(() => document.getElementById('panel').hidden, null, { timeout: 5000 });
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  assert(await page.locator('#panel').isHidden() && (await page.locator('#panel .card').count()) === 0, 'no stale card after a new seed');
  assert(await page.locator('#floorplan').isHidden(), 'a new seed closes the plan');
  console.log('no stale card after a new seed');

  // the checks here count pictures drawn: a tram going by would add its own
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // ---- street view: drop in from the toolbar and from a building panel, look, step, no street, Map, new seed
  await page.goto(`${base}?seed=4&size=4000`);
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  assert((await page.locator('#streetbtn').count()) === 1, 'the toolbar has a Street view button');
  const svTarget = await page.evaluate(() => {
    const c = window.__city, mid = c.size / 2;
    let best = null;
    for (const e of c.roads.edges) {
      if (e.bridge || e.streetId === undefined || e.pts.length < 2) continue;
      const m = e.pts[Math.floor(e.pts.length / 2)];
      const d = Math.hypot(m.x - mid, m.y - mid);
      if (!best || d < best.d) best = { d, x: m.x, y: m.y, id: e.id };
    }
    return best;
  });
  assert(svTarget !== null, 'a street near the middle');
  const svClickAt = async (x, y) => {
    await page.evaluate(([cx, cy]) => { window.__cam.cx = cx; window.__cam.cy = cy; window.__cam.mpp = 0.5; }, [x, y]);
    await frames(page);
    const s = await page.evaluate(([wx, wy]) => window.__cam.toScreen(wx, wy), [x, y]);
    await page.mouse.click(s.x, s.y);
  };
  const svVp = () => page.evaluate(() => window.__debug.streetView && { ...window.__debug.streetView.vp });
  await page.click('#streetbtn');
  await svClickAt(svTarget.x, svTarget.y);
  await page.waitForSelector('#streetview canvas', { timeout: 60000 });
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  const vp0 = await svVp();
  assert(vp0 && Math.hypot(vp0.pos.x - svTarget.x, vp0.pos.y - svTarget.y) < 150, 'street view opens near the click');
  const label0 = await page.textContent('#streetview .svlabel');
  const streetName0 = await page.evaluate((id) => {
    const c = window.__city, e = c.roads.edges.find((q) => q.id === id);
    return c.streets.find((s) => s.id === e.streetId)?.name ?? '';
  }, vp0.edgeId);
  assert(streetName0 !== '' && label0.includes(streetName0), `the label names the street: "${label0}" vs "${streetName0}"`);
  // the status line says where you are, clear of the street's name, in place of the city's counts
  const where0 = await page.textContent('#streetview .svwhere');
  const size0 = await page.evaluate(() => window.__city.size);
  assert(where0.startsWith(`E ${Math.round(vp0.pos.x)} · N ${Math.round(size0 - vp0.pos.y)} · facing `), `where you are: "${where0}"`);
  assert(await page.locator('#stats').isHidden(), 'the counts make way in street view');
  // looking: dragging right turns right (adds to the heading); tilt is clamped
  const look0 = await page.evaluate(() => ({ h: window.__debug.streetView.h, pitch: window.__debug.streetView.pitch }));
  await page.mouse.move(600, 400);
  await page.mouse.down();
  await page.mouse.move(700, 400, { steps: 4 });
  await page.mouse.move(700, 100, { steps: 4 });
  await page.mouse.up();
  const look1 = await page.evaluate(() => ({ h: window.__debug.streetView.h, pitch: window.__debug.streetView.pitch }));
  assert(look1.h > look0.h, 'dragging right adds to the heading');
  assert(look1.pitch > 0 && look1.pitch <= Math.PI / 3 + 1e-9, 'dragging up looks up, clamped to 60 degrees');
  await page.keyboard.press('ArrowLeft');
  await frames(page);
  assert((await page.evaluate(() => window.__debug.streetView.h)) < look1.h, 'the left arrow key turns left');
  // arrows on the road: one per step, at least two; click one to step
  const arrows0 = await page.evaluate(() => window.__debug.streetView.arrows());
  assert(arrows0.length >= 2, 'at least two step arrows, got ' + arrows0.length);
  // the frame count is read before the look changes: read after, the one frame it causes could already be in it
  const fLook = await page.evaluate((h) => { const n = window.__debug.streetView.frames; window.__debug.streetView.setLook(h, -0.3); return n; }, arrows0[0].heading);
  await page.waitForFunction((n) => window.__debug.streetView.frames > n, fLook, { timeout: 5000 });
  const a0 = (await page.evaluate(() => window.__debug.streetView.arrows()))[0];
  assert(a0.x > 0 && a0.x < 1280 && a0.y > 0 && a0.y < 800, `the arrow is on screen: ${a0.x},${a0.y}`);
  await page.screenshot({ path: path.join(scratch, 'streetview.png') });
  const vpBefore = await svVp();
  const f0 = await page.evaluate(() => window.__debug.streetView.frames);
  const t0 = Date.now();
  await page.mouse.click(a0.x, a0.y);
  await page.waitForFunction((n) => window.__debug.streetView.frames > n, f0, { timeout: 10000 });
  const stepMs = Date.now() - t0;
  const after = await svVp();
  assert(after.edgeId !== vpBefore.edgeId || Math.abs(after.s - vpBefore.s) > 5, 'clicking an arrow steps');
  assert(Math.hypot(after.pos.x - vpBefore.pos.x, after.pos.y - vpBefore.pos.y) < 15, 'a step is about 10 m');
  console.log(`street view step: click to new frame in ${stepMs} ms`);
  // drawn without a graphics card, on whatever machine this is: a guard against something many times slower, no more
  assert(stepMs < 1500, `a step takes under 1.5 s (was ${stepMs} ms)`);
  await frames(page);
  await page.screenshot({ path: path.join(scratch, 'streetview2.png') });
  // the up key steps too
  const f1 = await page.evaluate(() => window.__debug.streetView.frames);
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction((n) => window.__debug.streetView.frames > n, f1, { timeout: 10000 });
  const afterUp = await svVp();
  assert(afterUp.edgeId !== after.edgeId || Math.abs(afterUp.s - after.s) > 5, 'the up key steps');
  // a phone takes the GPU away when the page is left for another app: once it is back, the view redraws by itself
  const shot = async () => (await page.screenshot({ clip: { x: 0, y: 200, width: 1280, height: 500 } })).toString('base64');
  const unlike = (a, b) => page.evaluate(async ([a, b]) => {
    const pixels = async (s) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + s;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, c.width, c.height).data;
    };
    const [p, q] = [await pixels(a), await pixels(b)];
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 24) n++;
    return n / (p.length / 4);
  }, [a, b]);
  await frames(page);
  const seen = await shot();
  const lostAt = await page.evaluate(async () => {
    const gl = document.querySelector('#streetview canvas').getContext('webgl2');
    const loss = gl.getExtension('WEBGL_lose_context');
    const gone = new Promise((r) => gl.canvas.addEventListener('webglcontextlost', r, { once: true }));
    loss.loseContext();
    await gone;
    // restoring is refused from within the loss's own event
    await new Promise((r) => setTimeout(r, 100));
    const n = window.__debug.streetView.frames;
    loss.restoreContext();
    return n;
  });
  await page.waitForFunction((n) => window.__debug.streetView.frames > n, lostAt, { timeout: 10000 });
  await frames(page);
  const changed = await unlike(seen, await shot());
  assert(changed < 0.02, `after the graphics context comes back the picture is as it was (${(changed * 100).toFixed(1)}% differs)`);
  console.log('street view redraws after losing the graphics context');
  // the sun's shadow map is a colour and a depth texture, for as long as the view is open
  const SHADOW_TEXTURES = 2;
  // walking does not pile up on the GPU: textures stay the shared ones and the signs in view, geometries what is drawn
  const step = async () => {
    const before = await svVp();
    for (const key of ['ArrowUp', 'ArrowDown']) {
      const n = await page.evaluate(() => window.__debug.streetView.frames);
      await page.keyboard.press(key);
      const at = await svVp();
      if (at.edgeId === before.edgeId && Math.abs(at.s - before.s) < 1) continue;
      await page.waitForFunction((n) => window.__debug.streetView.frames > n, n, { timeout: 10000 });
      return true;
    }
    return false;
  };
  let mostShared = 0, moves = 0;
  for (let k = 1; k <= 50; k++) {
    if (await step()) moves++;
    if (k % 10) continue;
    const i = await page.evaluate(() => window.__debug.streetView.info());
    mostShared = Math.max(mostShared, i.kit.shared);
    assert(i.textures <= i.kit.shared + i.kit.held + SHADOW_TEXTURES, `after ${k} steps: ${i.textures} textures, ${i.kit.shared} shared and ${i.kit.held} signs`);
    assert(i.geometries <= i.drawn, `after ${k} steps: ${i.geometries} geometries, ${i.drawn} in the scene`);
    console.log(`street view after ${k} steps: ${i.textures} textures (${i.kit.shared} shared, ${i.kit.held} signs), ${i.geometries} geometries of ${i.drawn}`);
  }
  // 12 surfaces, 2 doors and the window walls, of which there are only so many sizes
  assert(mostShared <= 13 + 4 * 30, 'the shared textures are bounded: ' + mostShared);
  assert(moves >= 40, `the walk moved ${moves} times of 50`);
  console.log(`street view walk: ${moves} moves of 50`);
  const afterWalk = await svVp();
  // Map closes and centres the map near the last viewpoint
  await page.click('#streetview .svmap');
  assert((await page.locator('#streetview').count()) === 0, 'Map closes street view');
  const centred = await page.evaluate(() => ({ x: window.__cam.cx, y: window.__cam.cy }));
  assert(Math.hypot(centred.x - afterWalk.pos.x, centred.y - afterWalk.pos.y) < 20, 'the map is centred on the last viewpoint');
  assert((await page.evaluate(() => window.__debug.streetView)) === undefined, 'the debug hook goes with the view');

  // a footpath at a station, clear of other roads, is labelled as one rather than as an unnamed road
  const footpath = await page.evaluate(() => {
    const c = window.__city;
    const segd = (p, a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
    };
    const stations = c.rail.nodes.filter((n) => n.station);
    let best = null;
    for (const e of c.roads.edges) {
      if (e.cls !== 'footpath' || e.streetId !== undefined || e.bridge) continue;
      const a = e.pts[0], b = e.pts[1], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const d = Math.min(...stations.map((n) => Math.hypot(n.x - m.x, n.y - m.y)));
      // nearer than that it may have ended, and the station's own ways begun
      if (d < 60 || (best && d >= best.d)) continue;
      if (c.roads.edges.some((o) => o !== e && o.pts.some((q, i) => i > 0 && segd(m, o.pts[i - 1], q) < 3))) continue;
      best = { d, ...m };
    }
    return best;
  });
  assert(footpath !== null && footpath.d < 200, 'a station has a path: ' + JSON.stringify(footpath));
  await page.click('#streetbtn');
  await svClickAt(footpath.x, footpath.y);
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  const pathLabel = await page.textContent('#streetview .svlabel');
  assert(pathLabel === 'Footpath', `a path's label: "${pathLabel}"`);
  await page.click('#streetview .svmap');

  // beside a park the trees come and go with each step, and nothing of them stays behind
  const park = await page.evaluate(() => {
    const c = window.__city, mid = c.size / 2;
    const inside = (p, poly) => poly.reduce((n, a, i) => {
      const b = poly[(i + 1) % poly.length];
      return (a.y > p.y) !== (b.y > p.y) && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y) ? !n : n;
    }, false);
    let best = null;
    for (const e of c.roads.edges) {
      if (e.bridge) continue;
      const m = { x: (e.pts[0].x + e.pts[1].x) / 2, y: (e.pts[0].y + e.pts[1].y) / 2 };
      const d = Math.hypot(m.x - mid, m.y - mid);
      if ((!best || d < best.d) && c.openSpaces.some((o) => o.kind === 'park' && inside(m, o.polygon))) best = { d, ...m };
    }
    return best;
  });
  assert(park !== null, 'a road through a park');
  await page.click('#streetbtn');
  await svClickAt(park.x, park.y);
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  for (let k = 1; k <= 10; k++) {
    await step();
    const i = await page.evaluate(() => window.__debug.streetView.info());
    assert(i.textures <= i.kit.shared + i.kit.held + SHADOW_TEXTURES, `in the park: ${i.textures} textures, ${i.kit.shared} shared and ${i.kit.held} signs`);
    assert(i.geometries <= i.drawn, `in the park: ${i.geometries} geometries, ${i.drawn} in the scene`);
  }
  await page.screenshot({ path: path.join(scratch, 'streetview-park.png') });
  await page.click('#streetview .svmap');
  console.log('street view park OK');

  // trams run by a stop by themselves, and for those who ask for less motion they stand still
  const tramStop = await page.evaluate(() => {
    const t = window.__city.transit, trams = new Set(t.routes.filter((r) => r.mode === 'tram').map((r) => r.id));
    return t.stops.filter((s) => s.routeIds.some((id) => trams.has(id)))[6]?.at ?? null;
  });
  assert(tramStop !== null, 'a tram stop');
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion });
    await page.click('#streetbtn');
    await svClickAt(tramStop.x, tramStop.y);
    await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
    if (reducedMotion === 'no-preference') {
      const found = await page.evaluate(async () => {
        const v = () => window.__debug.streetView;
        for (let t = 0; t < 480; t += 12) {
          const n = v().frames;
          v().holdTrams(t);
          while (v().frames === n) await new Promise((r) => setTimeout(r, 5));
          if (v().trams().length) return { t, ...v().trams()[0] };
        }
        return null;
      });
      assert(found !== null, 'a tram comes by');
      const i = await page.evaluate(() => window.__debug.streetView.info());
      assert(i.textures <= i.kit.shared + i.kit.held + SHADOW_TEXTURES, `with trams: ${i.textures} textures, ${i.kit.shared} shared and ${i.kit.held} signs`);
      assert(i.geometries <= i.drawn, `with trams: ${i.geometries} geometries, ${i.drawn} in the scene`);
      console.log(`a tram comes by: ${found.id} at ${found.t} s`);
    } else {
      await page.waitForTimeout(500);
      const n = await page.evaluate(() => window.__debug.streetView.frames);
      await page.waitForTimeout(1500);
      assert((await page.evaluate(() => window.__debug.streetView.frames)) === n, 'nothing moves with reduced motion');
    }
    await page.click('#streetview .svmap');
  }
  console.log('trams OK');

  // people walk the pavements of a shopping street, by the same time as the trams, and stand still with them
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const parade = await page.evaluate(() => window.__city.plots.filter((p) => p.type === 'shop_with_flats')[40].footprint[0]);
  await page.click('#streetbtn');
  await svClickAt(parade.x, parade.y);
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  const strolls = await page.evaluate(async () => {
    const v = () => window.__debug.streetView, at = async (t) => { const n = v().frames; v().holdTrams(t, 780); while (v().frames === n) await new Promise((r) => setTimeout(r, 5)); return v().walkers(); };
    const a = await at(5000), b = await at(5002), c = await at(5000), later = new Map(b.map((w) => [w.id, w.at]));
    return { n: a.length, same: JSON.stringify(a.map((w) => w.id)) === JSON.stringify(c.map((w) => w.id)), gone: a.filter((w) => later.has(w.id)).map((w) => Math.hypot(later.get(w.id).x - w.at.x, later.get(w.id).y - w.at.y)), info: v().info() };
  });
  assert(strolls.n > 0 && strolls.gone.length > 0 && strolls.same, `people are out: ${strolls.n}`);
  assert(strolls.gone.every((d) => d < 4.2) && strolls.gone.filter((d) => d > 1).length > strolls.gone.length / 2, `they walk: ${strolls.gone.map((d) => d.toFixed(1)).join(', ')} m in 2 s`);
  assert(strolls.info.geometries <= strolls.info.drawn, `with people: ${strolls.info.geometries} geometries, ${strolls.info.drawn} in the scene`);
  await page.click('#streetview .svmap');
  console.log(`people walking OK: ${strolls.n}`);

  // and at a station, in the rush, some wait on the platforms while others come and go
  const rushAt = await page.evaluate(() => { const n = window.__city.rail.nodes.find((x) => x.station?.name === 'Eastfield Central'); return { x: n.x, y: n.y }; });
  await page.click('#streetbtn');
  await svClickAt(rushAt.x, rushAt.y);
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  const riders = await page.evaluate(async () => {
    const v = window.__debug.streetView, n = v.frames;
    v.holdTrams(5100, 1038);
    while (window.__debug.streetView.frames === n) await new Promise((r) => setTimeout(r, 5));
    return window.__debug.streetView.walkers().filter((w) => /^[LT]/.test(w.id)).map((w) => w.doing);
  });
  assert(riders.includes('stand') && riders.includes('walk'), `people at a station: ${riders.join(' ')}`);
  await page.click('#streetview .svmap');
  console.log(`people at a station OK: ${riders.length}`);

  // the clocks and boards of a station go by the time here
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const place = await page.evaluate(() => { const n = window.__city.rail.nodes.find((q) => q.hall) ?? window.__city.rail.nodes.find((q) => q.station && !q.station.underground); return { x: n.x, y: n.y }; });
  await page.click('#streetbtn');
  await svClickAt(place.x, place.y);
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  const told = await page.evaluate(() => {
    const now = new Date(), two = (n) => `${n}`.padStart(2, '0'), at = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
    return { ...window.__debug.streetView.clocks(), times: [at(now), at(new Date(now - 60000))], info: window.__debug.streetView.info() };
  });
  assert(told.faces > 0 && told.boards.length > 0, `a station has clocks and boards: ${told.faces}, ${told.boards.length}`);
  for (const b of told.boards) assert(told.times.includes(b.said.slice(0, 5)), `${b.title} shows ${b.said.slice(0, 5)}, not ${told.times[0]}`);
  assert(told.boards.some((b) => / (Due|\d+ min)$/.test(b.said)), 'trains are listed');
  assert(told.info.textures <= told.info.kit.shared + told.info.kit.held + SHADOW_TEXTURES, `with boards: ${told.info.textures} textures, ${told.info.kit.shared} shared and ${told.info.kit.held} signs`);
  await page.click('#streetview .svmap');
  console.log(`clocks and boards OK: ${told.faces} faces, ${told.boards.length} boards`);

  // the building panel's link drops in facing that building
  const sPlot = await page.evaluate(() => window.__city.plots.filter((p) => p.type === 'tenement')[5].id);
  await page.evaluate((id) => window.__debug.openPlot(id), sPlot);
  await page.waitForSelector('#panel a.streetlink', { timeout: 10000 });
  await page.click('#panel a.streetlink');
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  assert((await page.evaluate(() => window.__debug.streetView.plotIds)).includes(sPlot), 'the plot is among the drawn buildings');
  await page.keyboard.press('Escape');
  assert((await page.locator('#streetview').count()) === 0, 'Escape closes street view');

  // no street near: the middle of the river far from any road says so and stays on the map
  const wet = await page.evaluate(() => {
    const c = window.__city;
    const segd = (p, a, b) => {
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
    };
    const far = (p) => {
      for (const e of c.roads.edges) for (let i = 1; i < e.pts.length; i++) if (segd(p, e.pts[i - 1], e.pts[i]) < 160) return false;
      return true;
    };
    for (const w of c.water) for (const p of w.centreline) if (p.x > 0 && p.y > 0 && p.x < c.size && p.y < c.size && far(p)) return { x: p.x, y: p.y, what: 'river' };
    for (const p of [{ x: 5, y: 5 }, { x: c.size - 5, y: 5 }, { x: 5, y: c.size - 5 }, { x: c.size - 5, y: c.size - 5 }]) if (far(p)) return { ...p, what: 'corner' };
    return null;
  });
  assert(wet !== null, 'a point far from any road');
  console.log('no-street click on the ' + wet.what);
  await page.click('#streetbtn');
  await svClickAt(wet.x, wet.y);
  await page.waitForFunction(() => document.getElementById('notice')?.textContent === 'No street near here', null, { timeout: 10000 });
  assert((await page.locator('#streetview').count()) === 0, 'no street view without a street');

  // a new seed closes it
  await page.click('#streetbtn');
  await svClickAt(svTarget.x, svTarget.y);
  await page.waitForFunction(() => window.__debug.streetView?.frames > 0, null, { timeout: 60000 });
  await page.fill('#seed', '9');
  await page.press('#seed', 'Enter');
  await page.waitForFunction(() => document.getElementById('streetview') === null, null, { timeout: 10000 });
  await page.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  assert((await page.evaluate(() => window.__debug.streetView)) === undefined, 'a new seed closes street view');
  console.log('street view OK');

  // narrow windows: every toolbar button can be reached, and nothing opens on top of the toolbar or of each other
  {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const p = await phone.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${base}?seed=4&size=4000`);
    await p.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
    const box = (sel) => p.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }, sel);
    const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
    for (const [width, height] of [[390, 844], [320, 568], [768, 1024], [844, 390]]) {
      await p.setViewportSize({ width, height });
      const all = [];
      for (const sel of ['#seed', '#newcity', '#search', '#journeybtn', '#streetbtn', '#casebtn']) {
        const b = await box(sel);
        assert(b.l >= 0 && b.r <= width && b.b <= height, `${sel} is off a ${width} px wide window: ${JSON.stringify(b)}`);
        for (const [other, o] of all) assert(apart(b, o), `${sel} lies over ${other} at ${width} px`);
        all.push([sel, b]);
      }
    }
    await p.setViewportSize({ width: 390, height: 844 });
    await p.tap('#journeybtn');
    await p.tap('#casebtn');
    await p.waitForFunction(() => document.querySelector('#casepanel:not([hidden]) h2') !== null, null, { timeout: 60000 });
    await p.evaluate(() => { const panel = document.getElementById('panel'); panel.hidden = false; panel.textContent = 'x\n'.repeat(400); panel.style.whiteSpace = 'pre'; });
    const parts = await Promise.all(['#bar', '#journey', '#casepanel', '#panel', '#stats'].map(async (sel) => [sel, await box(sel)]));
    for (const [i, [sel, b]] of parts.entries()) {
      assert(b.l >= 0 && b.r <= 390 && b.b <= 844 && b.b > b.t, `${sel} does not fit a phone: ${JSON.stringify(b)}`);
      for (const [other, o] of parts.slice(0, i)) assert(apart(b, o), `${sel} lies over ${other} on a phone`);
    }
    await phone.close();
    console.log('narrow windows OK');
  }

  // no WebGL: the page says so and stays on the map
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page2 = await ctx2.newPage();
  await page2.addInitScript(() => {
    const g = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (t, ...r) { return /webgl/.test(String(t)) ? null : g.call(this, t, ...r); };
  });
  await page2.goto(`${base}?seed=4&size=4000`);
  await page2.waitForFunction(() => window.__cityReady === true, null, { timeout: 120000 });
  await page2.click('#streetbtn');
  const s2 = await page2.evaluate(([x, y]) => { window.__cam.cx = x; window.__cam.cy = y; window.__cam.mpp = 0.5; return { x: 640, y: 400 }; }, [svTarget.x, svTarget.y]);
  await page2.waitForTimeout(300);
  await page2.mouse.click(s2.x, s2.y);
  await page2.waitForFunction(() => document.getElementById('notice')?.textContent === 'Street view needs WebGL', null, { timeout: 30000 });
  assert((await page2.locator('#streetview').count()) === 0, 'no street view without WebGL');
  await ctx2.close();
  console.log('no-WebGL message OK');

  {
    const scratch = process.env.SCRATCH_DIR ?? '/tmp/claude-0/s/814423481296/scratchpad';
    await caseCheck(page, base, scratch, errors);
  }

  assert(errors.length === 0, 'console errors: ' + errors.join(' | '));
  console.log('e2e OK');
} finally {
  await browser?.close();
  stop();
}
