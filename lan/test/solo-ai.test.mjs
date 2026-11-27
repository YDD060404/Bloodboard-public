import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createServer } from '../server.mjs';
import { memoryStore } from '../store.mjs';
import { SOLO_BODY_LIMIT } from '../solo-ai.mjs';

const engineUrl = new URL('../engine.mjs', import.meta.url);
const profile = JSON.parse(await readFile(new URL('../../ai/bloodboard-balanced.json', import.meta.url), 'utf8'));
const optionalLegacyUrl = process.env.BB_SOLO_LEGACY_ENGINE;
const engines = [engineUrl, ...(optionalLegacyUrl ? [optionalLegacyUrl] : [])];
const id = () => randomBytes(32).toString('hex');
const digest = state => createHash('sha256').update(JSON.stringify(state)).digest('hex');

function fixture(E, seed, variant = 'standard') {
  const a = E.buildTeam('human', variant);
  const b = E.buildTeam('orc', variant);
  const made = E.createMatch('tournament', a, b, { play: 'tournament', format: variant, coaches: { B: { ai: profile.id, version: profile.version } } }, seed);
  assert(made.ok, JSON.stringify(made.errors));
  const game = made.state;
  game.phase = 'play';
  game.pending = null;
  game.turn.active = 'B';
  game.match.pendingPhase = undefined;
  for (const p of game.players) { p.location = 'reserves'; p.pos = null; }
  const a1 = game.players.find(p => p.team === 'A'), b1 = game.players.find(p => p.team === 'B');
  Object.assign(a1, { location: 'pitch', pos: { x: 14, y: 4 } });
  Object.assign(b1, { location: 'pitch', pos: { x: 2, y: 4 } });
  game.ball = { kind: 'held', playerId: b1.id };
  assert.deepEqual(E.validateState(game), []);
  return { game, a1, b1 };
}

function localTurn(E, original) {
  const commands = [];
  let state = original;
  for (let step = 0; step < 64 && state.phase === 'play' && E.waitingFor(state) === 'B'; step++) {
    const move = E.nextMove(state, 'B', 'balanced', {}, { profile });
    assert(move);
    const command = move.type === 'decision'
      ? { kind: 'decision', requestId: move.requestId, optionId: move.optionId }
      : { kind: 'action', input: move.input };
    commands.push(command);
    const result = command.kind === 'decision' ? E.decide(state, command) : E.execute(state, command.input);
    assert.notEqual(result.status, 'illegal');
    state = result.state;
  }
  return { commands, state };
}

async function poll(get, token) {
  const until = Date.now() + 12_000;
  while (Date.now() < until) {
    const result = await get(token);
    if (result.status !== 202) return result;
    await delay(25);
  }
  assert.fail('Hosted CPU work did not settle');
}

