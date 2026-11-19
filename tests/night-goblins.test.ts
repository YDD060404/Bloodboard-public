import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionOptions, canActivateSquig, createMatch, jumpOptions, nightGoblins1150, parseSaveFile, planAction, ROSTER_BY_ID, teamCost, teamSkillPoints, toSaveFile, validateState, validateTeamDef } from '../src/engine/index';
import type { PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

test('the six Night Goblins profiles, skill access and team options match the supplied roster photo', () => {
  const roster = ROSTER_BY_ID.nightGoblins;
  assert.equal(roster.rerollCost, 70000);
  assert.equal(roster.apothecary, true);
  assert.deepEqual(roster.leagues, ['Underworld Challenge']);
  assert.deepEqual(roster.specialRules, ['Bribery and Corruption']);
  assert.deepEqual(roster.positions.map((position) => ({
    name: position.name,
    qty: position.qty,
    keywords: position.keywords,
    stats: [position.ma, position.st, position.ag, position.pa, position.av],
    cost: position.cost,
    skills: position.skills,
    access: [position.primary.join(''), position.secondary.join('')],
  })), [
    { name: 'Night Goblin Lineman', qty: '0-16', keywords: ['Goblin', 'Lineman'], stats: [6, 2, 3, 4, 8], cost: 45000,
      skills: ['dodge', 'rightStuff', 'shadowing', 'stunty', 'taunt'].map((id) => ({ id })), access: ['AD', 'GPS'] },
    { name: 'Squig Herder', qty: '0-2', keywords: ['Goblin', 'Special'], stats: [6, 2, 3, 5, 8], cost: 55000,
      skills: ['dodge', 'disturbingPresence', 'fend', 'squigRestraint', 'stunty'].map((id) => ({ id })), access: ['AD', 'GPS'] },
    { name: 'Squig Hopper', qty: '0-2', keywords: ['Goblin', 'Special', 'Squig'], stats: [7, 3, 3, 4, 8], cost: 80000,
      skills: ['dodge', 'jumpUp', 'monstrousMouth', 'pogo', 'squigRage'].map((id) => ({ id })), access: ['AD', 'GPS'] },
    { name: 'Squig Wrangler', qty: '0-2', keywords: ['Goblin', 'Special', 'Squig'], stats: [3, 7, 3, null, 8], cost: 70000,
      skills: ['ballAndChain', 'noBall', 'squigRage', 'stunty'].map((id) => ({ id })), access: ['DS', 'AG'] },
    { name: 'Cave Squig', qty: '0-2', keywords: ['Special', 'Squig'], stats: [6, 4, 3, null, 9], cost: 85000,
      skills: ['frenzy', 'jumpUp', 'monstrousMouth', 'noBall', 'pogo', 'squigRage'].map((id) => ({ id })), access: ['', 'ADGS'] },
    { name: 'Trained Troll', qty: '0-1', keywords: ['Big Guy', 'Troll'], stats: [4, 5, 5, 5, 10], cost: 115000,
      skills: ['alwaysHungry', 'mightyBlow', 'projectileVomit', 'reallyStupid', 'regeneration', 'throwTeamMate'].map((id) => ({ id })), access: ['S', 'AGP'] },
  ]);
});

test('Night Goblins 1150K: 14 players, 3 RR, 2 coaches and 10 SP; the preset starts a valid match', () => {
  const a = nightGoblins1150('a');
  assert.equal(a.players.length, 14);
  assert.deepEqual(a.players.map(({ positionId, boughtSkill }) => [positionId, boughtSkill ?? null]), [
    ...Array.from({ length: 5 }, () => ['lineman', null]),
    ['squigHerder', 'sidestep'], ['squigHerder', 'sidestep'],
    ['squigHopper', 'sidestep'], ['squigHopper', 'sidestep'],
    ['squigWrangler', 'mightyBlow'], ['squigWrangler', 'mightyBlow'],
    ['caveSquig', 'block'], ['caveSquig', 'block'], ['trainedTroll', null],
  ]);
  assert.deepEqual(teamCost(a), { players: 920000, rerolls: 210000, staff: 20000, fans: 0, inducements: 0, total: 1150000 });
  const u = teamSkillPoints(a);
  assert.deepEqual([u.allowance, u.spent, u.primary, u.secondary, u.elite], [10, 10, 6, 2, 4]);
  assert.deepEqual(validateTeamDef(a).filter((i) => i.level === 'error'), []);
  const match = createMatch('tournament', a, nightGoblins1150('b'), { rules: 'full', play: 'tournament' }, 19);
  assert.ok(match.ok, match.errors.join('\n'));
  assert.deepEqual(validateState(match.state!), []);
  assert.equal(match.state!.players.filter((q) => q.team === 'A' && q.skills.some((k) => k.id === 'sidestep')).length, 4);
  assert.equal(match.state!.players.filter((q) => q.team === 'A' && q.st === 7 && q.skills.some((k) => k.id === 'mightyBlow')).length, 2);
});

test('the Apothecary preset retains the players, staff and skills and leaves 20K from the budget', () => {
  const main = nightGoblins1150('a');
  const safe = nightGoblins1150('a', true);
  assert.equal(safe.rerolls, 2);
  assert.equal(safe.apothecary, true);
  assert.equal(safe.assistantCoaches, 2);
  assert.deepEqual(safe.players, main.players);
  assert.equal(safe.budget! - teamCost(safe).total, 20000);
  assert.deepEqual(validateTeamDef(safe).filter((i) => i.level === 'error'), []);
});

const move: PlayerActionInput = { kind: 'playerAction', playerId: 'Q', action: 'move', path: [{ kind: 'step', to: c(10, 8) }] };
const activate = { kind: 'activateSquig', playerId: 'Q' } as const;

function scene(pos: 'squigHopper' | 'caveSquig' | 'squigWrangler' = 'squigHopper') {
  const b = new Pos({ a: 'nightGoblins' });
  b.add('A', 'nightGoblins', pos, c(10, 7), { id: 'Q' });
  b.ball(c(2, 2));
  return b;
}

test('Prone Cave Squig previews Pogo at unmodified 3+ and pays both moving and blocking Rushes in the Blitz', () => {
  const b = scene('caveSquig');
  p(b.s, 'Q').stance = 'prone';
  b.add('B', 'orc', 'lineman', c(10, 6), { id: 'Marker' });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'Obstacle', stance: 'prone' });
  b.add('B', 'orc', 'lineman', c(18, 7), { id: 'Target' });
  const s = b.start();
  const landing = jumpOptions(s, 'Q').find(({ to }) => to.x === 12 && to.y === 7);
  assert.deepEqual([landing?.kind, landing?.target, landing?.mods, landing?.rushes], ['pogo', 3, [], 0]);
  const input: PlayerActionInput = {
    kind: 'playerAction', playerId: 'Q', action: 'blitz', blitzTarget: 'Target', blockTarget: 'Target',
    path: [{ kind: 'pogo', to: c(12, 7) }, ...[13, 14, 15, 16, 17].map((x) => ({ kind: 'step' as const, to: c(x, 7) }))],
  };
  const r = runScripted(s, input, [3, 3, 2, 2, 6, 6, 1, 1], (d) => d.options.find((o) => o.id === 'no')?.id ?? d.options[0].id);
  assert.equal(r.status, 'completed', r.error);
  const relevant = r.events.filter(({ data }) => ['squigRage', 'jump', 'rush'].includes(String(data?.kind)));
  assert.deepEqual(relevant.map(({ data }) => [data?.kind, data?.target, data?.modifier]), [
    ['squigRage', 3, 0], ['jump', 3, 0], ['rush', 2, 0], ['rush', 2, 0],
  ]);
  assert.ok(r.events.some(({ text }) => text.includes('stands up for free')));
  assert.match(relevant[3].text, /Block during the Blitz/);
  assert.equal(p(r.state, 'Target').stance, 'prone');
});

