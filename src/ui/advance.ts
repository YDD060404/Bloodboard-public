/**
 * V4 League play: the post-game Star Player Points table and MVP roll
 * (p.96) on the full-time card, and the "Advance" dialog of the team editor
 * (Advancement Table p.97, Skill Table p.121, Characteristic Improvement
 * Table p.97, limits p.37). The rules are the engine's (`advancement.ts`,
 * `spp.ts`); this file only presents them and rolls the dice.
 */
import type { App } from './app';
import { h } from './dom';
import { E, type TeamDef, type TeamPlayerDef } from './engine-global';
import type { AdvancementChoice, AdvKind, CharKey, SkillCat, TeamId } from '../engine/index';
import { shell } from './modals';
import { saveLeagueResult, saveTeam, teamCache } from './teams';
import { skillArtIcon, skillSelectPreview } from './skill-art';

/** A fair die from the browser's cryptographic generator (advancement dice are not part of a match's seeded dice). */
export function leagueDie(sides: number): number {
  const a = new Uint32Array(1);
  const limit = 2 ** 32 - (2 ** 32 % sides);
  do crypto.getRandomValues(a); while (a[0] >= limit);
  return 1 + (a[0] % sides);
}

// ---------------------------------------------------------------------------
// Post-game (full time of a League match)
// ---------------------------------------------------------------------------

const nominations = new Map<string, Set<string>>();
const selectedJourneymen = new Map<string, Set<string>>();

function sppText(t: Record<string, number | undefined>): string {
  const parts: string[] = [];
  for (const k of Object.keys(E.SPP_AWARD) as Array<keyof typeof E.SPP_AWARD>) {
    const n = t[k] ?? 0;
    if (n) parts.push(`${n > 1 ? `${n}× ` : ''}${E.SPP_LABEL[k]}`);
  }
  return parts.join(', ');
}

type LeaguePostGameChoices = {
  journeymen: Partial<Record<TeamId, HTMLInputElement[]>>;
  plagueHires: Partial<Record<TeamId, HTMLInputElement>>;
  absences: Partial<Record<TeamId, HTMLInputElement[]>>;
};

