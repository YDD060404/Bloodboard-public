// Mobile view geometry and real touch actions. Uses isolated local fixtures; no public rooms.
import assert from 'node:assert/strict';
import { launchTestBrowser } from './ui-helpers.mjs';
import { createServer } from '../lan/server.mjs';
import { memoryStore } from '../lan/store.mjs';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const url = pathToFileURL(resolve(process.env.BB_WEB_DIR || 'dist/web', 'index.html')).href;
const browser = await launchTestBrowser();
const sizes = [['portrait', 390, 844], ['small-portrait', 320, 568], ['landscape', 667, 315], ['wide-short', 844, 330], ['wide', 844, 390]];

async function fixture(page, format, seat, coach) {
  await page.evaluate(({ format, seat, coach }) => {
    const app = window.bloodboard, engine = window.BloodboardEngine;
    const a = engine.buildTeam('human', { format, play: 'exhibition', id: 'view-a', name: 'A' });
    const b = engine.buildTeam('orc', { format, play: 'exhibition', id: 'view-b', name: 'B' });
    const coaches = coach ? { [seat === 'A' ? 'B' : 'A']: { ai: 'bloodboard-balanced' } } : {};
    const made = engine.createMatch('tournament', a, b, { format, coaches }, 532);
    if (!made.ok) throw new Error(JSON.stringify(made.errors));
    const game = made.state;
    game.phase = 'play'; game.pending = null; game.turn.active = seat; game.turn.activation = null;
    for (const player of game.players) { player.location = 'reserves'; player.pos = null; player.activated = false; }
    const player = game.players.find(p => p.team === seat);
    Object.assign(player, { location: 'pitch', pos: { x: 8, y: 5 }, stance: 'standing', skills: [], ma: 6 });
    game.ball = { kind: 'none' };
    app.openBoard(game, { kind: 'match', matchKind: 'exhibition' }, { docName: 'Mobile view test' });
    app.st.pauseDice = false;
    app.emit();
  }, { format, seat, coach });
  await page.waitForSelector('.pitchhost > svg.pitch');
}

async function tapSquare(page, square) {
  const pitch = page.locator('.pitchhost > svg.pitch');
  const project = (svg, square) => {
    const board = svg.querySelector('.pitch-board') || svg;
    return new DOMPoint(22 + square.x * 34 + 17, 22 + square.y * 34 + 17).matrixTransform(board.getScreenCTM());
  };
  await pitch.evaluate((svg, square) => {
    const board = svg.querySelector('.pitch-board') || svg;
    const point = new DOMPoint(22 + square.x * 34 + 17, 22 + square.y * 34 + 17).matrixTransform(board.getScreenCTM());
    const host = svg.parentElement, box = host.getBoundingClientRect();
    host.scrollLeft += point.x - (box.left + box.width / 2);
    host.scrollTop += point.y - (box.top + box.height / 2);
  }, square);
  await page.waitForTimeout(180);
  const point = await pitch.evaluate(project, square);
  await page.touchscreen.tap(point.x, point.y);
  await page.waitForTimeout(200);
}

