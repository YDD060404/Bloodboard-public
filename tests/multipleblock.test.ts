/**
 * V4: Multiple Block (p.132) — with a Block Action, Block two different
 * opponents the player Marks at the same time, no Follow-up. Strength: the blocker is
 * ST −2 (minimum 1) for both Blocks. Legacy fixtures exercise FFB b53c682 dice pools,
 * with both targets excluded from assists. The official FAQ test covers the current assist rule.
 *
 * Block dice: 1 Player Down, 2 Both Down, 3-4 Push, 5 Stumble, 6 POW.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planAction, validateInput, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted, type Chooser } from './helpers';

const mb = (id: string, t1: string, t2?: string, action: 'block' | 'blitz' = 'block'): PlayerActionInput => ({ kind: 'playerAction', playerId: id, action, path: [], blockTarget: t1, ...(t2 ? { blockTarget2: t2 } : {}), ...(action === 'blitz' ? { blitzTarget: t1 } : {}) });
const texts = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');
const asked: string[] = [];
const answer =
  (map: Record<string, string>): Chooser =>
  (req) => {
    asked.push(req.type);
    return map[req.type] ?? req.options[0].id;
  };

/** A1 (Human Blitzer made ST 5, + Multiple Block) at (10,7); B1 Orc Lineman (11,6); B2 Goblin (11,8) — both Mark A1. */
function base(opts: { block?: boolean; mb?: boolean } = {}) {
  const b = new Pos({ rerollsA: 0 });
  b.s.options.ffbParity = 3;
  const skills = opts.block === false ? [{ id: 'multipleBlock' }] : [{ id: 'block' }, { id: 'tackle' }, { id: 'multipleBlock' }];
  b.add('A', 'human', 'blitzer', c(10, 7), { id: 'A1', st: 5, skills: opts.mb === false ? skills.filter((x) => x.id !== 'multipleBlock') : skills });
  b.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1' });
  b.add('B', 'orc', 'goblin', c(11, 8), { id: 'B2' });
  b.ball(c(1, 1));
  return b;
}

test('Multiple Block: blocker ST −2 for both Blocks, the other target gives no assist, no Follow-up; both targets go down', () => {
  const s = base().start();
  asked.length = 0;
  // Both pools first: B1 ST 5−2 = 3 v 3 (B2 is a target: no assist) → 1 die: 6 POW; B2 (Goblin ST 2) v 3 → 2 dice,
  // attacker chooses: 6,6 POW. Then evaluation in order: B1 pushed, armour 2+2; B2 pushed, armour 2+2.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [6, 6, 6, 2, 2, 2, 2], answer({}));
  assert.equal(r.status, 'completed', r.error);
  const t = texts(r);
  assert.match(t, /Multiple Block on .* and .* \(ST −2 for both Blocks\)/);
  assert.match(t, /Strength 3 vs 3 \(0 offensive \/ 0 defensive assists\) → 1 block die/);
  assert.match(t, /Strength 3 vs 2 \(0 offensive \/ 0 defensive assists\) → 2 block dice, attacker chooses/);
  assert.match(t, /Multiple Block: no Follow-up/);
  assert.ok(!asked.includes('followUp'));
  assert.equal(p(r.state, 'B1').stance, 'prone');
  assert.equal(p(r.state, 'B2').stance, 'prone');
  assert.deepEqual(p(r.state, 'A1').pos, c(10, 7), 'the blocker stays put');
  assert.equal(r.state.turn.active, 'A');
});

test('Multiple Block assists control: a team-mate of the targets that is NOT a target still assists both', () => {
  const b = base();
  b.add('B', 'orc', 'lineman', c(9, 6), { id: 'B3' });
  const s = b.start();
  // B3 Marks A1 and is free: +1 to both. B1: 3 v 3+1 = 4 → 2 dice, defender: 3,3. B2: 3 v 2+1 = 3 → 1 die: 3.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [3, 3, 3], answer({}));
  const t = texts(r);
  assert.match(t, /Strength 3 vs 4 \(0 offensive \/ 1 defensive assists?\) → 2 block dice, defender chooses/, t);
  assert.match(t, /Strength 3 vs 3 \(0 offensive \/ 1 defensive assists?\) → 1 block die/);
});

