import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { E, CLIENT, makeMatch, aiIntent, cid } from './helpers.mjs';
import { createServer } from '../server.mjs';

const code = 'BPROOM33';
const fallback = { kind: 'choose', id: E.FALLBACK_ID };
const pass = { kind: 'pass' };
async function boot(opts = {}) {
  const server = await createServer({ code, seed: () => 98, ...opts });
  const address = 'http://127.0.0.1:' + await server.listen();
  async function get(path) {
    const response = await fetch(address + path);
    return { status: response.status, data: await response.json() };
  }
  async function post(path, body) {
    const response = await fetch(address + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  return { server, address, get, post };
}
async function joinSeat(host, seat) {
  const r = await host.post('/api/join', { code, seat, name: seat, client: CLIENT });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.token;
}

async function peerMessages(host, token) {
  const ctl = new AbortController();
  const messages = [];
  const res = await fetch(host.address + '/api/events?token=' + token, { signal: ctl.signal });
  const read = (async () => {
    let buf = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      const blocks = buf.split('\n\n');
      buf = blocks.pop();
      for (const block of blocks) if (block.startsWith('data: ')) messages.push(JSON.parse(block.slice(6)));
    }
  })().catch(e => { if (!ctl.signal.aborted) throw e; });
  async function waitFor(predicate) {
    for (let i = 0; i < 200; i++) {
      const message = messages.find(predicate);
      if (message) return message;
      await sleep(10);
    }
    assert.fail('No matching event received.');
  }
  return { messages, waitFor, close() { ctl.abort(); return read; } };
}

const send = (host, token, rev, action, id = cid('bp')) =>
  host.post('/api/bp', { token, commandId: id, baseRev: rev, action });
async function accepted(host, token, rev, action, id) {
  const res = await send(host, token, rev, action, id);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
}
async function fill(host, seats, bp) {
  while (bp.series.phase === 'draft') {
    const step = E.currentStep(bp.series);
    const r = await accepted(host, seats[step.team], bp.rev, step.kind === 'pick' ? fallback : pass);
    bp = r.bp;
  }
  assert.equal(bp.series.phase, 'ready');
  return bp;
}

test('online BP shares the authoritative clock, never broadcasts a hover, and refuses wrong or stale seats', async () => {
  const clock = { now: Date.now() };
  const host = await boot({ bpNow: () => clock.now });
  let feed;
  try {
    assert.equal((await host.get('/api/ping')).data.bpSeries, true);
    const A = await joinSeat(host, 'A');
    assert.equal((await send(host, A, 0, { kind: 'create' })).status, 409);
    const B = await joinSeat(host, 'B');
    const S = await joinSeat(host, 'S');
    assert.equal((await host.get('/api/ping')).data.seats.A.connected, false);
    const polling = await host.get('/api/state?token=' + A + '&poll=1');
    assert.equal(polling.data.seats.A.connected, true);
    assert.equal((await host.get('/api/ping')).data.seats.A.connected, true);
    assert.equal((await host.get('/api/state?token=bad&poll=1')).status, 401);
    feed = await peerMessages(host, B);
    assert.equal((await send(host, B, 0, { kind: 'create' })).status, 403);
    const created = await accepted(host, A, 0, { kind: 'create' });
    const bp = created.bp;
    assert.equal(bp.deadline - bp.now, 30_000);
    assert.equal((await feed.waitFor(m => m.type === 'bp')).bp.rev, bp.rev);
    assert.equal((await send(host, S, bp.rev, fallback)).status, 403);
    assert.equal((await send(host, B, bp.rev, pass)).status, 403);
    assert.equal((await host.post('/api/start', { token: A, state: makeMatch() })).status, 422);
    assert.equal((await host.post('/api/leave', { token: B })).status, 409);
    assert.equal((await host.post('/api/reset', { token: A })).status, 409);
    const action = { kind: 'preview', id: 'star:griff' };
    const hover = await accepted(host, A, bp.rev, action);
    assert.equal(hover.bp.rev, bp.rev);
    assert.ok(!JSON.stringify(hover.bp).includes('star:griff'));
    assert.ok(!JSON.stringify((await host.get('/api/state?token=' + B)).data).includes('star:griff'));
    clock.now = bp.deadline;
    const late = await send(host, A, bp.rev, pass);
    assert.equal(late.status, 409);
    assert.equal(late.data.code, 'stale');
    const lock = (await feed.waitFor(m => m.type === 'bp' && m.bp.rev === bp.rev + 1)).bp;
    assert.deepEqual(lock.series.bans.A, ['star:griff']);
    const key = cid('bp');
    const skipped = await accepted(host, B, lock.rev, pass, key);
    assert.ok((await accepted(host, B, lock.rev, pass, key)).duplicate);
    const single = (await accepted(host, A, skipped.bp.rev, fallback)).bp;
    clock.now += 3400;
    const double = (await accepted(host, B, single.rev, fallback)).bp;
    assert.equal(double.deadline, single.deadline, 'the second pick shares the original deadline');
    assert.equal(E.currentStep(double.series).team, 'B');
    assert.equal((await host.get('/api/ping')).data.over, false);
  } finally { await feed?.close(); await host.server.close(); }
});

test('manual fixture uses existing certain seat, revision, and replay checks, including after host restart', async () => {
  const journalDir = await mkdtemp(join(tmpdir(), 'bloodboard-bp-tx-'));
  let host = await boot({ journalDir });
  try {
    const seats = { A: await joinSeat(host, 'A'), B: await joinSeat(host, 'B') };
    const before = await accepted(host, seats.A, 0, { kind: 'create' });
    let bp = await fill(host, seats, before.bp);
    assert.equal((await send(host, seats.B, bp.rev, { kind: 'mode', mode: 'manual' })).status, 403);
    bp = (await accepted(host, seats.B, bp.rev, { kind: 'ready' })).bp;
    assert.equal(bp.ready.B, true);
    bp = (await accepted(host, seats.A, bp.rev, { kind: 'mode', mode: 'manual' })).bp;
    assert.equal(bp.ready.B, false, 'changing match mode requires guest to confirm again');
    bp = (await accepted(host, seats.A, bp.rev, { kind: 'rerolls', count: 1 })).bp;
    bp = (await accepted(host, seats.A, bp.rev, { kind: 'suppressors', count: 1 })).bp;
    bp = (await accepted(host, seats.A, bp.rev, { kind: 'ready' })).bp;
    assert.equal(bp.series.phase, 'ready');
    assert.equal((await send(host, seats.A, bp.rev, { kind: 'opening', numbers: [1, 2, 3, 4, 5, 6, 7] })).status, 422);
    bp = (await accepted(host, seats.B, bp.rev, { kind: 'ready' })).bp;
    assert.equal(bp.series.phase, 'playing');
    assert.equal(bp.board.phase, 'pregame');
    assert.equal(bp.board.rng.seed, 0, 'no future dice on the wire');
    assert.equal(bp.board.match.options.overtime, true);
    assert.equal(bp.board.teams.A.rerolls, 1);
    assert.deepEqual(bp.board.match.options.bpLonerSuppressors, { A: 1, B: 0 });
    assert.equal(bp.series.budget.A, 3_000_000 - 105_000 - E.REROLL_COST - E.SUPPRESSOR_COST);
    const matchId = bp.board.match.matchId;
    const pregame = { token: seats.A, commandId: cid(), baseRev: 0, kind: 'action', input: { kind: 'pregame' } };
    assert.equal((await host.post('/api/command', { ...pregame, matchId: 'stale-fixture' })).status, 409);
    assert.equal((await host.post('/api/command', { ...pregame, matchId })).status, 200);
    const beforeRestart = (await host.get('/api/state?token=' + seats.B)).data.bp;
    const journal = host.server.room.journal;
    await host.server.close();
    host = await boot({ resume: journal });
    const resumed = (await host.get('/api/state?token=' + seats.B)).data.bp;
    assert.equal(resumed.rev, bp.rev);
    assert.equal(resumed.boardRev, 1);
    assert.deepEqual(resumed.board, beforeRestart.board);
    assert.equal((await host.post('/api/command', { ...pregame, matchId })).data.duplicate, true);
    assert.equal((await host.post('/api/reset', { token: seats.A })).status, 409);
    let current = resumed;
    let checkedTurn = false;
    for (let n = 0; current.series.phase === 'playing' && n < 130; n++) {
      const state = current.board;
      const waiting = E.waitingFor(state);
      const side = waiting ?? 'A';
      const input = state.phase === 'play' && !state.pending && !state.match.pendingPhase
        ? { kind: 'action', input: { kind: 'endTurn' } }
        : aiIntent(state, side);
      assert.ok(input, 'manual seat has a valid next operation');
      const command = { token: seats[side], commandId: cid(), baseRev: current.boardRev, matchId, ...input };
      if (waiting && !checkedTurn) {
        const other = waiting === 'A' ? 'B' : 'A';
        assert.equal((await host.post('/api/command', { ...command, token: seats[other] })).status, 403);
        checkedTurn = true;
      }
      const response = await host.post('/api/command', command);
      assert.equal(response.status, 200, JSON.stringify(response.data));
      current = (await host.get('/api/state?token=' + seats.B)).data.bp;
    }
    assert.ok(checkedTurn);
    assert.equal(current.series.phase, 'between');
    assert.equal(current.board.phase, 'fullTime');
    assert.equal(current.series.results.length, 1);
    assert.equal(current.series.results[0].winner, current.board.match.result.winner);
    assert.equal(host.server.reopenAt, null);
    await host.server.close();
    host = await boot({ resume: journal });
    const settled = (await host.get('/api/state?token=' + seats.B)).data.bp;
    assert.deepEqual(settled.series, current.series);
    assert.deepEqual(settled.board, current.board);

  } finally {
    await host.server.close();
    await rm(journalDir, { recursive: true, force: true });
  }
});

test('Balanced can record all three fixtures without releasing seats before the series ends', async () => {
  const jobs = [];
  const host = await boot({
    bpFixture(job) { jobs.push(job); return () => {}; },
  });
  let feed;
  try {
    const seats = { A: await joinSeat(host, 'A'), B: await joinSeat(host, 'B') };
    feed = await peerMessages(host, seats.B);
    let bp = (await accepted(host, seats.A, 0, { kind: 'create' })).bp;
    for (const [index, winner] of ['A', 'B', 'A'].entries()) {
      const round = index + 1;
      bp = await fill(host, seats, bp);
      bp = (await accepted(host, seats.A, bp.rev, { kind: 'ready' })).bp;
      bp = (await accepted(host, seats.B, bp.rev, { kind: 'ready' })).bp;
      assert.equal(bp.series.phase, 'playing');
      assert.equal(jobs.length, round);
      assert.equal((await host.post('/api/command', { token: seats.A, commandId: cid(), baseRev: 0, kind: 'action', input: { kind: 'pregame' } })).status, 403);
      const job = jobs[round - 1];
      const done = structuredClone(job.initial);
      // The worker is tested independently with a real fixture. Here control
      // the winner to check the host's deterministic BO3 transitions.
      done.phase = 'fullTime';
      done.teams[winner].score = 2;
      done.match.result = { winner, score: { A: done.teams.A.score, B: done.teams.B.score } };
      job.onResult(done);
      bp = (await feed.waitFor(m => m.type === 'bp' && m.bp.series.results.length === round)).bp;
      assert.equal(bp.board.rng.seed, 0);
      assert.equal(bp.series.wins.A, round === 3 ? 2 : 1);
      assert.equal(bp.series.wins.B, round >= 2 ? 1 : 0);
      assert.equal(bp.board.phase, 'fullTime');
      assert.ok((await host.get('/api/ping')).data.seats.B);
      if (round < 3) {
        assert.equal(bp.series.phase, 'between');
        assert.equal(host.server.reopenAt, null);
        assert.equal((await send(host, seats.B, bp.rev, { kind: 'next' })).status, 403);
        bp = (await accepted(host, seats.A, bp.rev, { kind: 'next' })).bp;
        assert.equal(bp.series.first, round === 1 ? 'B' : 'A');
      }
    }
    assert.equal(bp.series.phase, 'complete');
    assert.ok(host.server.reopenAt);
    assert.equal((await host.get('/api/ping')).data.over, true);
  } finally { await feed?.close(); await host.server.close(); }
});
