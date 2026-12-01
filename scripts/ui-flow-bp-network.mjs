// Two independent browser profiles share the real room over loopback.
// A uses SSE; B uses the polling transport used by Quick Tunnel invitations.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../lan/server.mjs';
import { launchTestBrowser, drainTray } from './ui-helpers.mjs';

const E = await import(new URL('../lan/engine.mjs', import.meta.url));
const webDir = process.env.BB_WEB_DIR ?? fileURLToPath(new URL('../dist/web', import.meta.url));
const browser = await launchTestBrowser();
const code = 'BO3UI245';
const sides = ['A', 'B'];
const wait = (page, fn, arg, timeout = 20_000) => page.waitForFunction(fn, arg, { timeout });
const phase = (page, name, timeout) => wait(page, value => window.bloodboard?.lan?.bp?.series.phase === value, name, timeout);

async function withRoom(run) {
  const journalDir = await mkdtemp(join(tmpdir(), 'bloodboard-bp-ui-'));
  const contexts = [];
  let srv;
  try {
    srv = await createServer({ engine: E, code, webDir, journalDir, seed: () => 5, mode: 'internet', ratePerMinute: 2000 });
    const origin = 'http://127.0.0.1:' + await srv.listen(0, '127.0.0.1');
    const pages = {};
    const events = new Set(), polls = new Set(), errors = [];
    for (const seat of sides) {
      const ctx = await browser.newContext({ viewport: { width: 1470, height: 920 } });
      contexts.push(ctx);
      const page = await ctx.newPage();
      pages[seat] = page;
      page.on('pageerror', error => errors.push(seat + ': ' + error.message));
      page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (path === '/api/events') events.add(seat);
        if (path === '/api/state') polls.add(seat);
      });
      await page.goto(origin + (seat === 'B' ? '/?poll=1' : '/'), { waitUntil: 'domcontentloaded' });
      await page.locator('#mode-bp-network').click();
      await page.fill('#lan-code', code);
      await page.fill('#lan-name', 'Coach ' + seat);
      await page.selectOption('#lan-seat', seat);
      await page.locator('#lan-connect').click();
      await wait(page, value => window.bloodboard?.lan?.seat === value && window.bloodboard.lan.status === 'online', seat);
    }
    await pages.A.locator('#lan-bp-create').click();
    await Promise.all(sides.map(seat => phase(pages[seat], 'draft')));
    assert.deepEqual([...events], ['A'], 'A connects using SSE, B does not');
    assert(polls.has('B'), 'B connects over snapshots');
    await run(srv, pages);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all(contexts.map(ctx => ctx.close()));
    await srv?.close();
    await rm(journalDir, { recursive: true, force: true });
  }
}

async function bothAtRev(pages, revision) {
  await Promise.all(sides.map(seat => wait(pages[seat], rev => {
    const lan = window.bloodboard?.lan;
    return lan?.bp?.rev === rev && !lan.busy;
  }, revision)));
}

async function rejectWrongDraftSeat(srv, pages) {
  const { team } = E.currentStep(srv.room.bp.series);
  const waiting = team === 'A' ? 'B' : 'A';
  assert(await pages[waiting].locator('#bp-lock').isDisabled());
  const before = srv.room.bp.rev;
  const res = await pages[waiting].evaluate(async () => {
    const { bp, token } = window.bloodboard.lan;
    const response = await fetch('/api/bp', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, commandId: crypto.randomUUID(), baseRev: bp.rev, action: { kind: 'pass' } }),
    });
    return { status: response.status, body: await response.json() };
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, 'not_your_turn');
  assert.equal(srv.room.bp.rev, before);
}

async function draftFallback(srv, pages) {
  let iterations = 0;
  for (let step = E.currentStep(srv.room.bp.series); step; step = E.currentStep(srv.room.bp.series)) {
    assert(++iterations < 30, 'draft must finish');
    const rev = srv.room.bp.rev;
    await bothAtRev(pages, rev);
    const page = pages[step.team];
    await page.locator('[data-bp-step="' + step.kind + '"][data-team="' + step.team + '"]').waitFor({ timeout: 6000 });
    if (step.kind === 'pick') {
      await page.locator('#bp-fallback').click();
      await page.locator('#bp-lock').click();
    } else {
      await page.locator('#bp-pass').click();
    }
    await Promise.all(sides.map(seat => wait(pages[seat], previous => window.bloodboard.lan.bp.rev > previous, rev)));
  }
  assert.equal(srv.room.bp.series.phase, 'ready');
  assert.deepEqual(srv.room.bp.series.picks, { A: Array(7).fill(E.FALLBACK_ID), B: Array(7).fill(E.FALLBACK_ID) });
}

