/**
 * Historical revision 3 Multiple Block + Dauntless follows FFB b53c682 (RollMechanic.getAttackerBaseStrength /
 * getTotalAttackerStrength; DauntlessBehaviour multiple-block modifier, lines 122-148):
 *  - the blocker's base ST is ST −2 with a minimum of 1 BEFORE Dauntless;
 *  - the Dauntless roll uses that reduced ST, and is made only if reduced < target ST and reduced + 6 > target ST;
 *  - a success gives max(reduced, target ST) — the −2 is NOT applied again; the target is not modified.
 * Success: D6 ≥ min(6, target ST − reduced ST + 1) (FFB DiceInterpreter.minimumRollDauntless, follow-up excerpt), which
 * under Multiple Block equals native "D6 + ST must beat the target ST" because no roll is made when reduced + 6 ≤ target.
 * The defender strength used is the target's ST with modifiers (+ multiBlockDefenderModifier 0; ServerUtilBlock).
 * Assists: neither target assists in either Block (bb2025 SkillMechanic.isValidAssist).
 * Native-only evidence; not a historical-replay parity claim.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type PlayerActionInput } from '../src/engine/index';
import { c, Pos, runScripted } from './helpers';

const mb: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1', blockTarget2: 'B2' };
const answer = (req: { type: string; options: Array<{ id: string }> }) =>
  req.type === 'reroll' ? (req.options.some((o) => o.id === 'none') ? 'none' : req.options[req.options.length - 1].id) : req.type === 'followUp' ? 'no' : req.options[0].id;

/** A1 ST 3 (Multiple Block, Dauntless, Block) at (10,7); B1 Big Un (ST 4) at (11,6); B2 Orc Lineman (ST 3) at (11,8); as targets they do not assist each other. */
function base(b1st?: number) {
  const b = new Pos();
  b.s.options.ffbParity = 3;
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 3, skills: [{ id: 'multipleBlock' }, { id: 'dauntless' }, { id: 'block' }] });
  b.add('B', 'orc', 'bigUn', c(11, 6), { id: 'B1', skills: [], ...(b1st ? { st: b1st } : {}) });
  b.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2', skills: [] });
  b.ball(c(1, 1));
  return b.start();
}
const texts = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');

test('Multiple Block + Dauntless: the roll uses the reduced ST (1); success → target ST 4, no second −2', () => {
  // Dauntless rolls first for both targets: B1 D6 4 (4 + 1 > 4: success → ST 4); B2 D6 2 (2 + 1 = 3, not > 3: fails → ST 1).
  // B1: 4 v 4 → 1 die: 3. B2: 1 v 3 → 3 dice, defender chooses: 3,3,3.
  const r = runScripted(base(), mb, [4, 2, 3, 3, 3, 3], answer);
  const t = texts(r);
  assert.match(t, /Dauntless \(D6 \+ ST 1 \(Multiple Block −2\) must beat ST 4\)/, t);
  assert.match(t, /Dauntless \(D6 \+ ST 1 \(Multiple Block −2\) must beat ST 3\)/);
  assert.match(t, /Dauntless: .* counts as ST 4 for this Block/);
  assert.match(t, /Strength 4 vs 4 .* 1 block die/);
  assert.match(t, /Strength 1 vs 3 .* 3 block dice, defender chooses/);
  assert.doesNotMatch(t, /Strength 2 vs 4/, 'not the 0.2.0 order (Dauntless to 4, then −2)');
  assert.doesNotMatch(t, /vs 7 /, 'the target is not +2');
});

test('Multiple Block + Dauntless: a 3 does not reach ST 4 with the reduced ST (it would with the unreduced ST 3)', () => {
  // B1 D6 3: 3 + 1 = 4, not > 4 → fails → ST 1. B2 D6 6: 6 + 1 > 3 → ST 3.
  // B1: 1 v 4 → 3 dice defender: 3,3,3. B2: 3 v 3 → 1 die: 3.
  const r = runScripted(base(), mb, [3, 6, 3, 3, 3, 3], answer);
  const t = texts(r);
  assert.match(t, /Strength 1 vs 4 .* 3 block dice, defender chooses/, t);
  assert.match(t, /Strength 3 vs 3 .* 1 block die/);
});

test('Multiple Block + Dauntless: no roll when even a 6 cannot succeed (reduced 1 + 6 = 7, not > ST 7)', () => {
  // B1 ST 7: no Dauntless roll. B2 (ST 3) still rolls: D6 6 → ST 3. B1: 1 v 7 → 3 dice: 3,3,3. B2: 3 v 3 → 1 die: 3.
  const r = runScripted(base(7), mb, [6, 3, 3, 3, 3], answer);
  const t = texts(r);
  assert.doesNotMatch(t, /must beat ST 7/, t);
  assert.match(t, /must beat ST 3/);
  assert.match(t, /Strength 1 vs 7 .* 3 block dice, defender chooses/);
});