test('a Rush that pays for the Pogo is rolled before the jump, while the Block Rush is rolled after landing', () => {
  const b = scene('caveSquig');
  b.add('B', 'orc', 'lineman', c(18, 7), { id: 'Target' });
  const path = [11, 12, 13, 14, 15].map((x) => ({ kind: 'step' as const, to: c(x, 7) }));
  const s = b.start();
  assert.equal(jumpOptions(s, 'Q', path).find(({ to }) => to.x === 17 && to.y === 7)?.rushes, 1);
  const input: PlayerActionInput = {
    kind: 'playerAction', playerId: 'Q', action: 'blitz', blitzTarget: 'Target', blockTarget: 'Target',
    path: [...path, { kind: 'pogo', to: c(17, 7) }],
  };
  const r = runScripted(s, input, [3, 2, 3, 2, 6, 6, 1, 1], (d) => d.options.find((o) => o.id === 'no')?.id ?? d.options[0].id);
  assert.equal(r.status, 'completed', r.error);
  assert.deepEqual(r.events.filter(({ data }) => ['squigRage', 'jump', 'rush'].includes(String(data?.kind)))
    .map(({ data }) => data?.kind), ['squigRage', 'rush', 'jump', 'rush']);
  assert.equal(p(r.state, 'Target').stance, 'prone');
});

