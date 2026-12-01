import type { BPSeries, E } from './engine-global';

export const BP_TURN_SECONDS = 30;

type BPDraftEngine = Pick<typeof E, 'FALLBACK_ID' | 'currentStep' | 'choiceError' | 'choose' | 'skipBan' | 'passBench'>;

export function bpTurnKey(series: BPSeries, engine: Pick<BPDraftEngine, 'currentStep'>): string | null {
  const step = engine.currentStep(series);
  if (!step) return null;
  const turn = [series.round, series.step, step.team];
  if (step.kind === 'bench') turn.push(series.picks[step.team].length);
  return turn.join(':');
}

export function expireBPTurn(series: BPSeries, engine: BPDraftEngine, selected?: string): void {
  const step = engine.currentStep(series);
  if (!step) return;
  const turnIndex = series.step;
  if (selected && !engine.choiceError(series, selected)) {
    engine.choose(series, selected);
  } else if (step.kind === 'ban') {
    engine.skipBan(series);
  } else if (step.kind === 'bench') {
    engine.passBench(series);
  }

  // A two-pick turn shares one deadline. Only fill the remaining slots in that turn.
  if (step.kind === 'pick') {
    while (series.step === turnIndex) engine.choose(series, engine.FALLBACK_ID);
  }
}
