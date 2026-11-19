/**
 * Sports-Wizard target contract against FFB b53c682 (follow-up 3 excerpts):
 *  - bb2025 WizardLogicModule (client) 107-130: Zap! — any RosterPlayer at the square (either team, any state);
 *    Fireball — valid only if the square or an adjacent one holds a player with a state (either team).
 *  - bb2025 StepWizard 138-174: one use spent per cast; Zap! affects the player at the square; Fireball affects every
 *    player with a state in the 3 × 3 area; a cancel (no spell) spends nothing.
 * The client check is the only Fireball target check shown (the server spends regardless); native validation adopts it
 * as the input contract. Native-only evidence; not historical-replay parity.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as E from '../src/engine/index';
import { fireballTargets, restoreFrog, turnIntoFrog, wizardReason } from '../src/engine/wizard';
import { c } from './helpers';

function openWindow() {
  const t = (id: string, r: string, ind?: Record<string, number>) => {
    const d = E.newTeamDef('tournament', r, `${r} ${id}`, id);
    for (let n = 1; n <= 11; n++) d.players.push(E.playerFromRoster(E.ROSTER_BY_ID[r], 'lineman', n, `${id}-${n}`));
    if (ind) d.inducements = ind;
    return d;
  };
  const r = E.createMatch('tournament', t('h', 'human', { wizard: 1 }), t('o', 'orc'), { rules: 'introductory' }, 7);
  assert.ok(r.ok, r.errors.join());
  let s = r.state as E.GameState;
  const step = (input: E.ActionInput) => {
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
  assert.ok(E.wizardWindowOpen(s));
  // Clear a 5 × 5 area around (3,2) for the tests below.
  for (const q of s.players) if (q.pos && Math.abs(q.pos.x - 3) <= 2 && Math.abs(q.pos.y - 2) <= 2) (q.location = 'reserves'), (q.pos = null);
  if (s.ball.kind === 'ground' && Math.abs(s.ball.pos.x - 3) <= 2 && Math.abs(s.ball.pos.y - 2) <= 2) s.ball = { kind: 'ground', pos: c(20, 12) };
  return s;
}
const put = (s: E.GameState, team: 'A' | 'B', x: number, y: number, stance: 'standing' | 'prone' | 'stunned' = 'standing') => {
  const q = s.players.find((p) => p.team === team && (p.location === 'reserves' || (p.location === 'pitch' && !!p.pos && (Math.abs(p.pos.x - 3) > 2 || Math.abs(p.pos.y - 2) > 2))) && (!s.ball || s.ball.kind !== 'held' || s.ball.playerId !== p.id))!;
  q.location = 'pitch';
  q.pos = { x, y };
  q.stance = stance;
  return q;
};
const fb = (x: number, y: number): E.ActionInput => ({ kind: 'wizard', team: 'A', spell: 'fireball', square: c(x, y) });

test('Fireball: a target whose 3 × 3 area holds nobody is refused (and nothing is spent)', () => {
  const s = openWindow();
  assert.equal(fireballTargets(s, c(3, 2)).length, 0);
  assert.match(String(wizardReason(s, 'A', { spell: 'fireball', square: c(3, 2) })), /must hold a player/);
  assert.notDeepEqual(E.validateInput(s, fb(3, 2)), []);
  assert.equal(E.induceLeft(s, 'A', 'wizard'), 1);
});

test('Fireball controls: a player only in an ADJACENT square, an own player only, or a Prone player only — all valid', () => {
  const s1 = openWindow();
  put(s1, 'B', 4, 3);
  assert.deepEqual(E.validateInput(s1, fb(3, 2)), [], 'adjacent opponent');
  const s2 = openWindow();
  put(s2, 'A', 3, 2);
  assert.deepEqual(E.validateInput(s2, fb(3, 2)), [], 'own player (FFB only warns: affectsOwnPlayer)');
  const s3 = openWindow();
  put(s3, 'B', 2, 1, 'prone');
  assert.deepEqual(E.validateInput(s3, fb(3, 2)), [], 'Prone player (has a state)');
});

test('Zap! controls: own or opposing player, Standing, Prone or Stunned — all valid; an empty square/unknown id is refused', () => {
  for (const [team, stance] of [['A', 'standing'], ['B', 'prone'], ['B', 'stunned']] as const) {
    const s = openWindow();
    const q = put(s, team, 3, 2, stance);
    assert.deepEqual(E.validateInput(s, { kind: 'wizard', team: 'A', spell: 'zap', target: q.id }), [], `${team} ${stance}`);
  }
  const s = openWindow();
  assert.notDeepEqual(E.validateInput(s, { kind: 'wizard', team: 'A', spell: 'zap', target: 'nobody' }), []);
});

test('Wizard cancel (spell none) spends nothing; a cast spends one use (StepWizard 132-148)', () => {
  const s = openWindow();
  put(s, 'B', 3, 2);
  let res = E.execute(s, { kind: 'wizard', team: 'A', spell: 'none' });
  assert.notEqual(res.status, 'illegal', res.error);
  assert.equal(E.induceLeft(res.state, 'A', 'wizard'), 1);
  res = E.execute(res.state, fb(3, 2));
  for (let g = 0; res.status === 'awaitingDecision' && g < 20; g++) res = E.decide(res.state, { requestId: res.decision!.id, optionId: res.decision!.options[0].id });
  assert.notEqual(res.status, 'illegal', res.error);
  assert.equal(E.induceLeft(res.state, 'A', 'wizard'), 0);
});

test('Wizard at the end of the last Turn of a half (halfOver): open — FFB b53c682 follow-up 4', () => {
  // StepEndFeeding 97-112 dispatches END_OF_OWN_TURN / END_OF_OPPONENT_TURN for any ending REGULAR Turn; StepInitInducement
  // (122, 157-159) offers SPELL there unless checkTouchdown (UtilServerSteps 96-114); checkEndOfHalf is not consulted.
  const s = openWindow();
  put(s, 'B', 3, 2);
  s.phase = 'halfOver';
  assert.equal(E.wizardWindowOpen(s), true);
  assert.deepEqual(E.validateInput(s, fb(3, 2)), []);
});

// FFB b53c682 follow-up 5: StepStack.push (35-45) / pop (47-53); StepEndFeeding (92, 104-112) pushes END_OF_OPPONENT_TURN,
// END_OF_OWN_TURN, PICK_ME_UP → they run PICK_ME_UP, END_OF_OWN_TURN (team whose Turn ended), END_OF_OPPONENT_TURN.
// Inducement generator (29-40): INIT_INDUCEMENT … END_INDUCEMENT. StepEndInducement (102, 115-116) pushes the EndTurn
// sequence (… END_TURN) when checkTouchdown is true — so StepEndTurn's ball clearing (382-383) comes AFTER the
// END_OF_OWN_TURN StepInitInducement, whose checkTouchdown (122) is still true: no SPELL for that team.
function touchdownState(scorer: 'A' | 'B', turnOf: 'A' | 'B') {
  const s = openWindow();
  put(s, 'B', 3, 2);
  s.match!.inducements = { A: { wizard: 1 }, B: { wizard: 1 } } as never;
  s.phase = 'touchdown';
  s.turn.active = turnOf;
  s.touchdown = { team: scorer, playerId: s.players.find((q) => q.team === scorer)!.id, duringTeamTurn: turnOf };
  return s;
}
const fbBy = (team: 'A' | 'B'): E.ActionInput => ({ kind: 'wizard', team, spell: 'fireball', square: c(3, 2) });

test('Wizard after a Touchdown: the team whose Turn just ended (and scored) cannot cast', () => {
  const s = touchdownState('A', 'A');
  assert.match(String(E.wizardReason(s, 'A')), /team whose Turn just ended cannot cast/);
  assert.notDeepEqual(E.validateInput(s, fbBy('A')), []);
});

test('Wizard after an off-Turn Touchdown: the team whose Turn ended cannot cast even though the OTHER team scored', () => {
  const s = touchdownState('B', 'A');
  assert.match(String(E.wizardReason(s, 'A')), /team whose Turn just ended cannot cast/);
});

test('Wizard after a Touchdown: the OTHER team cannot cast either before the next kick-off (FFB b53c682 follow-up 6)', () => {
  // Its END_OF_OPPONENT_TURN sequence (StepEndFeeding 104-106) lies below the EndTurn sequence pushed by the acting team's
  // StepEndInducement (115-116); StepEndTurn then pushes the whole Kick-off (394; Kickoff 24-62) on top; StepExecutor runs the
  // top of the stack (99-102, 165-173) and its gotos stop at labels inside the Kick-off (130-144); StepEndKickoff pushes more on
  // top (57-61). The phase therefore cannot run in the post-touchdown / pre-kick-off interval (native 'touchdown' phase).
  // Previously pinned OPEN as "may still cast natively" (199b601 / f74bfc1) — that expectation is replaced.
  for (const [scorer, turnOf] of [['A', 'A'], ['B', 'A'], ['B', 'B']] as const) {
    const s = touchdownState(scorer, turnOf);
    const otherTeam = turnOf === 'A' ? 'B' : 'A';
    if (otherTeam === 'B') put(s, 'A', 4, 3);
    assert.match(String(E.wizardReason(s, otherTeam)), /before the next kick-off/, `${scorer}/${turnOf}`);
    assert.notDeepEqual(E.validateInput(s, fbBy(otherTeam)), []);
  }
});

test('Wizard controls: the end of an ordinary Turn and the end of a half stay open for the team whose Turn ended', () => {
  const s = openWindow(); // A to act after B's Turn: B's Turn ended
  put(s, 'B', 3, 2);
  s.match!.inducements = { A: { wizard: 1 }, B: { wizard: 1 } } as never;
  assert.equal(E.wizardReason(s, 'B'), null, 'ordinary Turn end: the team whose Turn ended');
  assert.equal(E.wizardReason(s, 'A'), null, 'ordinary Turn end: the other team');
  s.phase = 'halfOver';
  assert.equal(E.wizardReason(s, 'B'), null, 'half end');
  assert.equal(E.wizardReason(s, 'A'), null, 'half end');
});

test('Zap!: a player who is already a Frog is not a valid target (FFB b53c682: RosterPlayer only; ZappedPlayer is not one)', () => {
  const s = openWindow();
  const q = put(s, 'B', 3, 2);
  turnIntoFrog(q);
  assert.match(String(wizardReason(s, 'A', { spell: 'zap', target: q.id })), /already a Frog/);
  assert.notDeepEqual(E.validateInput(s, { kind: 'wizard', team: 'A', spell: 'zap', target: q.id }), []);
  // Controls: the same player before the Zap! is valid; a Fireball still covers a Frog (any player with a state).
  restoreFrog(q);
  assert.equal(wizardReason(s, 'A', { spell: 'zap', target: q.id }), null);
  turnIntoFrog(q);
  assert.ok(fireballTargets(s, c(3, 2)).some((p) => p.id === q.id));
  assert.deepEqual(E.validateInput(s, fb(3, 2)), []);
});