test('a Prone Cave Squig rolls Rage and then Jump Up for a compulsory adjacent Block, keeping the distant Blitz unused', () => {
  const b = scene('caveSquig');
  p(b.s, 'Q').stance = 'prone';
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'Near' });
  b.add('B', 'orc', 'lineman', c(14, 7), { id: 'Far' });
  const s = b.start();
  const input: PlayerActionInput = {
    kind: 'playerAction', playerId: 'Q', action: 'blitz', blitzTarget: 'Far', blockTarget: 'Far',
    path: [{ kind: 'pogo', to: c(12, 7) }, { kind: 'step', to: c(13, 7) }],
  };
  for (const die of [1, 2]) {
    const r = runScripted(s, input, [1, die, 6, 6, 1, 1], (d) => {
      if (d.type === 'squigRageBlock') assert.deepEqual(d.options.map((o) => o.id), ['Near']);
      return d.options.find((o) => o.id === 'no')?.id ?? d.options[0].id;
    });
    assert.notEqual(r.status, 'turnover');
    assert.notEqual(r.status, 'illegal', r.error);
    assert.equal(r.state.turn.used.blitz, false);
    assert.equal(p(r.state, 'Q').stance, die === 1 ? 'prone' : 'standing');
    assert.equal(p(r.state, 'Near').stance, die === 1 ? 'standing' : 'prone');
    assert.equal(p(r.state, 'Far').stance, 'standing');
    assert.deepEqual(r.events.filter(({ data }) => ['squigRage', 'jumpUp', 'jump', 'rush'].includes(String(data?.kind)))
      .map(({ data }) => [data?.kind, data?.target, data?.modifier]), [['squigRage', 3, 0], ['jumpUp', 3, 1]]);
  }
});

test('a Prone Squig Wrangler cannot declare a regular Move or a Ball & Chain Action', () => {
  const b = scene('squigWrangler');
  p(b.s, 'Q').stance = 'prone';
  const s = b.start();
  assert.equal(actionOptions(s, p(s, 'Q')).some(({ enabled }) => enabled), false);
  const r = runScripted(s, { kind: 'playerAction', playerId: 'Q', action: 'special', special: 'ballAndChain', facing: 'x+', path: [] }, []);
  assert.equal(r.status, 'illegal');
  assert.equal(p(r.state, 'Q').stance, 'prone');
  assert.equal(r.state.rng.counter, s.rng.counter);
});

test('Standing friendly Restraint suppresses the roll at range 3, including diagonals', () => {
  const b = scene();
  b.add('A', 'nightGoblins', 'squigHerder', c(13, 10), { id: 'H' });
  const r = runScripted(b.start(), move, []);
  assert.deepEqual(p(r.state, 'Q').pos, c(10, 8));
  assert.ok(!r.events.some((e) => e.data?.kind === 'squigRage'));
});

test('a Prone, distant or opposing herder cannot suppress Rage', () => {
  for (const [team, x, stance] of [['A', 13, 'prone'], ['A', 14, 'standing'], ['B', 13, 'standing']] as const) {
    const b = scene();
    b.add(team, 'nightGoblins', 'squigHerder', c(x, 7), { id: 'H', stance });
    const s = b.start();
    const failed = runScripted(s, move, [2]);
    assert.equal(p(failed.state, 'Q').distracted, true);
    assert.equal(p(failed.state, 'Q').activated, true);
    assert.deepEqual(p(failed.state, 'Q').pos, c(10, 7));
    const passed = runScripted(s, move, [3]);
    assert.deepEqual(p(passed.state, 'Q').pos, c(10, 8));
  }
});