export function renderPostGame(app: App): HTMLElement {
  const g = app.game;
  if (g.variant === 'sevens') return renderSevensPostGame(app);
  const m = g.match!;
  const cpu = m.options.computer?.team as TeamId | undefined;
  const box = h('div', { class: 'postgame' }, h('h4', null, 'League post-game'));
  const key = E.matchKey(g);
  const choices: LeaguePostGameChoices = { plagueHires: {}, absences: {}, journeymen: {} };
  for (const team of ['A', 'B'] as TeamId[]) {
    const rows = E.postGameSpp(g, team);
    const name = g.teams[team].name;
    box.appendChild(h('div', { class: 'section-label' }, `${name}${cpu === team ? ' (computer)' : ''}`));
    box.appendChild(
      rows.length
        ? h('table', { class: 'roster small sppTable', id: `spp-${team}` }, h('thead', null, h('tr', null, h('th', null, 'Player'), h('th', null, 'Earned'), h('th', null, 'SPP'))), h('tbody', null, rows.map((r) => h('tr', null, h('td', null, `#${r.number} ${r.name}`), h('td', null, sppText(r.tally as Record<string, number>)), h('td', null, String(r.total))))))
        : h('p', { class: 'small muted' }, 'No Star Player Points earned yet.'),
    );
    if (m.mirror?.team === team) {
      box.appendChild(h('p', { class: 'small muted', id: `mirror-${team}` }, `${name} is Player 2’s match copy of the same saved team: nothing from it is added to the saved team.`));
      continue;
    }
    const def = teamCache.get(m.teamIds[team]);
    if (def) {
      const rows = g.players.filter(p => p.team === team && !p.star && !p.journeyman && !p.mercenary && p.defId && def.players.some(q => q.id === p.defId))
        .flatMap(p => E.leagueInjuriesFor(p).filter(injury => injury.result !== 'Badly Hurt').map(injury => {
          const detail = injury.result === 'Lasting Injury'
            ? (injury.characteristic ? injury.characteristic.toUpperCase() : 'Missing injury die') : '';
          return h('li', null, `#${p.number} ${p.name}`, ' — ', injury.result, detail ? ' · ' : '', detail);
        }));
      if (rows.length) box.appendChild(h('div', { class: 'league-injuries' },
        h('b', null, 'Roster injuries'), h('ul', { class: 'medical-choices' }, rows)));
    }
    if (def && !m.sppApplied?.[team] && m.missedForInjury?.[team] === undefined) {
      const played = new Set(g.players.filter(p => p.team === team && !p.star && !p.journeyman && !p.mercenary).map(p => p.defId));
      const absent = def.players.filter(p => p.unavailable && !played.has(p.id));
      if (absent.length) {
        const group = h('fieldset', { class: 'legacy-absences' }, h('legend', null, 'Who served an injury absence in this game?'),
          h('p', { class: 'small muted' }, 'This old match has no pre-game absence list. Clear a tick to keep that player unavailable.'));
        choices.absences[team] = absent.map(p => {
          const check = h('input', { type: 'checkbox', checked: true, value: p.id });
          group.appendChild(h('label', null, check, ` #${p.number} ${p.name} `));
          return check;
        });
        box.appendChild(group);
      }
    }
    const raised = def && !m.sppApplied?.[team] ? E.raisedHireCandidates(def, g, team) : [];
    if (raised.length) {
      box.appendChild(h('p', { class: 'small', id: `raised-${team}` },
        h('b', null, 'Masters of Undeath: '),
        `Free hires on this team sheet: ${raised.map(p => `#${p.number} ${p.position}`).join(', ')} (p.155).`));
    }
    const offer = def && !m.sppApplied?.[team] ? E.plagueHireOffer(def, g, team) : undefined;
    if (offer) {
      const checkbox = h('input', { type: 'checkbox', disabled: !!offer.reason }) as HTMLInputElement;
      choices.plagueHires[team] = checkbox;
      box.appendChild(h('p', { class: 'small' }, h('label', null, checkbox,
        ` Hire #${offer.player.number} ${offer.position.name} for ${offer.position.cost.toLocaleString('en-GB')} gp (Plague Ridden, p.133).`),
        offer.reason ? h('span', { class: 'muted' }, ` ${offer.reason}`) : null));
    }
    const contracts = def && !m.sppApplied?.[team] ? E.journeymanHireOffers(def, g, team) : [];
    if (contracts.length) {
      const hires = h('fieldset', { class: 'journeyman-hires' }, h('legend', null, 'Hire Journeymen'));
      const sideKey = `${key}:${team}`;
      const selected = selectedJourneymen.get(sideKey) ?? new Set<string>();
      choices.journeymen[team] = contracts.map(({ player, price }) => {
        const check = h('input', { type: 'checkbox', value: player.id, checked: selected.has(player.id),
          onchange: (e: Event) => {
            if ((e.target as HTMLInputElement).checked) selected.add(player.id);
            else selected.delete(player.id);
            if (selected.size) selectedJourneymen.set(sideKey, selected);
            else selectedJourneymen.delete(sideKey);
          },
        });
        const spp = E.sppTotal(m.spp?.[player.id], g.teams[team].specialRules);
        const wounds = E.leagueInjuriesFor(player).flatMap(w => [w.result, ...(w.gettingEven ? [`Hatred (${w.gettingEven})`] : [])]);
        hires.appendChild(h('label', { class: 'check' }, check, ` #${player.number} ${player.name} · ${price.toLocaleString('en-GB')} gp · ${spp} SPP`,
          ...wounds.map(wound => h('span', { class: 'muted' }, ' · ', wound))));
        return check;
      });
      box.appendChild(hires);
    }
    const mvp = m.mvp?.[team];
    if (mvp) {
      const p = E.getPlayer(g, mvp);
      box.appendChild(h('p', { class: 'small good', id: `mvp-done-${team}` }, `Most Valuable Player: #${p.number} ${p.name} (+4 SPP).`));
      continue;
    }
    const eligible = E.mvpEligible(g, team);
    const nkey = `${key}:${team}`;
    let sel = nominations.get(nkey);
    if (!sel) nominations.set(nkey, (sel = new Set(E.defaultMvpNominees(g, team))));
    const chosen = sel;
    const nominees = eligible.filter((p) => chosen.has(p.id)).map((p) => p.id);
    const roll = h(
      'button',
      {
        class: 'btn small primary',
        id: `mvp-roll-${team}`,
        disabled: !nominees.length || nominees.length > 6,
        onclick: () => app.runSimple({ kind: 'mvp', team, nominees }, cpu === team ? 'computer' : 'human'),
      },
      `Roll D6 for ${name}'s MVP`,
    );
    if (cpu === team) {
      box.appendChild(h('p', { class: 'small' }, `The computer nominates: ${nominees.map((id, i) => `${i + 1} #${E.getPlayer(g, id).number}`).join(', ')}. `, roll));
      continue;
    }
    box.appendChild(
      h(
        'div',
        { class: 'mvpnominate small' },
        h('span', null, `Nominate up to six players who played (numbered 1–6 in this order), then roll: `),
        h(
          'div',
          { class: 'chips' },
          eligible.map((p) =>
            h(
              'label',
              { class: 'chip check', title: `#${p.number} ${p.name} (${p.position})` },
              h('input', {
                type: 'checkbox',
                checked: chosen.has(p.id),
                disabled: !chosen.has(p.id) && chosen.size >= 6,
                onchange: (e: Event) => {
                  if ((e.target as HTMLInputElement).checked) chosen.add(p.id);
                  else chosen.delete(p.id);
                  app.emit();
                },
              }),
              ` #${p.number}`,
            ),
          ),
        ),
        roll,
        nominees.length > 6 ? h('span', { class: 'warn' }, ' At most six.') : null,
      ),
    );
  }
  const both = !!((m.mvp?.A || m.mirror?.team === 'A') && (m.mvp?.B || m.mirror?.team === 'B'));
  const applied = !!(m.sppApplied?.A && m.sppApplied?.B);
  if (applied) {
    box.appendChild(
      h(
        'p',
        { class: 'small good', id: 'spp-applied' },
        m.mirror ? 'Player 1’s league results have been saved. ' : 'Both teams’ league results have been saved. ',
        h('button', { class: 'btn small', onclick: () => app.set({ screen: 'teams', teamKind: 'league', teamEdit: null }) }, 'Open Teams'),
      ),
    );
  } else {
    box.appendChild(
      h(
        'div',
        { class: 'btnrow' },
        h('button', { class: 'btn primary', id: 'spp-apply', disabled: !both || leagueSaving.has(key), title: both ? '' : 'Roll both MVPs first', onclick: () => void applySpp(app, choices) }, 'Save league results to teams'),
        !both ? h('span', { class: 'small muted' }, 'Roll both MVPs first.') : null,
      ),
    );
  }
  return box;
}

const leagueSaving = new Set<string>();
const sevensSaving = new Set<string>();
const primaryDrafts = new Map<string, { player?: string; category?: SkillCat; skills: string[] }>();

function renderSevensPostGame(app: App): HTMLElement {
  const g = app.game;
  const m = g.match!;
  const key = E.matchKey(g);
  const box = h('div', { class: 'postgame', id: 'sevens-postgame' },
    h('h4', null, 'Sevens League post-game'),
    h('p', { class: 'small muted' }, 'Collect winnings, advance one player, then resolve professional offers. Spike! 22 pp.16–17.'),
  );
  for (const side of ['A', 'B'] as const) {
    const t = teamCache.get(m.teamIds[side]);
    box.appendChild(h('div', { class: 'section-label' }, g.teams[side].name));
    if (!t || m.mirror?.team === side) {
      box.appendChild(h('p', { class: 'small muted' }, m.mirror?.team === side ? 'The match copy is not added to the saved team.' : 'Saved League team unavailable.'));
      continue;
    }
    if (t.sevensLeague?.matches.includes(key)) {
      const mistake = t.sevensLeague.lastFixture?.key === key ? t.sevensLeague.lastFixture.expensiveMistake : undefined;
      box.appendChild(h('p', { class: 'good small' }, mistake ? `Post-game saved. Expensive Mistakes: rolled ${mistake.roll}, lost ${mistake.loss.toLocaleString()} gp.` : 'Post-game saved.'));
      continue;
    }
    const save = async (make: (current: TeamDef) => TeamDef) => {
      if (sevensSaving.has(t.id)) return;
      sevensSaving.add(t.id);
      app.emit();
      try {
        const current = teamCache.get(t.id);
        if (!current || current !== t) throw new Error('The team changed. Review the latest state.');
        const next = make(current);
        await saveTeam(app, next, false);
        if (teamCache.get(t.id) !== t && app.st.teamEdit?.id === next.id && !app.st.teamDirty) app.st.teamEdit = JSON.parse(JSON.stringify(next));
      } catch (e) {
        app.toast((e as Error).message, 'error');
      } finally {
        sevensSaving.delete(t.id);
        app.emit();
      }
    };
    const button = (label: string, make: (current: TeamDef) => TeamDef, disabled = false) =>
      h('button', { class: 'btn small', disabled: disabled || sevensSaving.has(t.id), onclick: () => void save(make) }, label);
    const p = t.sevensLeague?.pending;
    if (!p) {
      box.appendChild(button('Collect winnings and record injuries', (current) => E.startSevensPostgame(current, g, side, leagueDie)));
      continue;
    }
    if (p.key !== key) {
      box.appendChild(h('p', { class: 'warn small' }, 'Finish the previous fixture’s post-game first.'));
      continue;
    }
    box.appendChild(h('p', { class: 'small' }, `Winnings ${p.winnings.toLocaleString()} gp · Treasury ${E.sevensLeagueTreasury(t).toLocaleString()} gp · Dedicated Fans ${t.dedicatedFans}${p.fanRoll ? ` (rolled ${p.fanRoll})` : ''}`));
    if (p.offers) {
      if (p.advancement) {
        const q = E.sevensPostgamePlayers(t).find((x) => x.id === p.advancement?.player);
        box.appendChild(h('p', { class: 'small good' }, `${q?.name ?? 'The player'} gained ${E.SKILL_BY_ID[p.advancement.skill]?.name ?? p.advancement.skill} (+${p.advancement.value.toLocaleString()} gp).`));
      }
      const offers = p.offers.map((o) => {
        const ch = h('input', { type: 'checkbox' }) as HTMLInputElement;
        const q = t.players.find((x) => x.id === o.player);
        box.appendChild(h('label', { class: 'field' }, h('span', null, ch, ` Retain #${q?.number ?? '?'} ${q?.name ?? o.player} for ${o.price.toLocaleString()} gp (rolled ${o.roll}, value increases by 15,000 gp).`)));
        return { ch, id: o.player };
      });
      const count = (label: string, max: number) => {
        const field = h('input', { type: 'number', class: 'num', value: '0', min: '0', max: String(max) }) as HTMLInputElement;
        return { label: h('label', { class: 'field' }, label, field), field };
      };
      const roster = t.rosterId ? E.ROSTER_BY_ID[t.rosterId] : undefined;
      const hires = (roster?.positions ?? []).map((pos) => ({ pos: pos.id, ...count(`${pos.name} · ${pos.cost.toLocaleString()} gp`, 11) }));
      const jm = p.journeymen.map((q) => {
        const field = h('input', { type: 'checkbox' }) as HTMLInputElement;
        return { q, field, label: h('label', { class: 'field' }, h('span', null, field, ` Hire Journeyman #${q.number} ${q.position} for ${E.playerValue(t, q).toLocaleString()} gp`)) };
      });
      const special = (p.specialHires ?? []).map(({ player, price }) => {
        const field = h('input', { type: 'checkbox' }) as HTMLInputElement;
        return { id: player.id, field, label: h('label', { class: 'field' }, h('span', null, field, ` Hire recruited ${player.position} · ${price ? price.toLocaleString() + ' gp' : 'free'}`)) };
      });
      const rr = count('Extra Team Re-rolls · 100,000 gp each', Math.max(0, E.SEVENS_DRAFT.maxRerolls - t.rerolls));
      const coaches = count('Assistant Coaches · 20,000 gp each', Math.max(0, 3 - t.assistantCoaches));
      const cheer = count('Cheerleaders · 20,000 gp each', Math.max(0, 3 - t.cheerleaders));
      const apo = h('input', { type: 'checkbox', disabled: t.apothecary || !roster?.apothecary }) as HTMLInputElement;
      box.appendChild(h('details', null, h('summary', null, 'Optional hires before Expensive Mistakes'),
        ...jm.map((x) => x.label), ...special.map((x) => x.label), ...hires.map((x) => x.label), rr.label, coaches.label, cheer.label,
        h('label', { class: 'field' }, h('span', null, apo, ' Apothecary · 80,000 gp'))));
      box.appendChild(button('Save post-game', (current) => {
        const number = (field: HTMLInputElement) => {
          const n = Number(field.value);
          if (!Number.isInteger(n) || n < 0 || n > Number(field.max)) throw new Error('Choose a valid hire quantity.');
          return n;
        };
        return E.finishSevensPostgame(current, offers.filter(({ ch }) => ch.checked).map(({ id }) => id), leagueDie, {
          positions: hires.flatMap(({ pos, field }) => Array<string>(number(field)).fill(pos)),
          journeymen: jm.filter((x) => x.field.checked).map((x) => x.q.id),
          specialHires: special.filter((x) => x.field.checked).map((x) => x.id),
          rerolls: number(rr.field), assistantCoaches: number(coaches.field), cheerleaders: number(cheer.field), apothecary: apo.checked,
        });
      }));
      continue;
    }
    if (p.secondary) {
      const q = E.sevensPostgamePlayers(t).find((x) => x.id === p.secondary?.player)!;
      box.appendChild(h('p', { class: 'small' }, `Selected player: #${q.number} ${q.name}`));
      box.appendChild(h('div', { class: 'btnrow' }, p.secondary.choices
        ? p.secondary.choices.map((skill) => {
            const choice = button(`Take ${E.SKILL_BY_ID[skill]?.name ?? skill}`, (current) => E.sevensAdvance(current, { kind: 'secondary', skill }, leagueDie));
            const icon = skillArtIcon(skill);
            if (icon) choice.prepend(icon);
            return choice;
          })
        : E.sevensAdvancementCategories(t, q, 'secondary').map((cat) => button(`Roll ${E.CAT_NAME[cat]}`, (current) => E.sevensSecondarySkills(current, cat, leagueDie)))));
      continue;
    }
    const eligible = E.sevensPostgamePlayers(t).filter((q) => p.eligible.includes(q.id));
    const primaries = eligible.filter((q) => E.sevensAdvancementCategories(t, q, 'primary').length);
    const secondary = eligible.some((q) => E.sevensAdvancementCategories(t, q, 'secondary').length);
    if (!primaries.length && !secondary) {
      box.appendChild(button('Continue with no eligible player', (current) => E.sevensAdvance(current, null, leagueDie)));
      continue;
    }
    const draftKey = `${key}:${t.id}`;
    const draft = primaryDrafts.get(draftKey) ?? { skills: [] };
    primaryDrafts.set(draftKey, draft);
    const select = (placeholder: string, choices: Array<[string, string]>, value: string | undefined, change: (v: string) => void) =>
      h('select', { onchange: (e: Event) => { change((e.target as HTMLSelectElement).value); app.emit(); } },
        h('option', { value: '', selected: !value }, placeholder),
        choices.map(([id, name]) => h('option', { value: id, selected: value === id }, name)));
    if (primaries.length) {
      const player = primaries.find((q) => q.id === draft.player);
      box.appendChild(select('Choose player for Primary skill', primaries.map((q) => [q.id, `#${q.number} ${q.name}`]), draft.player,
        (v) => { draft.player = v; draft.category = undefined; draft.skills = []; }));
      if (player) {
        box.appendChild(select('Choose category', E.sevensAdvancementCategories(t, player, 'primary').map((cat) => [cat, E.CAT_NAME[cat]]), draft.category,
          (v) => { draft.category = v as SkillCat || undefined; draft.skills = []; }));
        if (draft.category) {
          const skills = E.sevensSkills(player, draft.category);
          for (const [i, coach] of ['Your first nomination', 'Opponent nomination', 'Your second nomination'].entries()) {
            const picker = select(coach, skills.filter((id) => !draft.skills.some((other, j) => i !== j && id === other))
              .map((id) => [id, E.SKILL_BY_ID[id]?.name ?? id]), draft.skills[i], (v) => { draft.skills[i] = v; });
            box.appendChild(h('span', null, picker, skillSelectPreview(picker)));
          }
          box.appendChild(button('Roll D3 for the Primary skill', (current) => E.sevensAdvance(current,
            { kind: 'primary', player: player.id, category: draft.category!, nominees: [draft.skills[0], draft.skills[1], draft.skills[2]] }, leagueDie),
          !draft.skills[0] || !draft.skills[1] || !draft.skills[2]));
        }
      }
    }
    if (secondary) box.appendChild(button('Randomly select a player for a Secondary skill', (current) => E.sevensSecondaryPlayer(current, leagueDie)));
  }
  return box;
}

async function applySpp(app: App, choices: LeaguePostGameChoices) {
  const g = app.game;
  const key = E.matchKey(g);
  if (leagueSaving.has(key)) return;
  leagueSaving.add(key);
  app.emit();
  try {
    await writeLeagueResults(app, g, choices);
  } finally {
    leagueSaving.delete(key);
    app.emit();
  }
}

async function writeLeagueResults(app: App, g: App['game'], choices: LeaguePostGameChoices) {
  const m = g.match!;
  const done: string[] = [];
  const flags: Partial<Record<TeamId, boolean>> = { ...(m.sppApplied ?? {}) };
  for (const team of ['A', 'B'] as TeamId[]) {
    if (flags[team]) continue;
    // V5.5: Player 2's copy of the same saved team is never written back (the saved team gets Player 1's side only).
    if (m.mirror?.team === team) {
      flags[team] = true;
      continue;
    }
    const def = teamCache.get(m.teamIds[team]);
    if (!def) {
      app.toast(`The saved team “${g.teams[team].name}” was not found (renamed or deleted?): its league results could not be saved.`, 'error');
      continue;
    }
    try {
      const opts = { hirePlague: choices.plagueHires[team]?.checked ?? false,
        journeymen: choices.journeymen[team]?.filter(check => check.checked).map(check => check.value),
        servedAbsences: choices.absences[team]?.filter(check => check.checked).map(check => check.value) };
      const result = await saveLeagueResult(app, def.id, E.matchKey(g), current => E.applyMatchSpp(current, g, team, opts));
      flags[team] = true;
      selectedJourneymen.delete(`${E.matchKey(g)}:${team}`);
      if (!result) continue;
      const { team: updated, added, hired, plagueHire } = result;
      done.push(`${updated.name}: ${added.length ? added.map((a) => `${a.name} +${a.spp}`).join(', ') : 'no SPP'}${hired.length ? `; hired for free (Masters of Undeath): ${hired.join(', ')}` : ''}${plagueHire ? `; hired ${plagueHire}` : ''}`);
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  }
  if (app.game !== g) return;
  const ns = E.cloneState(g);
  ns.match!.sppApplied = flags;
  app.st.game = ns;
  app.st.dirty = true;
  if (done.length) app.toast(`League results saved — ${done.join(' · ')}.`);
  app.emit();
}

// ---------------------------------------------------------------------------
// The Advance dialog (team editor, League teams)
// ---------------------------------------------------------------------------

const KINDS: AdvKind[] = ['randomPrimary', 'primary', 'secondary', 'characteristic'];

function title(n: number): string {
  return n ? E.ADVANCEMENT_TITLES[n - 1] : 'Rookie';
}

export function advanceButton(app: App, t: TeamDef, p: TeamPlayerDef): HTMLElement | null {
  const cats = E.playerCategories(t, p);
  const ap = { ...p, primary: cats.primary, secondary: cats.secondary };
  const can = KINDS.some((k) => !E.advancementBlocked(ap, k)) || !!p.pendingAdvance;
  const must = E.mustAdvance(ap);
  // Shown only when an advancement can be taken (a disabled button in every row would only add noise).
  if (!can) return null;
  return h(
    'button',
    {
      class: `btn small ${must ? 'primary' : 'ghost'}`,
      'data-advance': p.id,
      title: must ? 'Enough SPP for a Characteristic Improvement: must take an advancement before the next game (p.96)' : 'Spend Star Player Points (p.97)',
      onclick: (e: Event) => {
        e.stopPropagation();
        app.set({ modal: { kind: 'advance', playerId: p.id } });
      },
    },
    must ? 'Advance!' : 'Advance',
  );
}

function skillOption(id: string) {
  const d = E.SKILL_BY_ID[id];
  const note = d.support === 'unsupported' ? ' — not in this app yet' : d.support === 'partial' ? ' — partly in this app' : d.support === 'noEffect' ? ' — no effect in this app' : '';
  return h('option', { value: id }, `${d.name}${note}`);
}

/** A category + skill picker with a Take button. */
function skillPicker(ap: { skills: Array<{ id: string }> }, cats: SkillCat[], label: string, take: (cat: SkillCat, id: string) => void, id: string): HTMLElement {
  let catSel: HTMLSelectElement;
  let skillSel: HTMLSelectElement;
  let preview: HTMLElement | undefined;
  const fill = () => {
    const cat = catSel.value as SkillCat;
    skillSel.replaceChildren(...E.eligibleSkills(ap, cat).map(skillOption));
    if (preview) preview.replaceChildren(...[skillArtIcon(skillSel.value)].filter((icon): icon is HTMLElement => icon !== null));
  };
  const usable = cats.filter((c) => E.eligibleSkills(ap, c).length);
  catSel = h('select', { class: 'small', onchange: fill }, usable.map((c) => h('option', { value: c }, E.CAT_NAME[c]))) as HTMLSelectElement;
  skillSel = h('select', { class: 'small', id: `${id}-skill` }) as HTMLSelectElement;
  fill();
  preview = skillSelectPreview(skillSel);
  return h(
    'span',
    { class: 'btnrow tight', id },
    catSel,
    skillSel,
    preview,
    h('button', { class: 'btn small primary', disabled: !usable.length, onclick: () => skillSel.value && take(catSel.value as SkillCat, skillSel.value) }, label),
  );
}

export function advanceModal(app: App, playerId: string): HTMLElement {
  const t = app.st.teamEdit;
  const p = t?.players.find((x) => x.id === playerId);
  if (!t || !p) return shell(app, 'Advance', [h('p', null, 'This player is not in the team being edited.')]);
  const cats = E.playerCategories(t, p);
  const ap = { ...p, primary: cats.primary, secondary: cats.secondary };
  const n = p.advancements?.length ?? 0;
  const commit = async (choice: AdvancementChoice) => {
    try {
      const out = E.applyAdvancement(ap, choice);
      Object.assign(p, out);
      if (cats.fromRoster) {
        delete p.primary;
        delete p.secondary;
      }
      delete p.pendingAdvance;
      const rec = out.advancements![out.advancements!.length - 1];
      await saveTeam(app, t, false);
      app.toast(`#${p.number} ${p.name}: ${rec.skill ? E.SKILL_BY_ID[rec.skill].name : `+1 ${E.CHAR_LABEL[rec.char as CharKey]}`} (${rec.spp} SPP; value +${rec.value.toLocaleString('en-GB')} gp).`);
      app.set({ modal: null });
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
  };
  const persistPending = async (pend: NonNullable<TeamPlayerDef['pendingAdvance']>) => {
    p.pendingAdvance = pend;
    await saveTeam(app, t, false);
    app.emit();
  };
  const head = h(
    'p',
    null,
    h('b', null, `#${p.number} ${p.name}`),
    ` — ${p.position} · ${p.spp ?? 0} SPP · ${n} advancement${n === 1 ? '' : 's'} (${title(n)}) · Primary ${cats.primary.join(' ') || '–'} · Secondary ${cats.secondary.join(' ') || '–'}`,
  );
  const body: Array<HTMLElement | null> = [head];
  if (E.mustAdvance(ap)) body.push(h('p', { class: 'small warn' }, 'Enough SPP for a Characteristic Improvement: this player must take an advancement before the next game (it does not have to be a Characteristic, p.96).'));
  const pend = p.pendingAdvance;
  if (pend?.kind === 'randomPrimary') {
    const rolls = pend.rolls.map(([a, b]) => `${a}-${b} ${E.SKILL_BY_ID[E.skillFromTable(pend.cat, a, b)].name}`).join(' · ');
    body.push(h('p', null, `Random ${E.CAT_NAME[pend.cat]} skill — rolled ${rolls}${pend.rolls.length > 2 ? ' (a skill the player has or cannot use is rolled again)' : ''}.`));
    body.push(
      h(
        'div',
        { class: 'btnrow', id: 'adv-choices' },
        pend.choices.map((id) => h('button', { class: 'btn primary', onclick: () => void commit({ kind: 'randomPrimary', cat: pend.cat, skill: id, rolls: pend.rolls }) }, skillArtIcon(id), `Take ${E.SKILL_BY_ID[id].name}${E.SKILL_BY_ID[id].support === 'unsupported' ? ' (not in this app yet)' : ''}`)),
      ),
    );
    body.push(h('p', { class: 'small muted' }, `Costs ${E.advancementCost(ap, 'randomPrimary')} SPP. The dice are kept with the player until you choose.`));
    return shell(app, 'Advance: random Primary skill', body);
  }
  if (pend?.kind === 'characteristic') {
    const opts = E.charOptions(ap, pend.d8);
    const row = E.CHAR_TABLE[pend.d8].map((c) => E.CHAR_LABEL[c]).join(' / ');
    body.push(h('p', null, `Characteristic Improvement — D8: ${pend.d8} (${pend.d8 === 8 ? 'any' : row}).`));
    const show = (c: CharKey) => {
      const v = p[c];
      if (c === 'ag' || c === 'pa') return `${E.CHAR_LABEL[c]} ${v}+ → ${(v as number) - 1}+`;
      if (c === 'av') return `AV ${v}+ → ${(v as number) + 1}+`;
      return `${E.CHAR_LABEL[c]} ${v} → ${(v as number) + 1}`;
    };
    body.push(
      opts.length
        ? h('div', { class: 'btnrow', id: 'adv-chars' }, opts.map((c) => h('button', { class: 'btn primary', 'data-char': c, onclick: () => void commit({ kind: 'characteristic', d8: pend.d8, char: c }) }, show(c))))
        : h('p', { class: 'small warn' }, 'None of these can be improved further (at most twice each, never past the maximum, p.37): take a skill instead.'),
    );
    body.push(h('p', { class: 'small' }, 'Or a skill instead (the SPP are spent either way, p.97):'));
    if (cats.primary.length) body.push(skillPicker(ap, cats.primary, 'Take (Primary)', (cat, id) => void commit({ kind: 'characteristic', d8: pend.d8, skill: id, cat, as: 'primary' }), 'adv-inst-primary'));
    if (cats.secondary.length) body.push(skillPicker(ap, cats.secondary, 'Take (Secondary)', (cat, id) => void commit({ kind: 'characteristic', d8: pend.d8, skill: id, cat, as: 'secondary' }), 'adv-inst-secondary'));
    return shell(app, 'Advance: Characteristic Improvement', body);
  }
  const rows = KINDS.map((k) => {
    const cost = E.advancementCost(ap, k);
    const why = E.advancementBlocked(ap, k);
    let action: HTMLElement | null = null;
    if (!why) {
      if (k === 'randomPrimary')
        action = h(
          'span',
          { class: 'btnrow tight', id: 'adv-random' },
          cats.primary
            .filter((c) => E.eligibleSkills(ap, c).length)
            .map((c) =>
              h(
                'button',
                {
                  class: 'btn small',
                  onclick: () => {
                    const r = E.rollRandomSkill(ap, c, () => leagueDie(6));
                    void persistPending({ kind: 'randomPrimary', cat: c, rolls: r.rolls, choices: r.choices });
                  },
                },
                `Roll ${E.CAT_NAME[c]}`,
              ),
            ),
        );
      else if (k === 'primary') action = skillPicker(ap, cats.primary, 'Take', (cat, id) => void commit({ kind: 'primary', cat, skill: id }), 'adv-primary');
      else if (k === 'secondary') action = skillPicker(ap, cats.secondary, 'Take', (cat, id) => void commit({ kind: 'secondary', cat, skill: id }), 'adv-secondary');
      else action = h('button', { class: 'btn small', id: 'adv-d8', onclick: () => void persistPending({ kind: 'characteristic', d8: leagueDie(8) }) }, 'Roll D8');
    }
    return h('tr', null, h('td', null, E.ADV_KIND_LABEL[k]), h('td', null, cost === null ? '–' : `${cost} SPP`), h('td', null, why ? h('span', { class: 'small muted' }, why) : action));
  });
  body.push(h('table', { class: 'roster small advtable' }, h('tbody', null, rows)));
  body.push(h('p', { class: 'small muted' }, 'Costs by the number of advancements already taken (Advancement Table, p.97). Skills come from the Skill Table (p.121); a skill the player has or cannot use is never offered. Elite Skills (Block, Dodge, Guard, Mighty Blow) add 10,000 gp more to the player’s value.'));
  if (p.advancements?.length)
    body.push(
      h(
        'p',
        { class: 'small' },
        'Taken: ',
        p.advancements.map((a, i) => `${i + 1}. ${a.skill ? E.SKILL_BY_ID[a.skill]?.name ?? a.skill : `+1 ${E.CHAR_LABEL[a.char as CharKey]}`} (${a.spp} SPP)`).join(' · '),
      ),
    );
  return shell(app, 'Advance', body, true);
}
