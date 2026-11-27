import { parentPort, workerData } from 'node:worker_threads';
import { soloAiTeam } from './solo-ai.mjs';

const { moduleUrl, profile, rulesHash, turnLimit } = workerData;
const engine = await import(moduleUrl);
let { state } = workerData;

function restorePending() {
  const pending = state.pending;
  if (!pending) return true;
  let replay = engine.execute(pending.base, pending.input);
  for (const decision of pending.decisions) {
    if (replay.status !== 'awaitingDecision') return false;
    replay = engine.decide(replay.state, decision);
  }
  const actual = replay.state.pending?.request;
  if (replay.status !== 'awaitingDecision' || !actual || actual.team !== pending.request.team ||
      actual.id !== pending.request.id || replay.state.rng.counter !== state.rng.counter ||
      JSON.stringify(actual.options.map(option => option.id)) !== JSON.stringify(pending.request.options.map(option => option.id))) return false;
  state = replay.state;
  return true;
}

function run() {
  if (engine.BUILD_FINGERPRINT.rulesHash !== rulesHash || engine.validateState(state).length) return 'failed';
  const cpu = soloAiTeam(engine, state, profile);
  if (!cpu || !restorePending()) return 'failed';
  const turn = state.teams[cpu].turn;
  const half = state.match.half;
  for (let step = 0; step < turnLimit; step++) {
    if (soloAiTeam(engine, state, profile) !== cpu || state.teams[cpu].turn !== turn || state.match.half !== half) return 'done';
    const move = engine.nextMove(state, cpu, 'balanced', {}, { profile });
    if (!move) return 'partial';
    const command = move.type === 'decision'
      ? { kind: 'decision', requestId: move.requestId, optionId: move.optionId }
      : { kind: 'action', input: move.input };
    const next = command.kind === 'decision' ? engine.decide(state, command) : engine.execute(state, command.input);
    if (next.status === 'illegal') return 'partial';
    parentPort.postMessage({ command });
    state = next.state;
  }
  return 'partial';
}
parentPort.postMessage({ status: run() });