async function startFixture(srv, pages, mode) {
  if (mode === 'manual') {
    assert(await pages.B.locator('[data-bp-mode="manual"]').isDisabled());
    await pages.A.locator('[data-bp-mode="manual"]').click();
    await Promise.all(sides.map(seat => wait(pages[seat], value => window.bloodboard.lan.bp.mode === value, mode)));
  }
  await pages.A.locator('#bp-start').click();
  await Promise.all(sides.map(seat => wait(pages[seat], () => window.bloodboard.lan.bp.ready.A)));
  assert.equal(srv.room.bp.series.phase, 'ready');
  await pages.B.locator('#bp-start').click();
  await Promise.all(sides.map(seat => phase(pages[seat], 'playing')));
  await Promise.all(sides.map(seat => wait(pages[seat], () => window.bloodboard.st.screen === 'board')));
  const matchIds = await Promise.all(sides.map(seat => pages[seat].evaluate(() => {
    const state = window.bloodboard.st.game;
    return { id: state.match?.matchId, seed: state.rng.seed };
  })));
  assert(matchIds[0].id);
  assert.deepEqual(matchIds[0], matchIds[1]);
  assert.equal(matchIds[0].seed, 0);
}

const results = pages => Promise.all(sides.map(seat => pages[seat].evaluate(() => window.bloodboard.lan.bp.series.results)));
async function balancedSeries(srv, pages) {
  await rejectWrongDraftSeat(srv, pages);
  for (let round = 1; round <= 2; round++) {
    await draftFallback(srv, pages);
    await startFixture(srv, pages, 'balanced');
    await Promise.all(sides.map(seat => wait(pages[seat], () => window.bloodboard.lan.bp.boardSeq > 0, undefined, 90_000)));
    await Promise.all(sides.map(seat => phase(pages[seat], round === 1 ? 'between' : 'complete', 90_000)));
    const [a, b] = await results(pages);
    assert.deepEqual(a, b);
    assert.equal(a.length, round);
    assert.equal(a.at(-1).winner, 'A');
    assert.deepEqual(a.at(-1).shootout, { A: 3, B: 2 });
    assert.deepEqual(srv.room.bp.series.budget, { A: 3_000_000 - round * 105_000, B: 3_000_000 - round * 105_000 });
    if (round === 1) {
      assert(await pages.B.locator('#bp-next').isDisabled());
      await pages.B.reload();
      await phase(pages.B, 'between');
      assert.deepEqual((await results(pages))[1], a);
      await pages.A.locator('#bp-next').click();
      await Promise.all(sides.map(seat => phase(pages[seat], 'draft')));
    }
  }
  await Promise.all(sides.map(seat => pages[seat].locator('#bp-complete').waitFor()));
  assert.deepEqual(srv.room.bp.series.wins, { A: 2, B: 0 });
  console.log('PASS network BO3 2–0: both profiles draft, reconnect, watch real Balanced shoot-outs, and agree on winner and budgets');
}

async function waitBoard(pages, srv) {
  await Promise.all(sides.map(seat => wait(pages[seat], rev => {
    const app = window.bloodboard;
    return app.lan?.rev === rev && app.st.screen === 'board';
  }, srv.room.rev)));
}

async function manualFixture(srv, pages) {
  await draftFallback(srv, pages);
  await startFixture(srv, pages, 'manual');
  assert.equal(srv.room.state.phase, 'pregame');
  assert.equal(srv.room.rev, 0);
  await pages.A.locator('#pregame-btn').click();
  await wait(pages.B, () => window.bloodboard.lan.rev >= 1);
  await waitBoard(pages, srv);
  if (srv.room.state.pending) {
    const owner = E.waitingFor(srv.room.state);
    const page = pages[owner];
    await wait(page, () => !!window.bloodboard.st.game.pending);
    await drainTray(page);
    const option = await page.evaluate(() => window.bloodboard.st.game.pending.request.options[0].id);
    await page.locator('[data-opt="' + option + '"]:visible').first().click();
    await wait(page, () => window.bloodboard.st.game.phase === 'driveSetup');
  }
  await waitBoard(pages, srv);
  for (let i = 0; i < 2; i++) {
    const owner = E.waitingFor(srv.room.state);
    assert(sides.includes(owner));
    const other = owner === 'A' ? 'B' : 'A';
    const current = pages[owner];
    const previous = srv.room.rev;
    await drainTray(current);
    await current.locator('#confirm-setup').click();
    await wait(pages[other], rev => window.bloodboard.lan.rev > rev, previous);
    await waitBoard(pages, srv);
  }
  assert.equal(srv.room.state.phase, 'kickoff');
  assert.deepEqual(srv.room.state.match.setupDone, { A: true, B: true });
  await Promise.all(sides.map(seat => wait(pages[seat], () => window.bloodboard.st.game.phase === 'kickoff')));
  console.log('PASS manual room: both browsers submit pre-game and each set-up and arrive at the same kick-off');
}

try {
  if (!process.argv.includes('--manual-only')) await withRoom(balancedSeries);
  if (!process.argv.includes('--balanced-only')) await withRoom(manualFixture);
} finally {
  await browser.close();
}
