import { parentPort, workerData } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';

const { moduleUrl, profile } = workerData;
const E = await import(moduleUrl);
const maxActions = 4096;
const progressIntervalMs = 140;

function advance(state) {
  const side = E.waitingFor(state);
  if (side) {
    const move = E.nextMove(state, side, 'balanced', {}, { profile });
    if (!move) throw new Error(`Balanced could not choose a move for team ${side}.`);
    return move.type === 'decision'
      ? E.decide(state, { requestId: move.requestId, optionId: move.optionId })
      : E.execute(state, move.input);
  }
  if (state.phase === 'pregame') return E.execute(state, { kind: 'pregame' });
  if (state.phase === 'halfOver' || state.phase === 'touchdown') return E.execute(state, { kind: 'nextDrive' });
  throw new Error(`Balanced cannot advance phase "${state.phase}".`);
}

async function play(state) {
  if (state?.variant !== 'sevens' || !state.match?.options?.overtime || !state.match?.options?.bpOpening || E.validateState(state).length) {
    throw new Error('The draft did not produce a valid Sevens series fixture.');
  }
  let reportedAt = 0;
  for (let actions = 0; actions < maxActions; actions++) {
    if (state.phase === 'fullTime') {
      if (!state.match.result?.winner) throw new Error('The series fixture did not decide a winner.');
      parentPort.postMessage({ kind: 'finished', state });
      return;
    }
    const phase = state.phase;
    const result = advance(state);
    if (result.status === 'illegal') throw new Error(`Balanced could not play a legal move during "${phase}".`);
    state = result.state;

    // Publish major transitions alongside regular checkpoints. Yield at a checkpoint so connected clients see
    // the live board before subsequent action batches overtake it.
    const now = Date.now();
    if (state.phase !== 'fullTime' && (phase !== state.phase || now - reportedAt >= progressIntervalMs)) {
      parentPort.postMessage({ kind: 'progress', state });
      reportedAt = now;
      await delay(55);
    }
  }
  throw new Error('Balanced did not reach full time within the fixture action limit.');
}

try {
  await play(workerData.initial);
} catch (error) {
  parentPort.postMessage({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
}
