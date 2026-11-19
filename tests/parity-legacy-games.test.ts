/**
 * Games saved before the FFB b53c682 rule changes (no options.ffbParity) keep the behaviour they were played with, so
 * their recorded logs replay dice-for-dice; games created now (newGame writes ffbParity = FFB_PARITY) follow FFB.
 * Each case: the same position with and without the marker.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { Pos, c, runScripted } from './helpers';

const texts = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');
const legacy = (s: E.GameState) => {
  delete s.options.ffbParity;
  return s;
};

test('new games carry the marker', () => {
  assert.equal(new Pos().start().options.ffbParity, E.FFB_PARITY);
  assert.ok(E.ffbParity(new Pos().start()));
});

function fireball(old: boolean, faces: number[]): string {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(15, 7), { id: 'A1' });
  b.add('B', 'orc', 'lineman', c(3, 2), { id: 'X', stance: 'prone' });
  b.ball(c(20, 12));
  const s = b.start();
  if (old) legacy(s);
  s.match = { inducements: { A: { wizard: 1 }, B: {} }, kind: 'tournament', half: 1, drive: 1, driveMods: [] } as never;
  s.turn.betweenTurns = true;
  const dice = () => new E.ScriptedDice([...faces, 1, 1, 1]);
  let r = E.execute(s, { kind: 'wizard', team: 'A', spell: 'fireball', square: c(3, 2) }, undefined, dice);
  for (let g = 0; r.status === 'awaitingDecision' && g < 20; g++) r = E.decide(r.state, { requestId: r.decision!.id, optionId: r.decision!.options[r.decision!.options.length - 1].id }, dice);
  return texts(r);
}

test('Fireball: legacy games keep +1 on the Armour Roll only', () => {
  assert.match(fireball(true, [4, 6, 4, 4, 3]), /Armour Roll for .*6\+4=10 \+1 Fireball vs AV 10\+ — armour broken[\s\S]*Injury Roll for .*4\+3=7/);
  assert.match(fireball(false, [4, 6, 4, 4, 3]), /Injury Roll for .*4\+3 \+1 Fireball=8/);
});

function mbAttackerFalls(old: boolean) {
  const b = new Pos({ rerollsA: 0 });
  b.add('A', 'human', 'blitzer', c(10, 7), { id: 'A1', st: 5, skills: [{ id: 'multipleBlock' }] });
  b.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1' });
  b.add('B', 'orc', 'goblin', c(11, 8), { id: 'B2' });
  b.ball(c(1, 1));
  const s = b.start();
  if (old) legacy(s);
  return runScripted(s, { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1', blockTarget2: 'B2' }, [1, 6, 6, 2, 2, 2, 2, 2, 2], (q) => q.options[0].id);
}

test('Multiple Block: legacy games do not apply the second result once the blocker is down', () => {
  const o = mbAttackerFalls(true);
  assert.match(texts(o), /the second Block's result against .* is not applied/);
  assert.equal(o.state.players.find((q) => q.id === 'B2')!.stance, 'standing');
  const n = mbAttackerFalls(false);
  assert.equal(n.state.players.find((q) => q.id === 'B2')!.stance, 'prone');
});

test('Dauntless: legacy games still roll a single-Block Dauntless with a gap of 6+', () => {
  const run = (old: boolean) => {
    const b = new Pos();
    b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 1, skills: [{ id: 'dauntless' }] });
    b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', st: 7, skills: [] });
    b.ball(c(1, 1));
    const s = b.start();
    if (old) legacy(s);
    return texts(runScripted(s, { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' }, [6, 3, 3, 3, 3], (q) => q.options[q.options.length - 1].id));
  };
  assert.match(run(true), /Dauntless/);
  assert.doesNotMatch(run(false), /Dauntless/);
});

test('Fireball order: legacy games keep team / shirt-number order', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(4, 3), { id: 'H' });
  b.add('B', 'orc', 'lineman', c(3, 2), { id: 'O' });
  const s = b.start();
  assert.deepEqual(E.fireballTargets(s, c(3, 2)).map((p) => p.id), ['O', 'H']);
  assert.deepEqual(E.fireballTargets(legacy(s), c(3, 2)).map((p) => p.id), ['H', 'O']);
});
