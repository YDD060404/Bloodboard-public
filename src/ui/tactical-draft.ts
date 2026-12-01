import { E, type TeamDef, type TeamId } from './engine-global';
import type { StageReport } from '../platform/lifecycle';
import { tacticalDraftRequester } from './tactical';

type DraftSetup = {
  team: TeamId; roster: string | null; opponent: string | null; budget: number; budgetCustom: boolean;
  play: 'exhibition' | 'tournament'; tier?: TeamDef['tier']; skills: boolean;
  progress: (stage: 'roster' | 'build') => void; stale: () => boolean;
};

export async function tacticalDraft(s: DraftSetup): Promise<{ team: TeamDef; reports: StageReport[] }> {
  const choose = tacticalDraftRequester(s.team);
  const reports: StageReport[] = [];
  const infos = E.rosterInfos('sevens', s.play);
  const reference = (id: string) => E.buildTeam(id, {
    format: 'sevens', play: s.play, budget: s.budget, budgetCustom: s.budgetCustom,
    tier: s.play === 'tournament' ? (s.roster ? s.tier : E.tierInfo(id, 'sevens').tier ?? undefined) : undefined,
    skills: false, id: 'coach-draft-' + s.team + '-' + id,
  });

  async function ask<T>(stage: 'roster' | 'build', data: object, validate: (answer: Record<string, unknown>) => T): Promise<T> {
    s.progress(stage);
    const start = Date.now();
    const rejected: StageReport['rejected'] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (s.stale()) throw new Error('开赛设置已变更。');
      const answer = await choose(stage, { ...data, previousError: rejected[rejected.length - 1]?.[0]?.text ?? null });
      if (s.stale()) throw new Error('开赛设置已变更。');
      try {
        const result = validate(answer);
        reports.push({ stage, via: 'coach', coach: 'bloodboard-sevens-tactical', fellBack: false, reason: null,
          attempts: attempt, rejected, elapsedMs: Date.now() - start, why: String(answer.why ?? '').slice(0, 300) });
        return result;
      } catch (error) {
        rejected.push([{ level: 'error', code: 'draft', text: (error as Error).message }]);
      }
    }
    throw new Error(rejected[rejected.length - 1]?.[0]?.text ?? '教练没有给出合法答案。');
  }

  let roster = s.roster;
  if (!roster) {
    const allowed = infos.filter(r => (s.play !== 'tournament' || E.tierInfo(r.id, 'sevens').tier) && reference(r.id));
    if (!allowed.length) throw new Error('本预算下没有可用种族。');
    roster = await ask('roster', { format: 'sevens', play: s.play, budget: s.budget, opponent: s.opponent,
      rosters: allowed.map(r => ({ id: r.id, name: r.name, positions: r.positions })) }, answer => {
      const selected = allowed.find(r => r.id === answer.rosterId);
      if (!selected) throw new Error('Choose an available roster ID from the list.');
      return selected.id;
    });
  }
  const base = reference(roster);
  const info = infos.find(r => r.id === roster);
  if (!base || !info) throw new Error('当前预算和 Tier 无法组建此种族。');
  const limits = E.SEVENS_DRAFT;
  const skillPoints = s.skills ? E.teamSkillPoints(base).allowance : 0;
  const { team, skippedSkills } = await ask('build', {
    format: 'sevens', play: s.play, roster: info, opponent: s.opponent, budget: E.teamBudget(base), tier: base.tier ?? null, skillPoints,
    skills: skillPoints ? E.SKILLS.filter(x => x.category !== 'Trait').map(x => ({ id: x.id, category: x.category })) : [],
    skillAccess: Object.fromEntries(skillPoints ? info.positions.map(p =>
      [p.id, E.playerCategories(base, E.playerFromRoster(E.ROSTER_BY_ID[info.id], p.id, 1, 'access'))]) : []),
    limits, fans: E.fansRange(base), defaultLeague: base.league ?? null, defaultFavoured: base.favoured ?? null,
  }, answer => {
    if (!Array.isArray(answer.players) || answer.players.length < limits.minPlayers || answer.players.length > limits.maxPlayers)
      throw new Error('Choose ' + limits.minPlayers + '–' + limits.maxPlayers + ' players.');
    const team: TeamDef = { ...base, players: [] };
    for (const field of ['rerolls', 'assistantCoaches', 'cheerleaders', 'dedicatedFans'] as const) {
      const value = answer[field];
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(field + ' must be a non-negative integer.');
      team[field] = value;
    }
    if (typeof answer.apothecary !== 'boolean') throw new Error('Choose whether to buy an Apothecary.');
    team.apothecary = answer.apothecary;
    if (answer.league !== null) {
      if (typeof answer.league !== 'string' || !info.leagues.includes(answer.league)) throw new Error('Invalid league.');
      team.league = answer.league;
    }
    if (answer.favoured !== null) {
      if (typeof answer.favoured !== 'string' || !info.favouredOf?.includes(answer.favoured)) throw new Error('Invalid Favoured Of.');
      team.favoured = answer.favoured;
    }
    const proposedSkills: unknown[] = [];
    team.players = answer.players.map((choice, i) => {
      if (!choice || !info.positions.some(p => p.id === choice.positionId)) throw new Error('Unknown position for player ' + (i + 1));
      proposedSkills.push(choice.skill);
      return E.playerFromRoster(E.ROSTER_BY_ID[info.id], choice.positionId, i + 1, team.id + '-' + (i + 1));
    });
    const nominee = (n: unknown) => typeof n === 'number' && Number.isInteger(n) ? team.players[n - 1]?.id : undefined;
    const veteran = nominee(answer.veteran);
    if (!veteran) throw new Error('Veteran must be a player number from your list.');
    E.setVeteran(team, veteran);
    const captain = nominee(answer.captain);
    if (answer.captain !== null && !captain) throw new Error('Captain must be a player number from your list, or null.');
    if (captain) E.setCaptain(team, captain);
    const validateTeam = () => E.validateBuild(team, { format: 'sevens', rosterId: info.id });
    const valid = validateTeam();
    if (valid.cost > s.budget) throw new Error('Draft costs ' + valid.cost + ' gp, over the selected ' + s.budget + ' gp budget.');
    if (!valid.ok) throw new Error(valid.violations.filter(v => v.level === 'error').map(v => v.text).join(' '));
    // Skill purchases are optional. Keep the roster and accept each purchase only if the resulting team stays legal.
    const skippedSkills: number[] = [];
    for (const [i, player] of team.players.entries()) {
      const skill = proposedSkills[i];
      if (skill == null) continue;
      if (skillPoints && typeof skill === 'string' && Object.prototype.hasOwnProperty.call(E.SKILL_BY_ID, skill)) {
        player.boughtSkill = skill;
        const withSkill = validateTeam();
        if (withSkill.ok && withSkill.cost <= s.budget) continue;
        delete player.boughtSkill;
      }
      skippedSkills.push(player.number);
    }
    return { team, skippedSkills };
  });
  if (skippedSkills.length) {
    const report = reports.find(r => r.stage === 'build')!;
    const detail = `裁判略过不合法或超预算的购入技能（球员 ${skippedSkills.map(n => '#' + n).join('、')}）。`;
    report.why = [detail, report.why].filter(Boolean).join(' ').slice(0, 300);
  }
  return { team, reports };
}
