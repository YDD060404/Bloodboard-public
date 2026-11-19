/**
 * Skills that had no test (coverage audit 2026-11-15): Give and Go (p.128), Two Heads (p.138), Arm Bar (p.123).
 * FFB b53c682 comparison: bb2025/GiveAndGo (canMoveAfterQuickPass, canMoveAfterHandOff) + bb2025 StepEndPassing 172-177
 * (Quick Pass, not a fumble) and StepHandOver 90; common/TwoHeads (DodgeModifier −1 to the target = +1 to the roll);
 * mixed/ArmBar (affectsEitherArmourOrInjuryOnDodge / OnJump: +1 Armour or Injury). Positive and negative cases.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { Pos, c, p, runScripted } from './helpers';

const texts = (r: { events: { text: string }[] }) => r.events.map((e) => e.text).join('\n');
const pass = (to: E.Coord): E.PlayerActionInput => ({ kind: 'playerAction', playerId: 'P', action: 'pass', path: [], passTarget: to });
const more = (to: E.Coord, action: E.ActionType = 'pass'): E.PlayerActionInput => ({ kind: 'playerAction', playerId: 'P', action, path: [{ to, kind: 'step' }] });

function passer(skills: E.SkillRef[], mateAt: E.Coord) {
  const b = new Pos();
  const pl = b.add('A', 'human', 'thrower', c(10, 7), { id: 'P', skills });
  b.add('A', 'human', 'catcher', mateAt, { id: 'C', skills: [{ id: 'catch' }] });
  b.add('B', 'orc', 'lineman', c(20, 2), { id: 'O' });
  b.give(pl);
  return b.start();
}

test('Give and Go: after a completed Quick Pass the passer may keep moving', () => {
  // Quick Pass (2 squares): PA test 6, catch 6.
  const r = runScripted(passer([{ id: 'giveAndGo' }, { id: 'pass' }], c(12, 7)), pass(c(12, 7)), [6, 6]);
  assert.equal(r.status, 'completed', r.error);
  assert.match(texts(r), /Give and Go/);
  assert.deepEqual(E.validateInput(r.state, more(c(9, 7))), []);
});

test('Give and Go negative: not after a Short Pass; without the skill no movement after a Quick Pass', () => {
  const r = runScripted(passer([{ id: 'giveAndGo' }], c(15, 7)), pass(c(15, 7)), [6, 6]);
  assert.equal(r.status, 'completed', r.error);
  assert.ok(E.validateInput(r.state, more(c(9, 7))).length, 'Short Pass: no further movement');
  const q = runScripted(passer([], c(12, 7)), pass(c(12, 7)), [6, 6]);
  assert.ok(E.validateInput(q.state, more(c(9, 7))).length, 'no Give and Go');
});

test('Give and Go: after a Hand-off the player may keep moving; a dropped Hand-off is a Turnover (no movement)', () => {
  const ok = runScripted(passer([{ id: 'giveAndGo' }], c(11, 7)), { kind: 'playerAction', playerId: 'P', action: 'handoff', path: [], handoffTarget: 'C' }, [6]);
  assert.equal(ok.status, 'completed', ok.error);
  assert.deepEqual(E.validateInput(ok.state, more(c(9, 7), 'handoff')), []);
  const bad = runScripted(passer([{ id: 'giveAndGo' }], c(11, 7)), { kind: 'playerAction', playerId: 'P', action: 'handoff', path: [], handoffTarget: 'C' }, [1, 1, 3, 3, 3], (q) => q.options[q.options.length - 1].id);
  assert.equal(bad.status, 'turnover');
});

function dodger(skills: E.SkillRef[]) {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'D', skills });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'M', skills: [] });
  return b.start();
}

test('Two Heads: +1 to Dodge (AG 3+ dodging out of one Tackle Zone into an empty square: 3+ → 2+)', () => {
  const plain = E.dodgeChance(dodger([]), dodger([]).players[0], c(10, 7), c(9, 7));
  const s2 = dodger([{ id: 'twoHeads' }]);
  const th = E.dodgeChance(s2, s2.players[0], c(10, 7), c(9, 7));
  assert.ok(Math.abs(plain - 4 / 6) < 1e-9, String(plain));
  assert.ok(Math.abs(th - 5 / 6) < 1e-9, String(th));
  // Executed: a natural 2 succeeds with Two Heads, fails without.
  const go = (s: E.GameState) => runScripted(s, { kind: 'playerAction', playerId: 'D', action: 'move', path: [{ to: c(9, 7), kind: 'step' }] }, [2, 2, 2, 2, 2], (q) => q.context?.skillModifier ? q.options[0].id : q.options[q.options.length - 1].id);
  assert.equal(go(dodger([{ id: 'twoHeads' }])).status, 'completed');
  assert.equal(go(dodger([])).status, 'turnover');
});

test('Arm Bar: an opponent who Falls Over dodging out of its Tackle Zone suffers +1 to the Armour or Injury Roll', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'D', skills: [] });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'M', skills: [{ id: 'armBar' }] });
  const asked: string[] = [];
  // Dodge 1 fails (no re-roll), Armour 4+4 = 8 vs AV 9 → Arm Bar +1 breaks it; Injury 3+3.
  const r = runScripted(b.start(), { kind: 'playerAction', playerId: 'D', action: 'move', path: [{ to: c(9, 7), kind: 'step' }] }, [1, 4, 4, 3, 3], (q) => {
    asked.push(q.type);
    return q.type === 'armBar' ? 'armour' : q.options[q.options.length - 1].id;
  });
  assert.equal(r.status, 'turnover');
  assert.ok(asked.includes('armBar'), asked.join());
  assert.match(texts(r), /Arm Bar \+1 applied to the Armour Roll/);
  // Negative: without Arm Bar the same dice leave the armour intact.
  const b2 = new Pos();
  b2.add('A', 'human', 'lineman', c(10, 7), { id: 'D', skills: [] });
  b2.add('B', 'orc', 'lineman', c(11, 7), { id: 'M', skills: [] });
  const r2 = runScripted(b2.start(), { kind: 'playerAction', playerId: 'D', action: 'move', path: [{ to: c(9, 7), kind: 'step' }] }, [1, 4, 4, 3, 3], (q) => q.options[q.options.length - 1].id);
  assert.match(texts(r2), /4\+4=8 vs AV 9\+ — armour holds/);
});

test('The defending coach chooses one eligible Arm Bar player and they get any League Casualty credit', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'D', av: 9 });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'M1', extraSkills: [{ id: 'armBar' }] });
  b.add('B', 'orc', 'lineman', c(11, 8), { id: 'M2', extraSkills: [{ id: 'armBar' }] });
  b.ball(c(1, 1));
  const teams = ['A', 'B'].map((id) => {
    const team = E.newTeamDef('league', 'human', id, id);
    for (let n = 1; n <= 11; n++) team.players.push(E.playerFromRoster(E.ROSTER_BY_ID.human, 'lineman', n, `${id}-${n}`));
    return team;
  });
  const match = E.createMatch('league', teams[0], teams[1], { rules: 'introductory' }, 12345).state?.match;
  if (!match) throw new Error('Could not initialize the League match');
  const s = b.start();
  s.match = match;
  const r = runScripted(s, { kind: 'playerAction', playerId: 'D', action: 'move', path: [{ to: c(9, 7), kind: 'step' }] }, [1, 4, 4, 5, 5, 1], (req) => {
    assert.equal(req.type, 'armBar');
    assert.equal(req.team, 'B');
    return req.options.some((o) => o.id === 'player:M2') ? 'player:M2' : 'armour';
  });
  assert.equal(r.status, 'turnover');
  assert.equal(p(r.state, 'D').location, 'cas');
  assert.equal(r.state.match?.spp?.M1, undefined);
  assert.equal(r.state.match?.spp?.M2.casualty, 1);
});
