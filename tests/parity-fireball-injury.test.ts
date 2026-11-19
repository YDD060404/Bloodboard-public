/**
 * Fireball Armour / Injury modifier as FFB b53c682 resolves it (ffb-server injury/injuryType/InjuryTypeFireball.java,
 * ffb-common factory/bb2025 ArmorModifiers 46 / InjuryModifiers 16, skill/mixed/IronHardSkin.java):
 *  - the Armour Roll is made without the +1; only if it holds is the +1 (SpecialEffectArmourModifier "Fireball") added;
 *  - the Injury Roll gets the +1 only when no Fireball armour modifier was added — so the +1 is used once;
 *  - Iron Hard Skin (bb2025: ignoresArmourModifiersFromSpecialEffects) replaces the armour +1 by its own 0 modifier.
 * Before: native always added +1 to the Armour Roll only (also against Iron Hard Skin) and never to the Injury Roll.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { Pos, c } from './helpers';

/** A single Orc Lineman (AV 10+) in the Fireball, Prone (so only the Armour/Injury Rolls follow the hit roll). */
function cast(faces: number[], extra: E.SkillRef[] = []): string {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(15, 7), { id: 'A1' });
  b.add('B', 'orc', 'lineman', c(3, 2), { id: 'X', stance: 'prone', extraSkills: extra });
  b.ball(c(20, 12));
  const s = b.start();
  s.match = { inducements: { A: { wizard: 1 }, B: {} }, kind: 'tournament', half: 1, drive: 1, driveMods: [] } as never;
  s.turn.betweenTurns = true;
  const dice = () => new E.ScriptedDice([...faces, 1, 1, 1, 1]);
  let r = E.execute(s, { kind: 'wizard', team: 'A', spell: 'fireball', square: c(3, 2) }, undefined, dice);
  for (let g = 0; r.status === 'awaitingDecision' && g < 20; g++) r = E.decide(r.state, { requestId: r.decision!.id, optionId: r.decision!.options[r.decision!.options.length - 1].id }, dice);
  assert.notEqual(r.status, 'illegal', r.error);
  return r.events.map((e) => e.text).join('\n');
}

test('armour broken without the +1 → the +1 goes to the Injury Roll (6+4=10 vs AV 10+, injury 4+3+1 = 8 KO)', () => {
  const t = cast([4, 6, 4, 4, 3]);
  assert.match(t, /Armour Roll for .*6\+4=10 vs AV 10\+ — armour broken/);
  assert.match(t, /Injury Roll for .*4\+3 \+1 Fireball=8.*Knocked-out/);
});

test('armour holds without it → +1 on the Armour Roll; the Injury Roll then has no +1 (5+4+1 = 10 broken; injury 4+3 = 7 Stunned)', () => {
  const t = cast([4, 5, 4, 4, 3]);
  assert.match(t, /Armour Roll for .*5\+4=9 \+1 Fireball vs AV 10\+ — armour broken/);
  assert.match(t, /Injury Roll for .*4\+3=7.*Stunned/);
  assert.doesNotMatch(t, /Injury Roll for .*\+1 Fireball/);
});

test('control: armour holds even with the +1 → no Injury Roll (2+2+1 = 5)', () => {
  const t = cast([4, 2, 2]);
  assert.match(t, /Armour Roll for .*2\+2=4 \+1 Fireball vs AV 10\+ — armour holds/);
  assert.doesNotMatch(t, /Injury Roll/);
});

test('Iron Hard Skin ignores the Fireball armour modifier (5+4 = 9 holds); a natural break still gets +1 on the Injury Roll', () => {
  const ihs = [{ id: 'ironHardSkin' }] as E.SkillRef[];
  const held = cast([4, 5, 4], ihs);
  assert.match(held, /Armour Roll for .*5\+4=9 vs AV 10\+ — armour holds/);
  const broke = cast([4, 6, 4, 4, 3], ihs);
  assert.match(broke, /Armour Roll for .*6\+4=10 vs AV 10\+ — armour broken/);
  assert.match(broke, /Injury Roll for .*4\+3 \+1 Fireball=8/);
});

test('target order = FFB findAdjacentCoordinates (rows y−1..y+1, then x), not team / shirt number', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(15, 7), { id: 'A1' });
  b.add('A', 'human', 'lineman', c(4, 3), { id: 'H' });
  b.add('B', 'orc', 'lineman', c(3, 2), { id: 'O' });
  b.ball(c(20, 12));
  const s = b.start();
  s.match = { inducements: { A: { wizard: 1 }, B: {} }, kind: 'tournament', half: 1, drive: 1, driveMods: [] } as never;
  s.turn.betweenTurns = true;
  assert.deepEqual(E.fireballTargets(s, c(3, 2)).map((p) => p.id), ['O', 'H']);
  const dice = () => new E.ScriptedDice([1, 1, 1, 1]);
  const r = E.execute(s, { kind: 'wizard', team: 'A', spell: 'fireball', square: c(3, 2) }, undefined, dice);
  const rolls = r.events.map((e) => e.text).filter((x) => x.startsWith('Fireball — '));
  assert.match(rolls[0], /Orc/);
  assert.match(rolls[1], /Human/);
});