try {
  if (!process.argv.includes('--room-only')) {
    const module = await build({ entryPoints: ['src/ui/pitch.ts'], bundle: true, write: false, format: 'iife', globalName: 'PitchViewTest', platform: 'browser' });
    const context = await browser.newContext({ viewport: { width: 667, height: 315 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      await page.goto(url); await page.waitForFunction(() => window.BloodboardEngine);
      await page.addScriptTag({ content: module.outputFiles[0].text });
      const anchors = await page.evaluate(() => {
        const E = window.BloodboardEngine, T = window.PitchViewTest;
        const a = E.buildTeam('human', { format: 'sevens', play: 'exhibition', id: 'a', name: 'A' });
        const b = E.buildTeam('orc', { format: 'sevens', play: 'exhibition', id: 'b', name: 'B' });
        const g = E.createMatch('tournament', a, b, { format: 'sevens' }, 532).state;
        const app = { game: g, st: { ctx: { kind: 'match' }, setupDraft: null }, lan: null };
        const ai = { ai: 'bloodboard-balanced' };
        g.match.options.coaches = { A: ai }; // B is human.
        const humanB = T.homeTeamForView(app);
        g.match.options.coaches.B = { ...ai, takeover: { mode: 'turn', half: 1, turn: 1, since: 0 } };
        const takeoverB = T.homeTeamForView(app);
        app.st.ctx = { kind: 'replay' };
        const replayB = T.homeTeamForView(app);
        g.match.options.coaches = {}; const replayHumans = T.homeTeamForView(app);
        g.match.options.coaches = { A: ai, B: ai }; const replayAi = T.homeTeamForView(app);
        app.lan = { active: true, mySeat: null }; const spectator = T.homeTeamForView(app);
        app.lan = null; app.st.ctx = { kind: 'match' }; g.match.options.coaches = {}; g.turn.active = 'B';
        const hotseat = T.homeTeamForView(app);
        return { humanB, takeoverB, replayB, replayHumans, replayAi, spectator, hotseat };
      });
      assert.deepEqual(anchors, { humanB: 'B', takeoverB: 'B', replayB: 'B', replayHumans: 'A', replayAi: 'A', spectator: 'A', hotseat: 'B' });
      console.log('PASS B human takeover, replay, spectator and hotseat anchor');
    } finally { await context.close(); }
  }
  if (!process.argv.includes('--room-only') && !process.argv.includes('--anchors-only')) for (const [name, width, height] of sizes) {
    const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await page.goto(url); await page.waitForFunction(() => window.bloodboard && window.BloodboardEngine);
      for (const format of ['sevens', 'standard']) for (const seat of ['A', 'B']) {
        await fixture(page, format, seat, true);
        const svg = page.locator('.pitchhost > svg.pitch');
        const actual = await svg.evaluate(element => {
          const board = element.querySelector('.pitch-board') || element;
          const matrix = board.getScreenCTM();
          const width = Number(element.dataset.pitchWidth);
          const left = new DOMPoint(39, 39).matrixTransform(matrix);
          const right = new DOMPoint(width - 39, 39).matrixTransform(matrix);
          return { rotation: Number(element.dataset.viewRotation), home: element.dataset.homeTeam, left: { x: left.x, y: left.y }, right: { x: right.x, y: right.y } };
        });
        assert.equal(actual.home, seat, `${name} ${format} human ${seat} home`);
        const portrait = height > width;
        assert.equal(actual.rotation, portrait ? (seat === 'A' ? -90 : 90) : (seat === 'A' ? 180 : 0), `${name} ${format} ${seat} rotation`);
        const own = seat === 'A' ? actual.left : actual.right;
        const other = seat === 'A' ? actual.right : actual.left;
        assert.ok(portrait ? own.y > other.y : own.x > other.x, 'own end zone is bottom or right');
        await tapSquare(page, { x: 8, y: 5 });
        assert.ok(await page.evaluate(() => !!window.bloodboard.st.selected), 'touch selects actor');
        await page.locator('[data-action="move"]').first().tap();
        await tapSquare(page, { x: 9, y: 5 });
        await page.waitForFunction(() => !window.bloodboard.st.planBusy);
        assert.ok(await page.evaluate(() => window.bloodboard.st.draft?.path.some(p => p.to.x === 9 && p.to.y === 5)), 'target uses original engine coordinates');
        const badge = await page.locator('.square-badge').first().evaluate(group => {
          const background = group.querySelector('rect');
          const text = group.querySelector('text');
          if (!background || !text) throw new Error('Path badge missing background or number');
          const rect = background.getBoundingClientRect(), label = text.getBoundingClientRect();
          const bm = background.getScreenCTM(), tm = text.getScreenCTM();
          return {
            number: text.textContent, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
            label: { x: label.x, y: label.y, w: label.width, h: label.height },
            backgroundMatrix: [bm.a, bm.b, bm.c, bm.d], textMatrix: [tm.a, tm.b, tm.c, tm.d],
          };
        });
        assert.equal(badge.number, '1', 'first path badge is numbered one');
        for (const matrix of [badge.backgroundMatrix, badge.textMatrix]) {
          assert.ok(matrix[0] > 0 && matrix[3] > 0 && Math.abs(matrix[1]) < 0.01 && Math.abs(matrix[2]) < 0.01, 'badge remains upright');
        }
        assert.deepEqual(badge.backgroundMatrix, badge.textMatrix, 'text and background share the same screen transform');
        assert.ok(badge.label.x >= badge.rect.x - 2 && badge.label.x + badge.label.w <= badge.rect.x + badge.rect.w + 2 &&
          badge.label.y >= badge.rect.y - 2 && badge.label.y + badge.label.h <= badge.rect.y + badge.rect.h + 2, 'background surrounds number');
        await page.locator('#tray-confirm').tap();
        assert.ok(await page.evaluate(() => window.bloodboard.game.players.some(p => p.team === window.bloodboard.game.turn.active && p.pos?.x === 9 && p.pos?.y === 5)), 'action reaches intended target');
        const stateBeforeRotation = await page.evaluate(() => JSON.stringify(window.bloodboard.game));
        await page.setViewportSize(portrait ? { width: 844, height: 390 } : { width: 390, height: 844 });
        await page.waitForTimeout(250);
        const rotated = await svg.evaluate(element => ({ rotation: Number(element.dataset.viewRotation), home: element.dataset.homeTeam }));
        assert.equal(rotated.home, seat, 'rotating device keeps the human side');
        assert.equal(rotated.rotation, portrait ? (seat === 'A' ? 180 : 0) : (seat === 'A' ? -90 : 90), 'device rotation updates the view');
        assert.equal(await page.evaluate(() => JSON.stringify(window.bloodboard.game)), stateBeforeRotation, 'device rotation preserves match state');
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(250);
        const setup = await page.evaluate(seat => {
          const app = window.bloodboard, game = app.game;
          game.phase = 'driveSetup'; game.pending = null; game.turn.activation = null;
          game.match.kicking = seat; game.match.setupDone = { A: false, B: false };
          app.st.setupDraft = null; app.select(null); app.emit();
          const draft = app.st.setupDraft;
          const entries = Object.entries(draft.positions).filter(([, pos]) => pos);
          const occupied = new Set(entries.map(([, pos]) => `${pos.x},${pos.y}`));
          const [playerId, from] = entries[0];
          const target = { x: seat === 'A' ? 1 : (game.variant === 'sevens' ? 18 : 24), y: 0 };
          if (occupied.has(`${target.x},${target.y}`)) throw new Error('Setup target occupied');
          return { playerId, from, target };
        }, seat);
        await tapSquare(page, setup.from);
        await tapSquare(page, setup.target);
        const placed = await page.evaluate(id => window.bloodboard.st.setupDraft.positions[id], setup.playerId);
        assert.deepEqual(placed, setup.target, 'setup touch places the player on the intended engine square');
        console.log(`PASS ${name} ${format} human ${seat}`);
      }
    } finally { await context.close(); }
  }
  if (process.argv.includes('--room') || process.argv.includes('--room-only')) {
    for (const format of ['sevens', 'standard']) {
      const server = await createServer({ code: 'VIEWCHECK', store: memoryStore(), webDir: resolve(process.env.BB_WEB_DIR || 'dist/web') });
      const port = await server.listen(0, '127.0.0.1');
      const contexts = [], pages = [];
      try {
        for (const seat of ['A', 'B']) {
          const context = await browser.newContext({ viewport: { width: 667, height: 315 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
          contexts.push(context);
          const page = await context.newPage(); pages.push(page);
          await page.goto(`http://127.0.0.1:${port}/`);
          await page.locator('#phone-menu-toggle').tap();
          await page.locator('#lan-open').tap();
          await page.fill('#lan-code', 'VIEWCHECK');
          await page.fill('#lan-name', `Seat ${seat}`);
          await page.selectOption('#lan-seat', seat);
          await page.locator('#lan-connect').tap();
          await page.waitForFunction(() => window.bloodboard.lan?.status === 'online');
        }
        const started = await pages[0].evaluate(async format => {
          const app = window.bloodboard, engine = window.BloodboardEngine;
          const a = engine.buildTeam('human', { format, play: 'exhibition', id: 'lan-a', name: 'A' });
          const b = engine.buildTeam('orc', { format, play: 'exhibition', id: 'lan-b', name: 'B' });
          const match = engine.createMatch('tournament', a, b, { format }, 532);
          if (!match.ok) throw Error(JSON.stringify(match.errors));
          return app.lan.startMatch(match.state);
        }, format);
        assert.equal(started, true, 'local room accepts match');
        for (let i = 0; i < 2; i++) {
          const page = pages[i], seat = i === 0 ? 'A' : 'B';
          await page.waitForFunction(() => window.bloodboard.lan?.active && document.querySelector('.pitchhost > svg.pitch'));
          const svg = page.locator('.pitchhost > svg.pitch');
          assert.equal(await svg.getAttribute('data-home-team'), seat, `${format} actual LAN seat ${seat}`);
          assert.equal(Number(await svg.getAttribute('data-view-rotation')), seat === 'A' ? 180 : 0, 'own end at right');
          await page.setViewportSize({ width: 390, height: 844 });
          await page.waitForTimeout(250);
          assert.equal(await svg.getAttribute('data-home-team'), seat, 'LAN seat retained after rotation');
          assert.equal(Number(await svg.getAttribute('data-view-rotation')), seat === 'A' ? -90 : 90, 'own end at bottom');
          console.log(`PASS ${format} loopback seat ${seat} landscape and portrait`);
        }
      } finally {
        for (const context of contexts) await context.close();
        await server.close();
      }
    }
  }
} finally { await browser.close(); }