test('Rage offers only Block targets while any legal opposing target exists', () => {
  const b = scene();
  b.add('A', 'nightGoblins', 'lineman', c(9, 7), { id: 'M' });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'O1' });
  b.add('B', 'orc', 'lineman', c(10, 6), { id: 'O2' });
  b.add('B', 'orc', 'lineman', c(10, 8), { id: 'O3', stance: 'prone' });
  const r = runScripted(b.start(), { ...move, path: [] }, [1, 6, 1, 1], (q) => {
    if (q.type === 'squigRageBlock') {
      assert.deepEqual(q.options.map(({ id }) => id), ['O1', 'O2']);
      return 'O2';
    }
    assert.notEqual(q.type, 'squigRageMate');
    return q.options.find(({ id }) => id === 'no')?.id ?? q.options[0].id;
  });
  assert.equal(p(r.state, 'O2').stance, 'prone');
  assert.equal(p(r.state, 'O1').stance, 'standing');
  assert.equal(p(r.state, 'M').stance, 'standing');
});

test('Rage replaces the selected Blitz before declaration and leaves the Blitz available', () => {
  const b = scene();
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'O' });
  const input: PlayerActionInput = { kind: 'playerAction', playerId: 'Q', action: 'blitz', blitzTarget: 'O', path: [] };
  const r = runScripted(b.start(), input, [1, 6, 1, 1], (q) => q.options.find((o) => o.id === 'no')?.id ?? q.options[0].id);
  assert.notEqual(r.status, 'illegal', r.error);
  assert.equal(r.state.turn.used.blitz, false);
  assert.equal(p(r.state, 'O').stance, 'prone');
  assert.equal(planAction(b.start(), input).ok, true);
});

test('Rage can force a direct Block from a Ball & Chain player or a Jump Up Block from Prone', () => {
  for (const pos of ['squigWrangler', 'caveSquig'] as const) {
    const b = scene(pos);
    const q = b.s.players[0];
    if (pos === 'caveSquig') q.stance = 'prone';
    b.add('B', 'orc', 'lineman', c(11, 7), { id: 'O' });
    const input: PlayerActionInput = pos === 'squigWrangler'
      ? { kind: 'playerAction', playerId: 'Q', action: 'special', special: 'ballAndChain', facing: 'x+', path: [] }
      : move;
    const r = runScripted(b.start(), input, [1, 6, 6, 6, 6, 1, 1, 1, 1], (d) => d.options.find((o) => o.id === 'no')?.id ?? d.options[0].id);
    assert.notEqual(r.status, 'illegal', r.error);
    assert.equal(p(r.state, 'O').stance, 'prone');
    assert.equal(p(r.state, 'Q').stance, 'standing');
    assert.ok(!r.events.some((e) => /declares a Ball & Chain/.test(e.text)));
  }
});

test('Rage may knock down an adjacent team-mate and continue, unless the team-mate held the ball', () => {
  for (const ball of [false, true]) {
    const b = scene();
    const mate = b.add('A', 'nightGoblins', 'lineman', c(9, 7), { id: 'M' });
    if (ball) b.give(mate);
    const s = b.start();
    const r = runScripted(s, move, [1, 1, 1, 7, 7, 1, 1], (q) => q.type === 'squigRageMate' ? 'M' : q.options[0].id);
    assert.equal(p(r.state, 'M').stance, 'prone');
    assert.equal(r.status, ball ? 'turnover' : 'completed');
    assert.deepEqual(p(r.state, 'Q').pos, ball ? c(10, 7) : c(10, 8));
    assert.equal(planAction(s, move).ok, true);
    const declined = runScripted(s, move, [1], (q) => q.type === 'squigRageMate' ? 'none' : q.options[0].id);
    assert.equal(p(declined.state, 'Q').distracted, true);
    assert.equal(p(declined.state, 'M').stance, 'standing');
  }
});

