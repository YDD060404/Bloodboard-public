// Browser lifecycle against a deterministic Sevens exhibition. Optional BB_WEB_DIR selects an isolated build.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { launchTestBrowser } from './ui-helpers.mjs';
import { createServer } from '../lan/server.mjs';
import { memoryStore } from '../lan/store.mjs';

const engineUrl = new URL('../lan/engine.mjs', import.meta.url);
const engine = await import(engineUrl);
const profile = JSON.parse(readFileSync(new URL('../ai/bloodboard-balanced.json', import.meta.url), 'utf8'));
const server = await createServer({ engine, code: 'RESUMEQA', store: memoryStore(), webDir: resolve(process.env.BB_WEB_DIR ?? 'dist/web'),
  soloAi: { builds: new Map([[engine.BUILD_FINGERPRINT.rulesHash, engineUrl.href]]), profile } });
const url = `http://127.0.0.1:${await server.listen(0, '127.0.0.1')}/`;
const browser = await launchTestBrowser();
const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const prefix = 'bloodboard.match-resume.v1';
const errors = [];
const pass = name => console.log('PASS', name);

async function open(context) {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => window.bloodboard && sessionStorage.getItem('bloodboard.match-resume.v1.tab'));
  return page;
}

async function reload(page) {
  await page.reload();
  await page.waitForFunction(() => window.bloodboard?.st.screen === 'board');
}

async function match(page, fixture = {}) {
  return page.evaluate(({ seed = 42, rerolls = 0, cpu = false, active = 'A', pauseDice = true, solo = false }) => {
    const app = window.bloodboard, E = window.BloodboardEngine;
    const side = (id, roster) => E.buildTeam(roster, { id, name: id, format: 'sevens', play: 'exhibition' });
    const opts = { format: 'sevens', play: 'exhibition', rules: 'full', ...(cpu ? { coaches: { B: { ai: 'bloodboard-balanced' } } } : {}) };
    const created = E.createMatch('tournament', side('Home', 'tombKings'), side('Away', 'bretonnian'), opts, seed);
    if (!created.ok) throw new Error(created.errors.join(' '));
    const g = created.state;
    g.phase = 'play';
    g.rng = { seed, counter: 0 };
    g.turn.active = active;
    g.teams.A.turn = 2;
    g.teams.B.turn = 2;
    g.teams.A.rerolls = rerolls;
    for (const team of ['A', 'B']) {
      g.players.filter(p => p.team === team).forEach((p, i) => {
        p.location = i < 7 ? 'pitch' : 'reserves';
        p.pos = i < 7 ? { x: team === 'A' ? 6 : 13, y: i + 2 } : null;
      });
    }
    const actor = g.players.find(p => p.team === 'A' && p.pos);
    actor.ma = 1;
    actor.skills = [];
    if (solo) {
      for (const p of g.players) { p.location = 'reserves'; p.pos = null; }
      Object.assign(actor, { location: 'pitch', pos: { x: 13, y: 4 } });
      const carrier = g.players.find(p => p.team === 'B');
      Object.assign(carrier, { location: 'pitch', pos: { x: 1, y: 4 } });
      g.ball = { kind: 'held', playerId: carrier.id };
    }
    app.st.pauseDice = pauseDice;
    app.openBoard(g, { kind: 'match', matchKind: 'tournament' }, { docName: 'Recovery exhibit' });
    return { id: actor.id, matchId: app.st.matchId };
  }, fixture);
}

const snapshot = page => page.evaluate(() => {
  const a = window.bloodboard, { clock, ...state } = a.game;
  const p = a.st.playback;
  return JSON.parse(JSON.stringify({
    game: state, matchId: a.st.matchId, selected: a.st.selected, draft: a.st.draft,
    playback: p ? { by: p.by, shown: p.shown, events: p.events } : null,
    paused: a.st.computer.paused, pauseDice: a.st.pauseDice,
  }));
});

