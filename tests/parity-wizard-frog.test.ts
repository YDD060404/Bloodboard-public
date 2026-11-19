/**
 * Parity audit: Sports-Wizard resource and Frog (Zap!) restoration (gates native_match_wizard_type_and_availability_unmapped,
 * native_wizard_window_and_spell_effects_unreconstructed). Native behaviour only: the native engine models ONE wizard
 * type (Sports-Wizard: Fireball or Zap!); other FFB wizard types / Lightning Bolt are not represented (gap retained).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreFrog, turnIntoFrog, wizardReason } from '../src/engine/wizard';
import { c, Pos } from './helpers';

function star() {
  const P = new Pos();
  const g = P.add('A', 'human', 'blitzer', c(10, 7), { id: 'G', ma: 7, st: 4, ag: 2, pa: 3, av: 10, skills: [{ id: 'block' }, { id: 'dodge' }, { id: 'loner', value: 3 }, { id: 'frenzy', until: 'activation' }] });
  g.star = 'griff';
  g.position = 'Griff Oberwald';
  g.keywords = ['Human', 'Blitzer'];
  g.starUsed = ['game'];
  return { s: P.start(), g };
}

test('Frog: Zap! stores and restores the original profile, keywords, position and Star identity; temporary skills are not resurrected', () => {
  const { g } = star();
  turnIntoFrog(g);
  assert.deepEqual([g.ma, g.st, g.ag, g.pa, g.av, g.position], [5, 1, 2, null, 5, 'Frog']);
  assert.equal(g.star, 'griff', 'the Star identity is kept while a Frog');
  turnIntoFrog(g); // a second Zap! on a Frog keeps the ORIGINAL profile
  assert.equal(restoreFrog(g), true);
  assert.deepEqual([g.ma, g.st, g.ag, g.pa, g.av, g.position], [7, 4, 2, 3, 10, 'Griff Oberwald']);
  assert.deepEqual(g.keywords, ['Human', 'Blitzer']);
  assert.deepEqual(g.skills, [{ id: 'block' }, { id: 'dodge' }, { id: 'loner', value: 3 }]);
  assert.deepEqual(g.starUsed, ['game'], 'usage of the special rule is not reset by the Frog');
  assert.equal(restoreFrog(g), false, 'nothing to restore twice');
});

test('Wizard: no Sports-Wizard → rejected; illegal timing outside the gap between Turns is rejected', () => {
  const { s } = star();
  assert.match(String(wizardReason(s, 'A')), /no Sports-Wizard/);
  // A match with a Wizard is needed for the window; practice positions (no state.match) never open it.
  s.match = undefined;
  assert.notEqual(wizardReason(s, 'A', { spell: 'zap', target: 'G' }), null);
});

test('Wizard (fail-closed spell contract): in an open window only Fireball, Zap! or none; an unmodelled spell (e.g. Lightning Bolt) is rejected', async () => {
  const E = await import('../src/engine/index');
  const t = (id: string, r: string, ind?: Record<string, number>) => {
    const d = E.newTeamDef('tournament', r, `${r} ${id}`, id);
    for (let n = 1; n <= 11; n++) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID[r], 'lineman', n, `${id}-${n}`));
    if (ind) d.inducements = ind;
    return d;
  };
  const r = E.createMatch('tournament', t('h', 'human', { wizard: 1 }), t('o', 'orc'), { rules: 'introductory' }, 7);
  assert.ok(r.ok, r.errors.join());
  let s = r.state as import('../src/engine/index').GameState;
  const step = (input: import('../src/engine/index').ActionInput) => {
    let res = E.execute(s, input);
    for (let g = 0; res.status === 'awaitingDecision' && g < 80; g++) res = E.decide(res.state, { requestId: res.decision!.id, optionId: res.decision!.options[0].id });
    s = res.state;
  };
  for (let i = 0; i < 80 && !(s.phase === 'play' && s.turn.active === 'A' && s.turn.betweenTurns); i++) {
    const m = s.match!;
    if (s.phase === 'pregame') step({ kind: 'pregame' });
    else if (s.phase === 'driveSetup') {
      const tm = (m.setupDone[m.kicking as 'A' | 'B'] ? (m.kicking === 'A' ? 'B' : 'A') : m.kicking) as 'A' | 'B';
      step({ kind: 'setupTeam', team: tm, positions: E.defaultFormation(s, tm) });
    } else if (s.phase === 'kickoff') {
      const k = m.kicking as 'A' | 'B';
      const kicker = s.players.find((q) => q.team === k && q.location === 'pitch' && q.pos && q.pos.x !== (k === 'A' ? 12 : 13))!;
      step({ kind: 'kickoff', kicker: kicker.id, target: c(k === 'A' ? 20 : 5, 7) });
    } else step({ kind: 'endTurn' });
  }
  assert.ok(E.wizardWindowOpen(s), 'the gap between Turns is open');
  assert.deepEqual(E.validateInput(s, { kind: 'wizard', team: 'A', spell: 'none' }), []);
  assert.match(String(wizardReason(s, 'A', { spell: 'lightningBolt' as never })), /Choose Fireball or Zap!/);
  assert.notDeepEqual(E.validateInput(s, { kind: 'wizard', team: 'A', spell: 'lightningBolt' as never }), []);
});

test('Fireball order (FFB b53c682 StepWizard 172-173 + bb2025 SpecialEffect generator): each hit is resolved before the next roll', async () => {
  const E = await import('../src/engine/index');
  const { Pos: P2 } = await import('./helpers');
  const b = new P2();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  b.add('B', 'orc', 'lineman', c(3, 2), { id: 'X' });
  b.add('B', 'orc', 'lineman', c(4, 3), { id: 'Y' });
  b.ball(c(20, 12));
  const s = b.start();
  s.match = { inducements: { A: { wizard: 1 }, B: {} }, kind: 'tournament', half: 1, drive: 1, driveMods: [] } as never;
  s.turn.betweenTurns = true;
  // fireballTargets order: X then Y. Dice 4, 6, 5, 3, 3, 1: X D6 4 hit → X Armour 6+5 (+1) broken → Injury 3+3 Stunned →
  // Y D6 1 misses. Under the previous order (all hit rolls first) 6 would have been Y's hit roll and 5+3 X's Armour.
  const dice = () => new E.ScriptedDice([4, 6, 5, 3, 3, 1, 1, 1]);
  let r = E.execute(s, { kind: 'wizard', team: 'A', spell: 'fireball', square: c(3, 2) }, undefined, dice);
  for (let g = 0; r.status === 'awaitingDecision' && g < 20; g++) r = E.decide(r.state, { requestId: r.decision!.id, optionId: r.decision!.options.find((o) => /keep|no/.test(o.id))?.id ?? r.decision!.options[0].id }, dice);
  const t = r.events.map((e) => e.text).join('\n');
  const iXroll = t.indexOf('Fireball — #');
  const iArmour = t.indexOf('Armour Roll');
  const iSecondRoll = t.indexOf('Fireball — #', iXroll + 1);
  assert.ok(iXroll >= 0 && iArmour > iXroll && iSecondRoll > iArmour, t);
  // 6+5=11 breaks AV 10+ without the Fireball's +1, so FFB InjuryTypeFireball puts the +1 on the Injury Roll instead.
  assert.match(t, /Armour Roll for .*6\+5=11 vs AV 10\+ — armour broken/);
  assert.match(t, /Injury Roll for .*3\+3 \+1 Fireball=7/);
});

test("own-player Zap! (legal, self-harming): no Turnover and the other coach's casting window in the same gap stays open", async () => {
  // Official (p.149): spells are cast at the end of a Turn, before the next one begins — there is no Turn in progress to
  // end, so nothing a spell causes is a Turnover. FFB b53c682 bb2025 StepSpecialEffect publishes END_TURN for a zapped
  // Standing player of the acting team and StepEndInducement then pushes the End Turn sequence while the other team's
  // END_OF_OPPONENT_TURN inducement phase is still stacked (it runs after the Turn switch): recorded divergence.
  const E = await import('../src/engine/index');
  const { Pos: P2 } = await import('./helpers');
  const b = new P2();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  b.add('B', 'orc', 'lineman', c(15, 7), { id: 'B1' });
  b.ball(c(20, 12));
  const s = b.start();
  s.match = { inducements: { A: { wizard: 1 }, B: { wizard: 1 } }, kind: 'tournament', half: 1, drive: 1, driveMods: [] } as never;
  s.turn.betweenTurns = true;
  const before = { active: s.turn.active, turnA: s.teams.A.turn, turnB: s.teams.B.turn };
  assert.deepEqual(E.validateInput(s, { kind: 'wizard', team: 'A', spell: 'zap', target: 'A1' }), [], 'a coach may Zap! their own player');
  const r = E.execute(s, { kind: 'wizard', team: 'A', spell: 'zap', target: 'A1' }, undefined, () => new E.ScriptedDice([6]));
  assert.equal(r.status, 'completed', r.error);
  assert.ok(r.state.players.find((q) => q.id === 'A1')!.frog, 'A1 is a Frog');
  assert.deepEqual({ active: r.state.turn.active, turnA: r.state.teams.A.turn, turnB: r.state.teams.B.turn }, before, 'no Turnover, no Turn change');
  assert.equal(r.state.turn.betweenTurns, true, 'still the same gap between Turns');
  assert.deepEqual(E.validateInput(r.state, { kind: 'wizard', team: 'B', spell: 'zap', target: 'A1' }).filter((x) => !/Frog/.test(x)), [], "the other coach may still cast in this gap");
});