test('Dauntless control: a single Block uses the unreduced ST (D6 + ST 3 must beat ST 4) and is unchanged', () => {
  // D6 2: 2 + 3 > 4 → ST 4. 4 v 4+1 (B2 assists) = 5 → 2 dice defender: 3,3.
  const r = runScripted(base(), { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' }, [2, 3, 3], answer);
  const t = texts(r);
  assert.match(t, /Dauntless \(D6 \+ ST 3 must beat ST 4\)/, t);
  assert.match(t, /Strength 4 vs 5 /);
});

test('Multiple Block + Cheering Fans: only the FIRST target\'s Block gets the extra assist (FFB b53c682)', () => {
  // Source: StepApplyKickoffResult.handleCheeringFans (477-517) grants it via setTeamIdsAdditionalAssist; RollMechanic
  // getTotalAttackerStrength (585-599) adds getAdditionalAssist; StepBlockRollMultiple (223-236) counts each target's dice
  // in turn and calls removeAdditionalAssist after the first. Inference: the first BlockRoll is the declared blockTarget
  // (how state.blockRolls is ordered from the targets was not supplied).
  const b = new Pos();
  b.s.options.ffbParity = 3;
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 5, skills: [{ id: 'multipleBlock' }, { id: 'block' }] });
  b.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1', skills: [] });
  b.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2', skills: [] });
  b.ball(c(1, 1));
  const s = b.start();
  s.match = { cheering: [{ team: 'A', turn: s.teams.A.turn, used: false }] } as never;
  // B1: 5−2 = 3 +1 Cheering v 3 → 2 dice, attacker chooses: 3,3. B2: 3 v 3 → 1 die: 3.
  const r = runScripted(s, mb, [3, 3, 3], answer);
  const t = texts(r);
  assert.match(t, /blocks #\d+ Orc Lineman in L7 \(Multiple Block\)\.\nStrength 4 vs 3 .*Cheering Fans/, t);
  assert.equal((t.match(/Strength 4 vs 3 /g) ?? []).length, 1);
  assert.match(t, /Strength 3 vs 3 .* 1 block die/);
  assert.equal((s.match as { cheering: { used: boolean }[] }).cheering[0].used, false, 'input state untouched');
  assert.equal((r.state.match as unknown as { cheering: { used: boolean }[] }).cheering[0].used, true, 'consumed');
});

test('Cheering Fans control: a single Block still receives the extra assist', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 3, skills: [{ id: 'block' }] });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', skills: [] });
  b.ball(c(1, 1));
  const s = b.start();
  s.match = { cheering: [{ team: 'A', turn: s.teams.A.turn, used: false }] } as never;
  const r = runScripted(s, { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' }, [3, 3], answer);
  assert.match(texts(r), /Strength 4 vs 3 .* 2 block dice, attacker chooses/);
});

test('Multiple Block order (FFB b53c682 StepMultipleBlockFork 90-98): Dauntless for both targets before any Trickster', () => {
  const b = new Pos();
  b.s.options.ffbParity = 3;
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 3, skills: [{ id: 'multipleBlock' }, { id: 'dauntless' }, { id: 'block' }] });
  b.add('B', 'orc', 'bigUn', c(11, 6), { id: 'B1', skills: [{ id: 'trickster' }] });
  b.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2', skills: [] });
  b.ball(c(1, 1));
  const s = b.start();
  const asked: string[] = [];
  // Dauntless B1 D6 6 → ST 4, B2 D6 6 → ST 3; then Trickster: B1 moves to (9,7) (still next to A1). Then 1 die each: 3, 3.
  const r = runScripted(s, mb, [6, 6, 3, 3], (req) => {
    asked.push(req.type);
    return req.type === 'trickster' ? (req.options.find((o) => o.id === '9,7')?.id ?? req.options[0].id) : answer(req);
  });
  const t = texts(r);
  const iDaunt2 = t.indexOf('must beat ST 3');
  const iTrick = t.indexOf('uses Trickster');
  assert.ok(iDaunt2 >= 0 && iTrick >= 0, t);
  assert.ok(iDaunt2 < iTrick, 'both Dauntless rolls come before Trickster');
  assert.ok(asked.includes('trickster'));
});

test('single-Block Dauntless with a gap of 6+ is not rolled (FFB b53c682 mixed/DauntlessBehaviour 59)', () => {
  // DauntlessBehaviour (BB2020/BB2025) rolls only if ST < target ST && ST + 6 > target ST; with a gap of 6 or more there
  // is no roll (natively one was rolled that could never succeed). Same as Multiple Block's requiresRoll.
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 1, skills: [{ id: 'dauntless' }, { id: 'block' }] });
  b.add('B', 'orc', 'bigUn', c(11, 7), { id: 'B1', st: 7, skills: [] });
  b.ball(c(1, 1));
  const s = b.start();
  const r = runScripted(s, { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' }, [3, 3, 3], answer);
  const t = texts(r);
  assert.doesNotMatch(t, /Dauntless/, t);
  assert.match(t, /Strength 1 vs 7 .* 3 block dice, defender chooses/);
});