test('a Squig with Pro can spend it on Rage before the action is declared', () => {
  const b = scene();
  p(b.s, 'Q').skills.push({ id: 'pro' });
  const r = runScripted(b.start(), move, [2, 6, 3], (q) => {
    assert.equal(q.type, 'reroll');
    assert.ok(q.options.some((o) => o.id === 'pro'));
    return 'pro';
  });
  assert.deepEqual(p(r.state, 'Q').pos, c(10, 8));
  assert.equal(r.state.turn.activation?.proUsed, true);
  const firstRage = r.events.findIndex((e) => e.data?.kind === 'squigRage');
  const declared = r.events.findIndex((e) => e.type === 'declare');
  assert.ok(firstRage >= 0 && declared > firstRage);
});

test('separate activation rolls Rage before any declaration and resumes from a save without rolling it twice', () => {
  const b = scene('caveSquig');
  p(b.s, 'Q').skills.push({ id: 'pro' });
  b.add('B', 'orc', 'lineman', c(14, 7), { id: 'Target' });
  const s = b.start();
  assert.equal(canActivateSquig(s, p(s, 'Q')), true);
  const r = runScripted(s, activate, [2, 6, 3], ['pro']);
  assert.equal(r.status, 'completed');
  assert.ok(r.state.turn.activation?.awaitingDeclaration);
  assert.equal(r.state.turn.activation?.proUsed, true);
  assert.equal(r.state.turn.used.blitz, false);
  assert.deepEqual(p(r.state, 'Q').pos, c(10, 7));
  assert.ok(!r.events.some(({ type }) => type === 'declare'));
  assert.equal(canActivateSquig(r.state, p(r.state, 'Q')), false);
  assert.equal(runScripted(r.state, activate, []).status, 'illegal');
  assert.ok(actionOptions(r.state, p(r.state, 'Q')).some(({ action, enabled }) => action === 'blitz' && enabled));
  const save = parseSaveFile(JSON.stringify(toSaveFile(r.state, 'After Rage')));
  assert.equal(save.ok, true);
  if (!save.ok) return;
  const result = runScripted(save.save.state, { kind: 'playerAction', playerId: 'Q', action: 'blitz', blitzTarget: 'Target',
    path: [{ kind: 'pogo', to: c(12, 7) }, { kind: 'step', to: c(13, 7) }] }, [3]);
  assert.equal(result.status, 'completed', result.error);
  assert.deepEqual(p(result.state, 'Q').pos, c(13, 7));
  assert.equal(result.state.turn.used.blitz, true);
  assert.equal(result.state.turn.activation?.awaitingDeclaration, undefined);
  assert.equal(result.state.turn.activation?.proUsed, true);
  assert.ok(!result.events.some(({ data }) => data?.kind === 'squigRage'));
});

test('passing Rage leaves a Prone Cave Squig available to declare its action', () => {
  const b = scene('caveSquig');
  p(b.s, 'Q').stance = 'prone';
  const r = runScripted(b.start(), activate, [3]);
  assert.equal(r.status, 'completed', r.error);
  assert.equal(p(r.state, 'Q').stance, 'prone');
  assert.ok(r.state.turn.activation?.awaitingDeclaration);
  const moved = runScripted(r.state, move, []);
  assert.equal(moved.status, 'completed', moved.error);
  assert.deepEqual(p(moved.state, 'Q').pos, c(10, 8));
  assert.equal(moved.state.turn.activation?.maUsed, 1);
});

test('a raging chain declares a regular Block, pushes, and must follow into the vacated square', () => {
  const b = scene('squigWrangler');
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'O', skills: [{ id: 'fend' }] });
  const initial = b.start();
  assert.equal(actionOptions(initial, p(initial, 'Q')).some(({ action, enabled }) => action === 'block' && enabled), false);
  for (const revision of [6, 7]) {
    const s = { ...initial, options: { ...initial.options, ffbParity: revision } };
    const r = runScripted(s, activate, [1, 3, 3, 3], (d) => {
      assert.notEqual(d.type, 'followUp');
      assert.notEqual(d.type, 'fend');
      return d.options[0].id;
    });
    assert.equal(r.status, 'completed', r.error);
    assert.equal(r.state.turn.used.blitz, false);
    assert.equal(r.state.turn.activation, null);
    assert.deepEqual(p(r.state, 'Q').pos, c(11, 7));
    assert.equal(p(r.state, 'O').stance, 'standing');
    assert.deepEqual(r.events.filter(({ type }) => type === 'declare').map(({ data }) => data?.action), ['block']);
  }
});
