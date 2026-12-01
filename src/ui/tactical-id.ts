import type { CoachEntry } from '../ai/registry';

export const TACTICAL_COACH: CoachEntry = {
  id: 'bloodboard-sevens-tactical', name: '七人制 AI 战术教练', kind: 'strategy', implementation: 'builtin:sol-sevens',
  version: '2026.11.29', formats: ['sevens'], contextSchema: 'sol-sevens/1',
  description: '关键回合比较整回合打法，评估对手拆法、推人出界与保球抢分。模型按席位选择。',
};