for (const url of engines) {
  const E = await import(url);
  const rulesHash = E.BUILD_FINGERPRINT.rulesHash;
  test(`private worker resumes ${E.FFB_PARITY} without a browser or room writes`, async () => {
    const store = memoryStore();
    const srv = await createServer({ engine: E, store, soloAi: { builds: new Map([[rulesHash, String(url)]]), profile } });
    const origin = 'http://127.0.0.1:' + await srv.listen();
    const api = origin + '/api/solo-ai';
    const get = async token => {
      const r = await fetch(api, { headers: { Authorization: 'Bearer ' + token } });
      return { status: r.status, body: await r.json() };
    };
    const start = async (token, state, rules = rulesHash, site = origin, hash = digest(state)) => {
      const r = await fetch(api, { method: 'POST', headers: { Authorization: 'Bearer ' + token, Origin: site, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rulesHash: rules, baseHash: hash, state }) });
      return { status: r.status, body: await r.json() };
    };
    try {
      const originalRoom = store.load();
      const pingBefore = await (await fetch(origin + '/api/ping')).json();
      assert.deepEqual(await (await fetch(api)).json(), { ok: true, available: true });
      const token = id();
      const { game } = fixture(E, 170);
      assert.equal((await get(id())).status, 404);
      assert.equal((await start(token, game, rulesHash, 'https://different.example')).status, 403);
      assert.equal((await start(token, game, id())).body.code, 'incompatible_rules');
      assert.equal((await start(token, game, rulesHash, origin, id())).body.code, 'wrong_base');
      assert.equal((await start(token, game)).status, 202);
      // Let the original HTTP response leave and the worker go on without a
      // browser or open connection, then retrieve by the same bearer token.
      const again = await start(token, game);
      assert(again.status === 202 || again.status === 200);
      const final = await poll(get, token);
      assert.equal(final.status, 200);
      assert.equal(final.body.status, 'done');
      assert.equal(final.body.baseHash, digest(game));
      assert.equal(final.body.rulesHash, rulesHash);
      const local = localTurn(E, game);
      assert(local.commands.length > 0);
      assert.deepEqual(final.body.commands, local.commands);
      assert(local.state.phase !== 'play' || E.waitingFor(local.state) !== 'B');
      assert.deepEqual(await get(token), final, 'retrieval never consumes or repeats a turn');
      assert.equal((await start(token, { ...game, rng: { ...game.rng, counter: 1 } })).body.code, 'wrong_base');
      await delay(50); // let the completed worker release the common slot
      const humanTurn = fixture(E, 170);
      humanTurn.game.turn.active = 'A';
      humanTurn.a1.pos = { x: 1, y: 4 };
      humanTurn.a1.st = 2;
      humanTurn.b1.st = 6;
      let existing = E.execute(humanTurn.game, { kind: 'playerAction', playerId: humanTurn.a1.id, action: 'block', path: [], blockTarget: humanTurn.b1.id }).state;
      if (existing.pending?.request.type === 'reroll') existing = E.decide(existing, { requestId: existing.pending.request.id, optionId: 'none' }).state;
      assert.equal(existing.pending?.request.team, 'B');
      const pendingId = id();
      // The original question's display strings are private. The worker
      // reconstructs this question from its minimal replay base.
      existing.pending.request.prompt = '';
      existing.pending.request.options = existing.pending.request.options.map(option => ({ ...option, label: '' }));
      assert.equal((await start(pendingId, existing)).status, 202);
      const answered = (await poll(get, pendingId)).body;
      assert.equal(answered.status, 'done');
      assert.equal(answered.commands[0].kind, 'decision');
      let next = existing;
      for (const command of answered.commands) {
        assert.equal(E.waitingFor(next), 'B');
        assert.equal(command.kind, 'decision', 'a CPU cannot take over a human active turn');
        const answer = E.decide(next, command);
        assert.notEqual(answer.status, 'illegal');
        next = answer.state;
      }
      assert(E.waitingFor(next) !== 'B' || next.teams.B.turn !== existing.teams.B.turn, 'stop at human input or the next turn');
      const pingAfter = await (await fetch(origin + '/api/ping')).json();
      assert.equal(pingAfter.rev, pingBefore.rev);
      assert.deepEqual(pingAfter.seats, pingBefore.seats);
      assert.deepEqual(store.load(), originalRoom);
    } finally {
      await srv.close();
    }
  });

  test(`private worker rejects a human-owned decision and returns an honest timeout in ${E.FFB_PARITY}`, async () => {
    const srv = await createServer({ engine: E, soloAi: { builds: new Map([[rulesHash, String(url)]]), profile, deadlineMs: 1 } });
    const origin = 'http://127.0.0.1:' + await srv.listen();
    const get = async token => {
      const response = await fetch(origin + '/api/solo-ai', { headers: { Authorization: 'Bearer ' + token } });
      return { status: response.status, body: await response.json() };
    };
    const post = (token, state) => fetch(origin + '/api/solo-ai', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rulesHash, baseHash: digest(state), state }) });
    try {
      const oversized = await fetch(origin + '/api/solo-ai', { method: 'POST', headers: { Authorization: 'Bearer ' + id() }, body: 'x'.repeat(SOLO_BODY_LIMIT + 1) });
      assert.equal(oversized.status, 413);
      const token = id();
      const { game, a1, b1 } = fixture(E, 170);
      a1.pos = { x: 1, y: 4 }; a1.st = 6; b1.st = 2;
      const block = E.execute(game, { kind: 'playerAction', playerId: b1.id, action: 'block', path: [], blockTarget: a1.id });
      let state = block.state;
      if (state.pending?.request.type === 'reroll') state = E.decide(state, { requestId: state.pending.request.id, optionId: 'none' }).state;
      assert.equal(state.pending?.request.team, 'A');
      assert.equal((await post(token, state)).status, 202);
      const blocked = (await poll(get, token)).body;
      assert.equal(blocked.status, 'failed');
      assert.deepEqual(blocked.commands, []);
      await delay(75); // allow the terminated worker slot to become available
      const timeoutId = id();
      const willing = fixture(E, 171).game;
      assert.equal((await post(timeoutId, willing)).status, 202);
      const timeout = (await poll(get, timeoutId)).body;
      assert.equal(timeout.status, 'failed');
      assert.deepEqual(timeout.commands, []);
    } finally {
      await srv.close();
    }
  });
}
