import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute, type PlayerActionInput } from '../src/engine/index';
import { c, p, Pos, runScripted } from './helpers';

const block: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'block', blockTarget: 'B1', path: [] };

test('a bomb or Ball & Chain hitting an already-Prone Chainsaw player does not add +3 Armour (pp.124–126)', () => {
  for (const special of ['bombardier', 'ballAndChain'] as const) {
    const board = new Pos({ rerollsA: 0 });
    board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: special }] });
    board.add('B', 'human', 'lineman', c(special === 'bombardier' ? 14 : 11, 7), {
      id: 'B1', stance: 'prone', av: 9, extraSkills: [{ id: 'chainsaw' }],
    });
    board.ball(c(1, 1));
    const state = board.start();
    const action: PlayerActionInput = {
      kind: 'playerAction', playerId: 'A1', action: 'special', special, path: [],
      ...(special === 'bombardier' ? { bombTarget: c(13, 7) } : { facing: 'x+' }),
    };
    const dice = special === 'bombardier' ? [4, 5, 3, 3] : [3, 3, 3];
    const result = runScripted(state, action, dice, (req) => req.options[0].id);
    assert.equal(result.status, 'completed');
    assert.equal(p(result.state, 'B1').stance, 'prone', special);
    assert.doesNotMatch(result.events.map((event) => event.text).join('\n'), /\+3 Chainsaw/);
  }
});

test('Mighty Blow still applies when its user is knocked down on the same Both Down (p.131)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'mightyBlow' }] });
  board.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', av: 9 });
  board.ball(c(1, 1));
  const s = board.start();
  const use = runScripted(s, block, [2, 2, 2, 4, 4, 2, 2], ['armour']);
  assert.equal(p(use.state, 'A1').stance, 'prone');
  assert.equal(p(use.state, 'B1').stance, 'stunned');
  s.options.ffbParity = 3;
  const legacy = runScripted(s, block, [2, 2, 2, 4, 4]);
  assert.equal(p(legacy.state, 'B1').stance, 'prone');
});

test('My Ball forbids leaving the ball with Fumblerooski or kicking it with Punt (p.132)', () => {
  const board = new Pos();
  const carrier = board.add('A', 'human', 'lineman', c(10, 7), {
    id: 'A1', skills: [{ id: 'myBall' }, { id: 'fumblerooski' }, { id: 'punt' }],
  });
  board.give(carrier);
  const s = board.start();
  const drop = execute(s, { kind: 'playerAction', playerId: 'A1', action: 'move', leaveBall: true, path: [{ to: c(11, 7), kind: 'step' }] });
  const punt = execute(s, { kind: 'playerAction', playerId: 'A1', action: 'special', special: 'punt', facing: 'x+', path: [] });
  for (const attempt of [drop, punt]) {
    assert.equal(attempt.status, 'illegal');
    assert.match(attempt.error ?? '', /My Ball/);
    assert.deepEqual(attempt.state.ball, { kind: 'held', playerId: 'A1' });
  }
});

test('Hit and Run allows a free square after a standalone Stab (pp.129, 136)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'stab' }, { id: 'hitAndRun' }] });
  board.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1' });
  board.ball(c(1, 1));
  const s = board.start();
  const result = runScripted(s, { kind: 'playerAction', playerId: 'A1', action: 'special', special: 'stab', specialTarget: 'B1', path: [] }, [1, 1], (request) => {
    assert.equal(request.type, 'hitAndRun');
    return '9,7';
  });
  assert.deepEqual(p(result.state, 'A1').pos, c(9, 7));
  assert.ok(!result.state.turn.activation);
});

test('the coach may decline a successful Pick-me-up roll (p.132)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  board.add('B', 'orc', 'lineman', c(20, 7), { id: 'B1', extraSkills: [{ id: 'pickMeUp' }] });
  board.add('B', 'orc', 'lineman', c(21, 7), { id: 'B2', stance: 'prone' });
  const result = runScripted(board.start(), { kind: 'endTurn' }, [5], (request) => {
    assert.equal(request.team, 'B');
    assert.equal(request.context?.skill, 'pickMeUp');
    return 'no';
  });
  assert.equal(p(result.state, 'B2').stance, 'prone');
});

test('Trickster can decline a pick-up when placed on the loose ball (p.138)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  board.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'trickster' }] });
  board.ball(c(10, 6));
  const result = runScripted(board.start(), block, [2, 2, 1, 1, 1, 1], (request) => {
    if (request.type === 'trickster') return '10,6';
    if (request.context?.skill === 'trickster') return 'no';
    throw new Error(request.prompt);
  });
  assert.deepEqual(p(result.state, 'B1').pos, c(10, 6));
  assert.deepEqual(result.state.ball, { kind: 'ground', pos: c(10, 5) });
  assert.ok(!result.events.some((event) => /picks up the ball/.test(event.text)));
});

test('Fumblerooski does not release the ball when Tentacles prevents leaving the square (p.128)', () => {
  const board = new Pos();
  const carrier = board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'fumblerooski' }] });
  board.add('B', 'orc', 'lineman', c(10, 8), { id: 'B1', extraSkills: [{ id: 'tentacles' }] });
  board.give(carrier);
  const result = runScripted(board.start(), { kind: 'playerAction', playerId: 'A1', action: 'move', leaveBall: true, path: [{ to: c(11, 7), kind: 'step' }] }, [6], ['B1']);
  assert.deepEqual(result.state.ball, { kind: 'held', playerId: 'A1' });
  assert.deepEqual(p(result.state, 'A1').pos, c(10, 7));
});

