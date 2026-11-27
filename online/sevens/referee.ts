import * as E from '../../src/engine/index';
import { bindEngine, nextMove, waitingFor } from '../../src/ai/index';
import { observe, revisionOf } from '../../src/platform/observe';
import { randomBytes } from 'node:crypto';
import readings from '../tactics-library.json';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

bindEngine(E);
const dir = process.env.BLOODBOARD_MATCH_DIR || dirname(fileURLToPath(import.meta.url));
const privateFile = join(dir, 'referee-private.json');
const replayFile = join(dir, 'match-replay.json');
type Issued = { token: string; team: E.TeamId; revision: string; inputs: E.ActionInput[]; hasReadings?: boolean };
type Stored = { initial: E.GameState; game: E.GameState; serial: number; rulesHash?: string; issued?: Issued; readingsSeen?: Partial<Record<E.TeamId, boolean>>; receipts: unknown[] };
function save(s: Stored) { const temp = privateFile + '.tmp'; writeFileSync(temp, JSON.stringify(s), { mode: 0o600 }); renameSync(temp, privateFile); }
function load(): Stored {
  if (!existsSync(privateFile)) throw Error('先运行 init');
  const state: Stored = JSON.parse(readFileSync(privateFile, 'utf8'));
  if (state.rulesHash && state.rulesHash !== E.BUILD_FINGERPRINT.rulesHash) throw Error('本场规则指纹与裁判不一致，请使用赛程原来的 referee.mjs。');
  return state;
}
function output(x: unknown) { console.log(JSON.stringify(x, null, 2)); }
function cleanEvents(events: E.GameEvent[]) { return events.map(e => ({ type: e.type, text: e.text, ...(e.dice ? { dice: e.dice } : {}) })); }
function apply(s: Stored, result: E.ExecutionResult, source: string) {
  if (result.status === 'illegal') throw Error(result.error || '非法操作');
  s.game = result.state; s.issued = undefined;
  const receipt = { source, status: result.status, events: cleanEvents(result.events), phase: result.state.phase };
  s.receipts.push(receipt); return receipt;
}
function advanceNeutral(s: Stored) {
  const events: unknown[] = [];
  for (let guard = 0; guard < 8 && s.game.phase !== 'fullTime' && !waitingFor(s.game); guard++) {
    const kind = s.game.phase === 'pregame' ? 'pregame' : 'nextDrive';
    events.push(apply(s, E.execute(s.game, { kind }), 'referee-neutral'));
  }
  return events;
}
function team(id: string): E.TeamDef {
  const t = E.newTeamDef('tournament', 'lizardmen', id, id, 'sevens');
  let number = 1;
  for (const [position, count] of [['saurus', 3], ['skink', 4]] as const) {
    for (let i = 0; i < count; i++) t.players.push(E.playerFromRoster(E.ROSTER_BY_ID.lizardmen, position, number, id + '-' + number++));
  }
  E.setVeteran(t, t.players.find(p => p.positionId === 'skink')!.id);
  t.rerolls = 0;
  const errors = E.validateTeamDef(t).filter(x => x.level === 'error');
  if (errors.length) throw Error(JSON.stringify(errors));
  return t;
}
function preview(game: E.GameState, input: E.ActionInput) {
  const before = JSON.stringify(game);
  const plan = E.planAction(E.cloneState(game), input, { threshold: 0.002, maxLeaves: 300 });
  if (before !== JSON.stringify(game)) throw Error('预览意外修改了真实局面');
  return {
    ok: plan.ok, errors: plan.errors, steps: plan.steps,
    withTeamRerolls: plan.withTeamRerolls, withoutTeamRerolls: plan.withoutTeamRerolls,
    teamRerollsAvailable: plan.teamRerollsAvailable, assumptions: plan.assumptions,
    block: plan.block, pass: plan.pass, finalSquare: plan.finalSquare,
    note: '概率是已探索质量的下界；unresolved 是未展开质量，不补零或归一化。两列采用引擎所述决策政策；并非整回合获胜率。',
    limits: { threshold: 0.002, maxLeavesPerPolicy: 300 },
  };
}
function request(s: Stored) {
  const neutral = advanceNeutral(s);
  if (s.game.phase === 'fullTime') { save(s); return { done: true, score: { A: s.game.teams.A.score, B: s.game.teams.B.score }, neutral }; }
  const who = waitingFor(s.game); if (!who) throw Error('无法确定当前教练：' + s.game.phase);
  const observation = observe(s.game, who, ++s.serial);
  const inputs: E.ActionInput[] = [];
  let task: unknown;
  if (s.game.pending) {
    const q = s.game.pending.request;
    task = { kind: 'decision', requestId: q.id, prompt: q.prompt, options: q.options, context: observation.pending?.context };
  } else {
    const proposal = nextMove(s.game, who, 'balanced', { maxLeaves: 500, maxExplored: 5, threshold: 0.002 });
    if (!proposal) throw Error('没有可供参考的行动：' + s.game.phase);
    if (proposal.type === 'decision') throw Error('意外的隐藏决策');
    if (proposal.type === 'action') {
      for (const c of proposal.decision.candidates) if (!inputs.some(i => JSON.stringify(i) === JSON.stringify(c.input))) inputs.push(c.input);
      if (!inputs.some(i => i.kind === 'endTurn')) inputs.push({ kind: 'endTurn' });
      task = { kind: 'action', candidates: inputs.map((input, id) => ({ id, label: E.describeInput(s.game, input), input, analysis: preview(s.game, input) })), note: '候选由同一引擎辅助生成，并非穷举；可用 query 预览其他自定义合法 input。' };
    } else {
      inputs.push(proposal.input);
      task = { kind: 'phase', candidates: [{ id: 0, label: E.describeInput(s.game, proposal.input), input: proposal.input }], note: '参考方案不是强制；可提交自定义合法 input，包括布阵和开球目标。' };
    }
  }
  const token = String(s.serial) + ':' + revisionOf(s.game);
  const hasReadings = observation.half === 2 && !s.readingsSeen?.[who];
  if (hasReadings) Object.assign(task as object, { sharedReading: readings });
  s.issued = { token, team: who, revision: revisionOf(s.game), inputs, hasReadings }; save(s);
  return { done: false, token, team: who, observation, task, neutral };
}
function coachAction(game: E.GameState, issued: Issued, value: unknown): E.ActionInput {
  const action = value as E.ActionInput;
  const team = issued.team;
  const owns = (id: string) => game.players.some(player => player.id === id && player.team === team);
  const ownAssignments = (map: unknown) => !!map && typeof map === 'object' && !Array.isArray(map) && Object.keys(map).every(owns);
  const fail = () => { throw Error('行动不属于当前教练或比赛阶段。'); };
  if (!action || typeof action !== 'object' || Array.isArray(action) || game.pending || waitingFor(game) !== team) return fail();
  if (game.phase === 'play') {
    switch (action.kind) {
      case 'playerAction':
      case 'activateSquig':
      case 'forgo': if (owns(action.playerId)) return action; break;
      case 'endActivation': if (game.turn.activation && owns(game.turn.activation.playerId)) return action; break;
      case 'endTurn': return action; // The engine ends a Charge instead of the ordinary turn when applicable.
      case 'endCharge': if (game.match?.pendingPhase?.type === 'charge' && game.match.pendingPhase.team === team) return action; break;
      case 'wizard':
      case 'weatherMage':
      case 'throwARock': if (action.team === team) return action; break;
    }
  } else if (issued.inputs.some(reference => reference.kind === action.kind)) {
    // A coach may change a formation, kick or kickoff-event choice, within the issued phase.
    // Management and neutral match steps are never coach inputs.
    switch (action.kind) {
      case 'setupTeam': if (action.team === team && ownAssignments(action.positions)) return action; break;
      case 'concedeWithoutPenalty': if (action.team === team) return action; break;
      case 'kickoff': if (owns(action.kicker)) return action; break;
      case 'solidDefence':
      case 'swarming':
      case 'dwarfenWisdom': if (ownAssignments(action.positions)) return action; break;
      case 'quickSnap': if (ownAssignments(action.moves)) return action; break;
    }
  }
  return fail();
}
function query(s: Stored, question: any) {
  const issued = s.issued;
  if (!issued || question.token !== issued.token || question.team !== issued.team || issued.revision !== revisionOf(s.game)) throw Error('请求已过期或身份不符');
  if (s.game.pending) throw Error('当前是规则决定，请按选项决策');
  if (!Array.isArray(question.inputs) || question.inputs.length < 1 || question.inputs.length > 5) throw Error('inputs 需要一至五个完整行动');
  return { token: issued.token, team: issued.team, analyses: question.inputs.map((value: unknown) => {
    const input = coachAction(s.game, issued, value);
    return { input, analysis: preview(s.game, input) };
  }) };
}
function submit(s: Stored, answer: any) {
  const issued = s.issued;
  if (!issued || answer.token !== issued.token || issued.revision !== revisionOf(s.game)) throw Error('请求已过期或 token 不符；重新 request');
  if (answer.team !== issued.team) throw Error('不是当前决策方');
  let result: E.ExecutionResult;
  if (s.game.pending) {
    const req = s.game.pending.request;
    if (req.team !== issued.team || typeof answer.optionId !== 'string' || !req.options.some(o => o.id === answer.optionId)) throw Error('必须选择给出的 optionId');
    result = E.decide(s.game, { requestId: req.id, optionId: answer.optionId });
  } else {
    const input = answer.input ?? (Number.isInteger(answer.candidateId) ? issued.inputs[answer.candidateId] : null);
    if (!input) throw Error('需要 candidateId 或完整 input');
    result = E.execute(s.game, coachAction(s.game, issued, input));
  }
  const receipt = apply(s, result, 'model-' + issued.team);
  if (issued.hasReadings) s.readingsSeen = { ...s.readingsSeen, [issued.team]: true };
  save(s); return receipt;
}
const command = process.argv[2];
try {
  if (command === 'init') {
    if (existsSync(privateFile)) throw Error('已有对局；为保护进度不能覆盖');
    const seed = randomBytes(4).readUInt32LE(0) || 1;
    const made = E.createMatch('tournament', team('Astra'), team('Sol'), { format: 'sevens', rules: 'full' }, seed);
    if (!made.ok || !made.state) throw Error(JSON.stringify(made.errors));
    if (made.state.options.ffbParity !== 21) throw Error('预期 revision 21，实际 ' + made.state.options.ffbParity);
    save({ initial: E.cloneState(made.state), game: made.state, serial: 0, rulesHash: E.BUILD_FINGERPRINT.rulesHash, receipts: [] });
    output({ ok: true, rulesHash: E.BUILD_FINGERPRINT.rulesHash, format: 'sevens', revision: 21, roster: '3 Saurus + 4 Skink, 1 Veteran, 0 RR, 510k', info: '种子保存在裁判私有状态中。' });
  } else if (command === 'request') output(request(load()));
  else if (command === 'submit') output(submit(load(), JSON.parse(readFileSync(0, 'utf8'))));
  else if (command === 'query') output(query(load(), JSON.parse(readFileSync(0, 'utf8'))));
  else if (command === 'export') {
    const s = load(); if (s.game.pending) throw Error('当前有未完成决定，不能导出');
    const verified = E.verifyLog(s.initial, s.game.log);
    if (!verified.ok) throw Error('回放验证失败：' + verified.at + ' ' + verified.error);
    const file = E.toSaveFile(s.game, 'Astra vs Sol — Lizardmen Sevens', '双方模型对弈，裁判重放验证', { initial: s.initial });
    const parsed = E.parseSaveFile(JSON.stringify(file)); if (!parsed.ok) throw Error(JSON.stringify(parsed.errors));
    writeFileSync(replayFile, JSON.stringify(file, null, 2), { mode: 0o600 });
    output({ ok: true, path: replayFile, phase: s.game.phase, entries: s.game.log.length, complete: s.game.phase === 'fullTime', replayVerified: true });
  } else throw Error('用法: node referee.mjs init|request|query|submit|export');
} catch (error) { console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })); process.exitCode = 1; }
