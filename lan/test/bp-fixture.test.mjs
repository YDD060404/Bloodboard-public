import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { runBPFixture } from '../bp-fixture.mjs';

const engineUrl = process.env.BB_FIXTURE_ENGINE
  ? pathToFileURL(process.env.BB_FIXTURE_ENGINE)
  : new URL('../engine.mjs', import.meta.url);
const E = await import(engineUrl);

function draftedFixture(seed) {
  const series = E.newSeries('A');
  for (let step = E.currentStep(series); step; step = E.currentStep(series)) {
    if (step.kind === 'ban') E.skipBan(series);
    else if (step.kind === 'pick') E.choose(series, E.FALLBACK_ID);
    else E.passBench(series);
  }
  const teams = E.startRound(series);
  const seven = [1, 2, 3, 4, 5, 6, 7];
  const setup = E.createMatch('tournament', teams.A, teams.B, {
    play: 'exhibition',
    rules: 'full',
    overtime: true,
    bpOpening: { A: seven, B: seven },
  }, seed);
  assert.equal(setup.ok, true, JSON.stringify(setup.errors));
  return setup.state;
}

test('Balanced plays both drafted Sevens teams to a real shoot-out', { timeout: 90_000 }, async t => {
  const initial = draftedFixture(5);
  const phases = new Set();
  const seen = [];
  const result = await new Promise((resolve, reject) => {
    const cancel = runBPFixture({
      initial, engineUrl, onProgress: state => { phases.add(state.phase); seen.push(state.rng.counter); },
      onResult: resolve, onError: reject,
    });
    t.after(cancel);
  });

  assert.equal(initial.phase, 'pregame');
  assert.equal(initial.rng.counter, 0);
  for (const phase of ['driveSetup', 'kickoff', 'play', 'halfOver']) assert(phases.has(phase), phase);
  assert(seen.length >= 5);
  assert(seen.every((counter, index) => index === 0 || counter >= seen[index - 1]));
  assert.equal(result.phase, 'fullTime');
  assert.equal(result.match.half, 3);
  assert.deepEqual(result.match.result.score, { A: 0, B: 0 });
  assert.deepEqual(result.match.result.penalties, { A: 3, B: 2 });
  assert.equal(result.match.result.winner, 'A');
  assert.deepEqual(E.validateState(result), []);
});

test('a cancelled Balanced fixture does not publish a stale result or error', async () => {
  let calls = 0;
  const increment = () => { calls += 1; };
  const cancel = runBPFixture({
    initial: draftedFixture(5), engineUrl, onProgress: increment, onResult: increment, onError: increment,
  });
  cancel();
  cancel();
  await delay(80);
  assert.equal(calls, 0);
});
