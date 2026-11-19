import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ctx, DEFAULT_POLICY } from '../src/engine/context';
import { ScriptedDice } from '../src/engine/dice';
import { onTheBallPass } from '../src/engine/onTheBall';
import type { DecisionRecord } from '../src/engine/types';
import { c, p, Pos } from './helpers';

test('A loose ball bounces when an On the Ball reaction enters its square', () => {
  const b = new Pos();
  b.add('A', 'human', 'thrower', c(5, 7), { id: 'T' });
  b.add('B', 'orc', 'lineman', c(5, 10), { id: 'B1', extraSkills: [{ id: 'onTheBall' }] });
  b.ball(c(6, 10));
  const s = b.start();
  const choices: DecisionRecord[] = [
    { requestId: '0:onTheBall', team: 'B', prompt: '', optionId: 'B1', label: '' },
    { requestId: '1:onTheBall', team: 'B', prompt: '', optionId: '6,10', label: '' },
  ];
  const ctx = new Ctx(s, new ScriptedDice([5]), 'execute', choices, DEFAULT_POLICY, null);
  onTheBallPass(ctx, p(s, 'T'));
  assert.deepEqual(p(s, 'B1').pos, c(6, 10));
  assert.deepEqual(s.ball, { kind: 'ground', pos: c(7, 10) });
  assert.equal(ctx.turnover, null);
});
