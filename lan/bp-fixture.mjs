import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

const engineModule = new URL('./engine.mjs', import.meta.url);
const workerModule = new URL('./bp-fixture-worker.mjs', import.meta.url);
const maxFixtureMs = 180_000;

function balancedProfile() {
  const paths = [
    '../web/ai/bloodboard-balanced.json',
    '../ai/bloodboard-balanced.json',
    '../dist/web/ai/bloodboard-balanced.json',
  ];
  for (const path of paths) {
    try {
      return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw new Error('The server has no bundled Bloodboard Balanced profile.');
}

/**
 * Play a complete Sevens fixture with the engine's Balanced coach in a worker.
 * Callers own fixture persistence. The full states are private to the room process.
 */
export function runBPFixture({ initial, onProgress, onResult, onError, profile, engineUrl = engineModule }) {
  let worker;
  let timer;
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    if (worker) void worker.terminate().catch(() => {});
  }
  function fail(error) {
    if (stopped) return;
    stop();
    onError(error);
  }
  try {
    const coach = profile ?? balancedProfile();
    if (coach?.id !== 'bloodboard-balanced' || coach?.implementation !== 'bloodboard') {
      throw new Error('The server needs the Bloodboard Balanced profile.');
    }
    worker = new Worker(workerModule, {
      workerData: { moduleUrl: String(engineUrl), initial, profile: coach },
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
      env: {},
      execArgv: [],
    });
    worker.on('message', message => {
      if (stopped) return;
      if (message.kind === 'error') return fail(new Error(message.message));
      if (message.kind === 'finished') {
        stop();
        onResult(message.state);
      } else if (message.kind === 'progress') {
        try { onProgress?.(message.state); } catch (error) { fail(error); }
      }
    });
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('Balanced exited before recording the match result.')));
    timer = setTimeout(() => fail(new Error('Balanced did not finish this match in time.')), maxFixtureMs);
    timer.unref();
  } catch (error) {
    queueMicrotask(() => fail(error));
  }
  return stop;
}
