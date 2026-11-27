// Isolated touch regression: BB_WEB_DIR may point at a release web directory.
// Run after build. --room starts an in-memory loopback room, never a public one.
import { launchTestBrowser } from './ui-helpers.mjs';
import { createServer } from '../lan/server.mjs';
import { memoryStore } from '../lan/store.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const web = resolve(process.env.BB_WEB_DIR || 'dist/web');
const output = resolve(process.env.BB_MOBILE_OUT || join(tmpdir(), 'bb-phone-check'));
mkdirSync(output, { recursive: true });
const browser = await launchTestBrowser();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
const sleep = page => page.waitForTimeout(250);
const tap = async (page, selector) => {
  const target = page.locator(selector).first();
  if (!await target.count()) throw new Error('Missing ' + selector);
  await target.scrollIntoViewIfNeeded({ timeout: 3000 });
  const b = await target.boundingBox();
  if (!b || b.width <= 0 || b.height <= 0) throw new Error('Invisible ' + selector);
  const vp = page.viewportSize(), x = b.x + b.width / 2, y = b.y + b.height / 2;
  if (x < 0 || y < 0 || x >= vp.width || y >= vp.height) throw new Error('Offscreen ' + selector);
  await page.touchscreen.tap(x, y); await sleep(page);
};
const point = async (page, x, y) => {
  const pitch = page.locator('.pitchhost > svg.pitch');
  await page.locator('.phone-panes [data-pane=pitch]').tap();
  await pitch.evaluate((svg, point) => {
    const host = svg.parentElement, board = svg.querySelector('.pitch-board') || svg;
    const p = new DOMPoint(22 + point.x * 34 + 17, 22 + point.y * 34 + 17).matrixTransform(board.getScreenCTM());
    const r = host.getBoundingClientRect();
    host.scrollLeft += p.x - (r.left + r.width / 2); host.scrollTop += p.y - (r.top + r.height / 2);
  }, { x, y });
  await page.waitForTimeout(180); // Avoid treating the end of a pan as a tap.
  const { px, py, cell } = await pitch.evaluate((svg, point) => {
    const board = svg.querySelector('.pitch-board') || svg, m = board.getScreenCTM();
    const p = new DOMPoint(22 + point.x * 34 + 17, 22 + point.y * 34 + 17).matrixTransform(m);
    return { px: p.x, py: p.y, cell: 34 * Math.hypot(m.a, m.b) };
  }, { x, y });
  const vp = page.viewportSize();
  if (px < 0 || py < 0 || px >= vp.width || py >= vp.height) throw new Error('Pitch square is offscreen');
  return { x: px, y: py, cell };
};
const tapSquare = async (page, x, y) => { const q = await point(page, x, y); await page.touchscreen.tap(q.x, q.y); await sleep(page); return q; };
const context = async (width, height) => browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
try {
  for (const [mode, width, height] of [['portrait', 390, 844], ['landscape', 844, 390]]) {
    const ctx = await context(width, height), page = await ctx.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(pathToFileURL(resolve(web, 'index.html')).href); await sleep(page);
      await tap(page, '#exhibition-setup');
      const layout = await page.evaluate(() => { const e = document.querySelector('.screenhost'); return { width: e.clientWidth, scroll: e.scrollWidth }; });
      check(mode + ' setup fits horizontally', layout.scroll <= layout.width + 2, JSON.stringify(layout));
      await tap(page, '#start-match'); await page.waitForTimeout(800);
      check(mode + ' starts match', await page.evaluate(() => window.bloodboard.game?.phase === 'pregame'));
      await tap(page, '.phone-panes [data-pane=rail]');
      const beforeRoll = await page.evaluate(() => window.bloodboard.game.rng.counter);
      await tap(page, '#pregame-btn');
      check(mode + ' pregame roll responds to touch', await page.evaluate(before => window.bloodboard.game.rng.counter > before || window.bloodboard.playbackActive(), beforeRoll));
      // Controlled practice fixture; state setup only, all following interaction uses touch.
      await page.evaluate(() => {
        window.bloodboardOpenPractice(0); const a = window.bloodboard, E = window.BloodboardEngine, g = E.cloneState(a.game);
        const p = g.players.find(q => q.team === 'A'), enemy = g.players.find(q => q.team === 'B');
        for (const q of g.players) { q.location = 'reserves'; q.pos = null; q.activated = false; }
        Object.assign(p, { location: 'pitch', pos: { x: 8, y: 7 }, stance: 'standing', ma: 1, skills: [], distracted: false });
        Object.assign(enemy, { location: 'pitch', pos: { x: 12, y: 7 }, stance: 'standing', skills: [], distracted: false });
        g.ball = { kind: 'none' }; g.turn.active = 'A'; g.turn.activation = null; g.pending = null; g.log = []; g.teams.A.rerolls = 0;
        const input = { kind: 'playerAction', playerId: p.id, action: 'move', path: [{ to: { x: 9, y: 7 }, kind: 'step' }, { to: { x: 10, y: 7 }, kind: 'step' }] };
        for (let seed = 1; seed < 100; seed++) { const probe = E.cloneState(g); probe.rng = { seed, counter: 0 }; const r = E.execute(probe, input); if (r.status === 'completed' && r.events.some(e => e.dice?.length)) { g.rng = { seed, counter: 0 }; break; } }
        a.replaceGame(g, { keepDirty: true }); a.select(null);
      }); await sleep(page);
      // Real touch pan, not a programmatic scroll. The deterministic fixture starts in readable-size mode.
      await tap(page, '.phone-panes [data-pane=pitch]');
      const host = page.locator('.pitchhost'), box = await host.boundingBox();
      const beforePan = await host.evaluate(e => ({ x: e.scrollLeft, y: e.scrollTop }));
      const cdp = await ctx.newCDPSession(page), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      const distance = Math.min(90, box.height / 3);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: cy, id: 1 }] });
      for (let n = 1; n <= 5; n++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: cy - distance * n / 5, id: 1 }] }); await page.waitForTimeout(30); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(400);
      const afterPan = await host.evaluate(e => ({ x: e.scrollLeft, y: e.scrollTop }));
      check(mode + ' pitch pans by touch', beforePan.x !== afterPan.x || beforePan.y !== afterPan.y, JSON.stringify({ beforePan, afterPan }));
      await cdp.detach();
      const q = await tapSquare(page, 8, 7);
      check(mode + ' touch target cell has usable size', q.cell >= 20, q.cell.toFixed(1) + ' CSS px');
      check(mode + ' player selected by touch', !!await page.evaluate(() => window.bloodboard.st.selected));
      await tap(page, '[data-action="move"]');
      await tapSquare(page, 9, 7); await tapSquare(page, 10, 7);
      await page.waitForFunction(() => !window.bloodboard.st.planBusy, null, { timeout: 5000 });
      check(mode + ' intended destination planned', await page.evaluate(() => { const p = window.bloodboard.st.plan; return !!p?.ok && JSON.stringify(window.bloodboard.st.draft).includes('"x":10'); }));
      await tap(page, '#tray-confirm');
      await page.waitForTimeout(700);
      check(mode + ' move executes and rolls', await page.evaluate(() => { const a = window.bloodboard; return a.game.players.some(p => p.team === 'A' && p.pos?.x === 10 && p.pos?.y === 7) && a.game.rng.counter > 0; }));
    } catch (error) { check(mode + ' touch flow completes', false, error.message); }
    await page.screenshot({ path: resolve(output, mode + '-flow.png') }).catch(() => {});
    check(mode + ' no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  if (process.argv.includes('--room')) {
    const srv = await createServer({ code: 'PHONECHECK', store: memoryStore(), webDir: web });
    const port = await srv.listen(0, '127.0.0.1'), contexts = [];
    try {
      for (const seat of ['A', 'B']) {
        const ctx = await context(390, 844); contexts.push(ctx); const page = await ctx.newPage();
        await page.goto('http://127.0.0.1:' + port + '/'); await sleep(page);
        await tap(page, '#phone-menu-toggle'); await tap(page, '#lan-open'); await page.fill('#lan-code', 'PHONECHECK'); await page.fill('#lan-name', seat === 'A' ? 'Local host' : 'Local guest');
        await page.selectOption('#lan-seat', seat); await tap(page, '#lan-connect');
        await page.waitForFunction(() => window.bloodboard.lan?.status === 'online', null, { timeout: 10000 });
        check('loopback room seat ' + seat + ' connects', true);
      }
      check('two isolated seats', !!srv.room.seats.A && !!srv.room.seats.B);
    } catch (error) { check('loopback room flow', false, error.message); }
    finally { for (const ctx of contexts) await ctx.close(); await srv.close(); }
  }
} finally {
  await browser.close();
  writeFileSync(resolve(output, 'results.json'), JSON.stringify({ web, results }, null, 2) + '\n');
}
process.exitCode = results.every(r => r.ok) ? 0 : 1;