test('failed Foul Appearance cancels only that target of Multiple Block (pp.128, 132)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 6, extraSkills: [{ id: 'multipleBlock' }] });
  board.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1', extraSkills: [{ id: 'foulAppearance' }] });
  board.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2' });
  const result = runScripted(board.start(), { ...block, blockTarget2: 'B2' }, [1, 6, 1, 1], (req) => req.options[0].id);
  assert.equal(p(result.state, 'B1').stance, 'standing');
  assert.equal(p(result.state, 'B2').stance, 'prone');
});

test('Dauntless tests unmodified Strength before applying the Multiple Block reduction (pp.127, 132)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 3, extraSkills: [{ id: 'multipleBlock' }, { id: 'dauntless' }] });
  board.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1', st: 4 });
  board.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2', st: 3 });
  const r = runScripted(board.start(), { ...block, blockTarget2: 'B2' }, [2, 3, 3, 3, 3, 3, 3, 3], (req) => req.options[0].id);
  const log = r.events.map((e) => e.text).join('\n');
  assert.match(log, /D6 \+ ST 3 must beat ST 4/);
  assert.match(log, /Strength 2 vs 5/);
  assert.match(log, /Strength 1 vs 4/);
});

test('Pile Driver may target either knocked-down opponent after Multiple Block (pp.132–133)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', st: 5, extraSkills: [{ id: 'block' }, { id: 'multipleBlock' }, { id: 'pileDriver' }] });
  board.add('B', 'orc', 'lineman', c(11, 6), { id: 'B1' });
  board.add('B', 'orc', 'lineman', c(11, 8), { id: 'B2' });
  const r = runScripted(board.start(), { ...block, blockTarget2: 'B2' }, [2, 2, 2, 2, 1, 1, 1, 1, 2, 3], (req) => {
    if (req.type !== 'pileDriver') return req.options[0].id;
    assert.deepEqual(req.options.map((o) => o.id), ['no', 'yes:B1', 'yes:B2']);
    return 'yes:B2';
  });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(p(r.state, 'A1').stance, 'prone');
  assert.equal(r.state.turn.used.foul, false);
});

test('Big Hand cancels the rain penalty on Secure the Ball, an ordinary pickup roll (FAQ p.59)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'bigHand' }] });
  board.ball(c(11, 7));
  const s = board.start();
  s.weather = 'pouringRain';
  const input: PlayerActionInput = { kind: 'playerAction', playerId: 'A1', action: 'secure', path: [{ to: c(11, 7), kind: 'step' }] };
  const result = runScripted(s, input, [2], (req) => {
    assert.equal(req.context?.skillModifier, true);
    return req.options[0].id;
  });
  assert.deepEqual(result.state.ball, { kind: 'held', playerId: 'A1' });
  const declined = runScripted(s, input, [2, 5], (req) => req.options[req.options.length - 1].id);
  assert.equal(declined.status, 'turnover');
});

test('Safe Pass can be declined after the final natural 1 (pp.121, 135)', () => {
  const board = new Pos();
  const carrier = board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'safePass' }] });
  board.give(carrier);
  const result = runScripted(board.start(), { kind: 'playerAction', playerId: 'A1', action: 'pass', passTarget: c(12, 7), path: [] }, [1, 5], (req) => {
    assert.equal(req.context?.skill, 'safePass');
    return 'no';
  });
  assert.equal(result.status, 'turnover');
  assert.deepEqual(result.state.ball, { kind: 'ground', pos: c(11, 7) });
});

test('Animosity can stop Dump-off without ending the blocker’s activation (pp.123, 128)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  const carrier = board.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'dumpOff' }, { id: 'animosity', keyword: 'all' }] });
  board.add('B', 'orc', 'lineman', c(13, 7), { id: 'B2' });
  board.give(carrier);
  const result = runScripted(board.start(), block, [1, 2, 1, 1, 1, 1, 2], (req) => req.type === 'dumpOff' ? '13,7' : req.options[0].id);
  assert.match(result.events.map((e) => e.text).join('\n'), /refuses to give the ball/);
  assert.ok(result.events.some((event) => event.rule?.title === 'Block Dice' || /^Block dice:/.test(event.text)));
  assert.equal(p(result.state, 'B1').stance, 'prone');
});

test('Saboteur knocks its victim out directly without offering an Apothecary (p.135)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(10, 7), { id: 'A1' });
  board.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1', extraSkills: [{ id: 'secretWeapon' }, { id: 'saboteur' }] });
  board.ball(c(1, 1));
  const s = board.start();
  s.teams.B.apothecary = 'available';
  const result = runScripted(s, block, [6, 4, 1, 1], (req) => {
    assert.notEqual(req.type, 'apothecary');
    return req.type === 'followUp' ? 'no' : req.options[0].id;
  });
  assert.equal(p(result.state, 'B1').location, 'ko');
  assert.equal(result.state.teams.B.apothecary, 'available');
});

test('an actual bomb exchange keeps resolving beyond twenty returns (p.125)', () => {
  const board = new Pos();
  board.add('A', 'human', 'lineman', c(5, 5), { id: 'A1', extraSkills: [{ id: 'bombardier' }] });
  board.add('A', 'human', 'lineman', c(10, 5), { id: 'A2' });
  board.ball(c(1, 1));
  let returns = 0;
  const r = runScripted(board.start(), { kind: 'playerAction', playerId: 'A1', action: 'special', special: 'bombardier', path: [], bombTarget: c(10, 5) }, Array(45).fill(6), (req) => {
    assert.equal(req.type, 'bombThrow');
    returns++;
    return returns === 22 ? '15,5' : returns % 2 ? '5,5' : '10,5';
  });
  assert.equal(r.status, 'completed', r.error);
  assert.equal(returns, 22);
  assert.ok(r.events.some((e) => /bomb explodes/i.test(e.text)));
  assert.ok(!r.events.some((e) => /fizzles/.test(e.text)));
});
