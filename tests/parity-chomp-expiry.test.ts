import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isChomped } from '../src/engine/state';
import type { PlayerActionInput } from '../src/engine/types';
import { c, p, Pos, runScripted } from './helpers';

test('Chomp expires when the chomper stops Marking and stays expired after returning in the same Move', () => {
  const b = new Pos();
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: [{ id: 'monstrousMouth' }] });
  const held = b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1' });
  held.chompedBy = 'A1';
  const s = b.start();
  assert.ok(isChomped(s, p(s, 'B1')));
  const input: PlayerActionInput = {
    kind: 'playerAction',
    playerId: 'A1',
    action: 'move',
    path: [{ kind: 'step', to: c(9, 7) }, { kind: 'step', to: c(10, 7) }],
  };
  const resolved = runScripted(s, input, [6]);
  assert.equal(resolved.status, 'completed', resolved.error);
  assert.deepEqual(p(resolved.state, 'A1').pos, c(10, 7));
  assert.equal(p(resolved.state, 'B1').chompedBy, undefined);
  assert.equal(isChomped(resolved.state, p(resolved.state, 'B1')), false);

  s.options.ffbParity = 3;
  const legacy = runScripted(s, input, [6]);
  assert.equal(isChomped(legacy.state, p(legacy.state, 'B1')), true);
});

test('Two Chomps keep their own marks, so losing one still leaves the other in effect', () => {
  const b = new Pos();
  const chomp = [{ id: 'monstrousMouth' }];
  b.add('A', 'human', 'lineman', c(10, 7), { id: 'A1', extraSkills: chomp });
  b.add('A', 'human', 'lineman', c(12, 7), { id: 'A2', extraSkills: chomp });
  b.add('B', 'orc', 'lineman', c(11, 7), { id: 'B1' });
  let s = b.start();
  for (const playerId of ['A1', 'A2']) {
    const result = runScripted(s, { kind: 'playerAction', playerId, action: 'special', special: 'monstrousMouth', specialTarget: 'B1', path: [] }, [3]);
    assert.equal(result.status, 'completed', result.error);
    s = result.state;
  }
  assert.deepEqual(p(s, 'B1').chompedBy, ['A1', 'A2']);

  s = runScripted(s, { kind: 'endTurn' }, []).state;
  s = runScripted(s, { kind: 'endTurn' }, []).state;
  const released = runScripted(s, { kind: 'playerAction', playerId: 'A2', action: 'move', path: [{ kind: 'step', to: c(13, 7) }] }, [6]);
  assert.equal(released.status, 'completed', released.error);
  assert.equal(p(released.state, 'B1').chompedBy, 'A1');
  assert.ok(isChomped(released.state, p(released.state, 'B1')));
});