test('official FAQ p.132: each other Multiple Block target provides its normal defensive assist', () => {
  const s = base().start();
  s.options.ffbParity = 4;
  const result = runScripted(s, mb('A1', 'B1', 'B2'), [3, 3, 3], answer({}));
  assert.equal(result.status, 'completed', result.error);
  const log = texts(result);
  assert.match(log, /Strength 3 vs 4 \(0 offensive \/ 1 defensive assists?\) → 2 block dice, defender chooses/);
  assert.match(log, /Strength 3 vs 3 \(0 offensive \/ 1 defensive assists?\) → 1 block die/);
});

test('Multiple Block: the attacker falls in the first Block → the second result (already rolled) is still applied (FFB b53c682), Turnover', () => {
  const s = base({ block: false }).start();
  // Pools: B1 1 die 1 (Player Down); B2 2 dice 6,6 (POW chosen). Evaluation: A1 Knocked Down (armour 2+2) → Turnover;
  // B2's POW is applied too: pushed and Knocked Down (armour 2+2). FFB bb2025 StepBlockRollMultiple pushes both
  // evaluation sequences and nothing stops the second when the blocker fell.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [1, 6, 6, 2, 2, 2, 2, 2, 2], answer({}));
  assert.equal(p(r.state, 'A1').stance, 'prone');
  assert.equal(p(r.state, 'B2').stance, 'prone', 'the second POW knocks the Goblin down');
  assert.notDeepEqual(p(r.state, 'B2').pos, c(11, 8), 'and pushes it');
  assert.equal(p(r.state, 'B1').stance, 'standing');
  assert.doesNotMatch(texts(r), /is not applied/);
  assert.match(texts(r), /Block dice: POW! \/ POW!/, 'the second pool was rolled before the first Block was evaluated');
  assert.notEqual(r.state.turn.active, 'A', 'Turnover');
});

test('Multiple Block: a Both Down that floors the attacker; the second target\'s POW still applies', () => {
  const s = base({ block: false }).start();
  // Pools: B1 1 die 2 (Both Down); B2 2 dice 6,6. Evaluation: A1 and B1 go down (armour 2+2, 2+2); B2 POW: down (2+2).
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [2, 6, 6, 2, 2, 2, 2, 2, 2, 2, 2], answer({}));
  assert.equal(p(r.state, 'A1').stance, 'prone');
  assert.equal(p(r.state, 'B1').stance, 'prone');
  assert.equal(p(r.state, 'B2').stance, 'prone');
});

test('Multiple Block: a second Player Down against a blocker already down → another Armour Roll (FFB StepBlockChoice SKULL + StepDropFallingPlayers)', () => {
  const s = base({ block: false }).start();
  // Pools: B1 1 die 1 (Player Down); B2 2 dice 1,1 (Player Down). A1: Armour 2+2 holds, then Armour again 2+2.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [1, 1, 1, 2, 2, 2, 2, 2, 2], answer({}));
  const armour = texts(r).split('\n').filter((l) => /Armour Roll for .*A1|Armour Roll for #/.test(l) && l.includes(p(r.state, 'A1').name));
  assert.equal(armour.length, 2, texts(r));
  assert.match(texts(r), /already down: the Player Down result knocks them down again/);
});

test('Multiple Block control: when the attacker stays Standing after the first Block the second one is made', () => {
  const s = base({ block: false }).start();
  // B1: 1 die 3 → Push (no Follow-up). B2: 2 dice, attacker chooses: 3,3 → Push.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [3, 3, 3], answer({}));
  assert.equal(p(r.state, 'A1').stance, 'standing');
  assert.notDeepEqual(p(r.state, 'B2').pos, c(11, 8), 'the Goblin was pushed by the second Block');
  assert.equal(r.state.turn.active, 'A');
});

test('Multiple Block: −2 goes to the blocker, the targets are unmodified (ST 3 blocker: 1 v 3 → 3 dice, not 3 v 5 → 2 dice)', () => {
  const s = base().start();
  p(s, 'A1').st = 3;
  // B1: 3−2 = 1 v 3 → 3 dice, defender chooses: 3,3,3 Push. B2: 1 v 2 → 2 dice, defender chooses: 3,3 Push.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [3, 3, 3, 3, 3], answer({}));
  const t = texts(r);
  assert.match(t, /Strength 1 vs 3 .* 3 block dice, defender chooses/);
  assert.match(t, /Strength 1 vs 2 .* 2 block dice, defender chooses/);
  assert.doesNotMatch(t, /Strength 3 vs 5/);
});

test('Multiple Block: the −2 is clamped to a minimum of ST 1 (ST 2 blocker v ST 1: 1 v 1 → 1 die, not 0 v 1 → 3 dice)', () => {
  const s = base().start();
  p(s, 'A1').st = 2;
  p(s, 'B1').st = 1;
  p(s, 'B2').st = 1;
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [3, 3], answer({}));
  const t = texts(r);
  assert.match(t, /Strength 1 vs 1 .* 1 block die/);
  assert.doesNotMatch(t, /Strength 0 vs/);
});