try {
  const context = await browser.newContext(mobile);
  const first = await open(context);
  const actor = await match(first);
  // Seed the plan, then confirm through the real mobile button.
  await first.evaluate(id => {
    const a = window.bloodboard;
    a.select(id);
    a.startDraft('move', { path: [{ to: { x: 7, y: 2 }, kind: 'step' }, { to: { x: 8, y: 2 }, kind: 'step' }] });
  }, actor.id);
  const planned = await snapshot(first);
  await reload(first);
  assert.deepEqual(await snapshot(first), planned);
  await first.locator('#tray-confirm').tap();
  await first.locator('#tray-continue').waitFor();
  const dice = await snapshot(first);
  assert.equal(dice.game.rng.counter, 1);
  assert.equal(dice.game.log.length, 1);
  assert.equal(await first.locator('.traydice .die').getAttribute('title'), 'D6: 5');
  await reload(first);
  assert.deepEqual(await snapshot(first), dice);
  await first.locator('#tray-continue').tap();
  assert.equal(await first.evaluate(() => window.bloodboard.playbackActive()), false);
  assert.deepEqual((await snapshot(first)).game, dice.game);
  pass('mobile reload preserves a draft, then a confirmed dice step and the exact RNG without executing twice');

  const second = await open(context);
  assert.equal(await second.evaluate(() => window.bloodboard.st.screen), 'home');
  const another = await match(second, { seed: 15, rerolls: 1, pauseDice: false });
  assert.notEqual(another.matchId, actor.matchId);
  await second.evaluate(id => window.bloodboard.runSimple({
    kind: 'playerAction', playerId: id, action: 'move',
    path: [{ to: { x: 7, y: 2 }, kind: 'step' }, { to: { x: 8, y: 2 }, kind: 'step' }],
  }), another.id);
  await second.locator('#tray-keep').waitFor();
  await second.locator('#score-strip-toggle').tap();
  await second.locator('#clock-pause').tap();
  const pending = await snapshot(second);
  assert.equal(pending.game.pending.request.type, 'reroll');
  assert.equal(pending.paused, true);
  await reload(second);
  assert.deepEqual(await snapshot(second), pending);
  await second.locator('#tray-keep').tap();
  assert.equal((await snapshot(second)).game.pending, null);
  await reload(first);
  assert.equal((await snapshot(first)).matchId, actor.matchId);
  assert.deepEqual((await snapshot(first)).game, dice.game);
  pass('pending decision and paused match restore, native choice works, independently open tabs keep their own board');

  const reached = await snapshot(first);
  await first.close();
  const replacement = await open(context);
  await replacement.waitForFunction(id => window.bloodboard.st.matchId === id, actor.matchId);
  assert.deepEqual(await snapshot(replacement), reached);
  await replacement.locator('#phone-menu-toggle').tap();
  await replacement.locator('.game-toolbar button').filter({ hasText: /^(Home|首页)$/ }).tap();
  await replacement.reload();
  assert.equal(await replacement.evaluate(() => window.bloodboard.st.screen), 'home');
  pass('new page resumes a closed match tab, deliberate Home navigation is not undone by reload');

  const overflow = await browser.newContext(mobile);
  await overflow.addInitScript(({ prefix }) => {
    const native = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (this === localStorage && key.startsWith(prefix + ':')) throw new DOMException('test quota', 'QuotaExceededError');
      return native.call(this, key, value);
    };
  }, { prefix });
  const large = await open(overflow);
  const big = await match(large);
  await large.waitForFunction(() => !!localStorage.getItem('bloodboard.match-resume.v1.last'));
  const overflowBefore = await snapshot(large);
  await reload(large);
  assert.equal((await snapshot(large)).matchId, big.matchId);
  assert.deepEqual(await snapshot(large), overflowBefore);
  pass('IndexedDB preserves a committed checkpoint when localStorage quota is exceeded');

  const blockedContext = await browser.newContext(mobile);
  await blockedContext.addInitScript(prefix => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (this === localStorage && key.startsWith(prefix + ':')) throw new DOMException('test quota', 'QuotaExceededError');
      return set.call(this, key, value);
    };
    Object.defineProperty(window.indexedDB, 'open', { value() { throw new DOMException('test storage denial', 'SecurityError'); } });
  }, prefix);
  const blocked = await open(blockedContext);
  const blockedMatch = await match(blocked);
  await blocked.locator('.toast.error').waitFor();
  assert.match(await blocked.locator('.toast.error').textContent(), /automatic recovery|恢复/);
  assert.equal((await snapshot(blocked)).matchId, blockedMatch.matchId);
  await blocked.locator('#phone-menu-toggle').tap();
  await blocked.locator('#file-menu-btn').tap();
  const download = blocked.waitForEvent('download');
  await blocked.getByRole('menuitem', { name: /^(Export|导出)/ }).first().tap();
  assert.ok((await download).suggestedFilename().endsWith('.json'));
  pass('complete checkpoint storage failure leaves the match playable with a warning and the existing export works');

  const droppedContext = await browser.newContext(mobile);
  const dropped = await open(droppedContext);
  const interrupted = await match(dropped);
  const interruptedBoard = await snapshot(dropped);
  const renderer = await droppedContext.newCDPSession(dropped);
  const crashed = dropped.waitForEvent('crash');
  void renderer.send('Page.crash').catch(() => {});
  await crashed;
  await dropped.close();
  const rebuilt = await open(droppedContext);
  await rebuilt.waitForFunction(id => window.bloodboard.st.matchId === id, interrupted.matchId);
  assert.deepEqual(await snapshot(rebuilt), interruptedBoard);
  pass('a fresh page recovers a checkpoint after its prior renderer crashes');

  const cpuPage = await open(await browser.newContext(mobile));
  const visibility = (page, hidden) => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await visibility(cpuPage, true);
  await match(cpuPage, { cpu: true, active: 'B' });
  await cpuPage.waitForTimeout(700);
  assert.equal((await snapshot(cpuPage)).game.log.length, 0);
  await visibility(cpuPage, false);
  await cpuPage.waitForFunction(() => window.bloodboard.game.log.length > 0);
  pass('suspending the document stops local CPU scheduling and returning starts its turn');

  const delegatedContext = await browser.newContext(mobile);
  const delegated = await open(delegatedContext);
  await match(delegated, { cpu: true, solo: true, pauseDice: false });
  await delegated.locator('#phone-menu-toggle').tap();
  await delegated.locator('#solo-background-toggle').tap();
  await delegated.waitForFunction(() => window.bloodboard.st.computer.background);
  const submitted = delegated.waitForResponse(response => response.url().endsWith('/api/solo-ai') && response.request().method() === 'POST');
  await delegated.locator('#tray-end-turn').tap();
  const request = await submitted;
  assert.equal(request.status(), 202);
  const ticketed = await delegated.evaluate(() => {
    const id = sessionStorage.getItem('bloodboard.match-resume.v1.tab');
    return JSON.parse(localStorage.getItem('bloodboard.match-resume.v1:' + id)).match;
  });
  assert.ok(ticketed.backgroundJob);
  assert.equal(ticketed.position.state.turn.active, 'B');
  await delegated.close();
  const headers = { Authorization: 'Bearer ' + ticketed.backgroundJob.jobId };
  let result;
  for (let i = 0; i < 40; i++) {
    const response = await fetch(url + 'api/solo-ai', { headers });
    result = await response.json();
    if (result.status !== 'running') break;
    await delay(200);
  }
  assert.equal(result.status, 'done');
  assert.ok(result.commands.length > 0);
  let expected = ticketed.position.state;
  for (const command of result.commands)
    expected = (command.kind === 'action' ? engine.execute(expected, command.input) : engine.decide(expected, command)).state;
  delete expected.clock;
  const returned = await open(delegatedContext);
  await returned.waitForFunction(() => window.bloodboard.game.phase === 'touchdown');
  assert.deepEqual((await snapshot(returned)).game, JSON.parse(JSON.stringify(expected)));
  await reload(returned);
  assert.deepEqual((await snapshot(returned)).game, JSON.parse(JSON.stringify(expected)));
  assert.equal(await returned.evaluate(() => window.bloodboard.st.computer.background), true);
  await match(returned);
  assert.equal(await returned.evaluate(() => window.bloodboard.st.computer.background), false);
  pass('opted-in server completes a real standard CPU turn after the page closes and a new page adopts the exact result once');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