test('Multiple Block control: a single Block by the same player is not reduced and B2 does assist (ST 5 v 3+1 → 2 dice, attacker chooses)', () => {
  const s = base().start();
  const r = runScripted(s, { kind: 'playerAction', playerId: 'A1', action: 'block', path: [], blockTarget: 'B1' }, [3, 3], answer({}));
  assert.match(texts(r), /Strength 5 vs 4 \(0 offensive \/ 1 defensive assists?\) .* 2 block dice, attacker chooses/);
});

test('Multiple Block order (FFB b53c682 StepBlockRollMultiple): both pools are rolled and chosen before the first Block is evaluated', () => {
  const s = base().start();
  // New order: B1 1 die 6 (POW), B2 2 dice 3,3 (Push); then B1 evaluated: armour 2+2; then B2 pushed (standing).
  // The previous order (B1 rolled AND evaluated first) reads 3,3 as B1's armour and 2,2 as B2's pool → Both Down: B2 down.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [6, 3, 3, 2, 2], answer({}));
  const t = texts(r);
  assert.equal(p(r.state, 'B1').stance, 'prone');
  assert.equal(p(r.state, 'B2').stance, 'standing', t);
  assert.notDeepEqual(p(r.state, 'B2').pos, c(11, 8), 'B2 pushed');
  assert.ok(t.indexOf('Block dice: Push Back / Push Back') < t.indexOf('Armour'), 'the second pool precedes the first Armour Roll');
});

test('Multiple Block: legality — needs the Skill, two different targets, a Block Action (not a Blitz)', () => {
  const s0 = base({ mb: false }).start();
  assert.match(validateInput(s0, mb('A1', 'B1', 'B2')).join(), /Only a player with Multiple Block/);
  const s = base().start();
  assert.match(validateInput(s, mb('A1', 'B1', 'B1')).join(), /two different targets/);
  assert.match(validateInput(s, mb('A1', 'B1', 'B2', 'blitz')).join(), /not a Blitz/);
  assert.deepEqual(validateInput(s, mb('A1', 'B1', 'B2')), []);
});

test('Multiple Block: the preview gives the odds for both targets', () => {
  const s = base().start();
  const plan = planAction(s, mb('A1', 'B1', 'B2'));
  assert.ok(plan.ok, plan.errors.join());
  const o = plan.withoutTeamRerolls!;
  assert.ok(o.explored > 0.99);
  assert.ok(o.pTargetDown > 0 && o.pTargetDown < 1);
  assert.ok(o.pTarget2Down > 0 && o.pTarget2Down < 1);
  // Second Block 3 v 2 (no assist from the other target): 2 dice, attacker chooses; the Goblin goes down on POW, Stumble
  // (Tackle) or Both Down: 1 − (1/2)² = 3/4 — whether or not A1 fell in the first Block (FFB b53c682 evaluates both).
  assert.ok(Math.abs(o.pTarget2Down - 0.75) < 1e-6, String(o.pTarget2Down));
});

test('Multiple Block + Frenzy: no Follow-up and no Frenzy second Block (FFB b53c682 bb2025 StepFollowup / StepEndBlocking 272)', () => {
  const b = new Pos({ rerollsA: 0 });
  b.add('A', 'human', 'blitzer', c(10, 7), { id: 'A1', st: 5, skills: [{ id: 'block' }, { id: 'frenzy' }, { id: 'multipleBlock' }] });
  b.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1' });
  b.add('B', 'orc', 'goblin', c(11, 8), { id: 'B2' });
  b.ball(c(1, 1));
  const s = b.start();
  // B1: 1 die 3 → Push; B2: 2 dice 3,3 → Push. Frenzy would force a Follow-up and a second Block on a normal Block.
  const r = runScripted(s, mb('A1', 'B1', 'B2'), [3, 3, 3, 4, 4, 4, 4], answer({}));
  assert.equal(r.status, 'completed', r.error);
  assert.deepEqual(p(r.state, 'A1').pos, c(10, 7), 'no Follow-up');
  assert.equal((texts(r).match(/Block dice:/g) ?? []).length, 2, 'exactly the two Multiple Block pools, no Frenzy Block');
});
