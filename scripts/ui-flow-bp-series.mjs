// Run against the built web app with node scripts/ui-flow-bp-series.mjs.
// Add --shootout for the opening-game shoot-out, --preview for the profile and keyboard, or --timer for timeout checks.
import assert from 'node:assert/strict';
import { open } from './ui-helpers.mjs';

const { browser, page, errors } = await open({ home: true, width: process.argv.includes('--mobile') ? 390 : undefined });
const other = team => team === 'A' ? 'B' : 'A';
const fallback = 'fallback';
const stepLocator = page.locator('[data-bp-step]');
const timeout = 180_000;

function card(id) {
  return page.locator(`[data-bp-card="${id}"]`);
}

function series() {
  return page.evaluate(() => window.bloodboard.bp.series);
}

async function step() {
  return stepLocator.evaluateAll(elements => {
    const active = elements.find(el => el.dataset.team && ['ban', 'pick', 'bench'].includes(el.dataset.bpStep));
    return active ? { kind: active.dataset.bpStep, team: active.dataset.team } : null;
  });
}

async function choose(id) {
  const button = id === fallback ? page.locator('#bp-fallback') : card(id);
  await button.click({ timeout: 10_000 });
  await page.locator('#bp-lock').click({ timeout: 10_000 });
}

async function draftRound(first, picks, bans, benches = {}) {
  const second = other(first);
  const main = [
    ['ban', first], ['ban', second], ['pick', first], ['pick', second], ['pick', second],
    ['pick', first], ['pick', first], ['pick', second], ['ban', second], ['ban', first],
    ['pick', second], ['pick', first], ['pick', first], ['pick', second],
    ['pick', second], ['pick', first], ['pick', first], ['pick', second],
  ];
  for (const [kind, team] of main) {
    assert.deepEqual(await step(), { kind, team });
    const id = kind === 'ban' ? bans.shift() : picks[team].shift();
    if (kind === 'ban' && !id) await page.locator('#bp-pass').click();
    else await choose(id);
  }
  for (let i = 0; i < 10; i++) {
    const turn = await step();
    if (!turn) break;
    assert.equal(turn.kind, 'bench');
    const next = benches[turn.team]?.shift();
    if (next) await choose(next);
    else await page.locator('#bp-pass').click();
  }
  await page.locator('#bp-start').waitFor();
  assert.equal((await series()).phase, 'ready');
}

async function match(seed, round, playerCounts, expected = {}) {
  // Give the public Start button deterministic pre-game dice while leaving the match and its AI untouched.
  await page.evaluate(seed => {
    const random = Math.random;
    Math.random = () => seed / 2 ** 31;
    document.querySelector('#bp-start').addEventListener('click', () => {
      queueMicrotask(() => { Math.random = random; });
    }, { once: true });
    const app = window.bloodboard;
    app.st.animate = false;
    app.st.pauseDice = false;
    app.st.computer.speed = 'instant';
    app.st.computer.explain = false;
  }, seed);
  await page.locator('#bp-start').click();
  await page.waitForFunction(() => window.bloodboard.st.screen === 'board');
  const setup = await page.evaluate(() => {
    const g = window.bloodboard.game;
    return {
      variant: g.variant,
      seed: g.rng.seed,
      coaches: Object.values(g.match.options.coaches).map(coach => coach.ai),
      overtime: g.match.options.overtime,
      counts: ['A', 'B'].map(team => g.players.filter(p => p.team === team).length),
      opening: g.match.options.bpOpening,
    };
  });
  assert.equal(setup.variant, 'sevens');
  assert.equal(setup.seed, seed);
  assert.deepEqual(setup.coaches, ['bloodboard-balanced', 'bloodboard-balanced']);
  assert.deepEqual(setup.counts, playerCounts);
  assert.equal(setup.overtime, true, 'each game can go to extra time');
  assert.deepEqual(setup.opening, { A: [1, 2, 3, 4, 5, 6, 7], B: [1, 2, 3, 4, 5, 6, 7] });
  try {
    await page.locator('#bp-settle').waitFor({ timeout });
  } catch (error) {
    const last = await page.evaluate(() => {
      const g = window.bloodboard.game;
      return { phase: g.phase, active: g.turn.active, half: g.match?.half, pending: g.pending?.request.type,
        score: [g.teams.A.score, g.teams.B.score], log: g.log.slice(-4).map(e => e.title) };
    });
    throw new Error(`Game ${round} stalled: ${JSON.stringify(last)}`, { cause: error });
  }
  const played = await page.evaluate(() => {
    const g = window.bloodboard.game;
    const opening = {};
    for (const { input } of g.log) {
      if (input?.kind !== 'setupTeam' || opening[input.team]) continue;
      opening[input.team] = Object.keys(input.positions).filter(id => input.positions[id]);
    }
    return { phase: g.phase, half: g.match.half, result: g.match.result, decisions: g.log.length, opening, issues: window.BloodboardEngine.validateState(g) };
  });
  assert.equal(played.phase, 'fullTime');
  assert.ok(played.decisions >= 20, 'both coaches played a whole game');
  assert.deepEqual(played.issues, []);
  for (const team of ['A', 'B']) {
    assert.deepEqual(played.opening[team].sort(), Array.from({ length: 7 }, (_, i) => team + (i + 1)));
  }
  if (expected.winner) assert.equal(played.result.winner, expected.winner);
  if (expected.half) assert.equal(played.half, expected.half);
  assert.ok(['A', 'B'].includes(played.result.winner), 'every game decides a winner');
  if (expected.shootout) {
    const { penalties } = played.result;
    assert.equal(played.result.score.A, played.result.score.B, 'the score is still tied after extra time');
    assert.equal(penalties.A + penalties.B, 5);
    assert.equal(played.result.winner, penalties.A > penalties.B ? 'A' : 'B');
  }
  await page.locator('#bp-settle').click();
  const settled = await series();
  assert.equal(settled.round, round);
  assert.equal(settled.results.length, round);
  assert.equal(settled.results.at(-1).winner, played.result.winner);
  assert.deepEqual(settled.results.at(-1).score, played.result.score);
  assert.deepEqual(settled.results.at(-1).shootout, played.result.penalties);
  const extraTime = played.half === 3 ? ', extra time' : '';
  const penalties = played.result.penalties ? `, shoot-out ${played.result.penalties.A}–${played.result.penalties.B}` : '';
  console.log(`PASS game ${round}, ${played.result.score.A}–${played.result.score.B}, winner ${played.result.winner}${extraTime}${penalties}, ${played.decisions} engine actions`);
  return settled;
}

async function playMixedSeries(first) {
  await page.locator('#bp-search').fill('Akhorne');
  assert.ok(await card('star:akhorne').isVisible());
  assert.equal(await card('star:griff').count(), 0);
  await page.locator('#bp-search').fill('');

  await draftRound(first, {
    A: ['star:morgNThorg', 'star:mightyZug', 'star:ivar', 'star:griff', 'star:hakflem', 'star:karla', 'position:human:blitzer'],
    B: Array(7).fill(fallback),
  }, ['star:akhorne', 'star:barik', 'star:glart', 'star:bilerot'], {
    A: ['position:human:thrower'],
    B: [fallback],
  });
  const lineup = number => page.locator(`[data-bp-lineup="A:${number}"]`);
  await lineup(7).click();
  await lineup(8).click();
  assert.ok((await page.evaluate(() => window.bloodboard.bp.opening.A)).includes(8));
  await lineup(8).click();
  await lineup(7).click();
  await page.locator('[data-bp-reroll="A:1"]').click();
  assert.equal((await series()).rerolls.A, 1);
  await page.locator('[data-bp-reroll="A:-1"]').click();
  const afterOne = await match(14103, 1, [8, 8], { winner: 'A' });
  assert.deepEqual(afterOne.results[0].spent, { A: 1_645_000, B: 120_000 });
  assert.deepEqual(afterOne.budget, { A: 1_355_000, B: 2_880_000 });
  assert.deepEqual(afterOne.wins, { A: 1, B: 0 });
  await page.reload();
  await page.locator('#mode-bp-series').click();
  assert.deepEqual((await series()).wins, afterOne.wins);
  await page.locator('#bp-next').click();
  assert.equal((await step()).team, other(first));
  assert.ok(await card('star:griff').isDisabled(), 'a selected star locks for both teams');
  assert.ok(await card('position:human:thrower').isDisabled(), 'a selected reserve also locks');
  assert.ok(await card('star:akhorne').isEnabled(), 'a ban by itself expires next game');

  await draftRound(other(first), {
    A: Array(7).fill(fallback),
    B: ['star:hthark', 'star:varag', 'star:skrorg', 'star:luthor', 'star:jeremiahKool', 'star:jordell', 'star:rumbelow'],
  }, ['star:akhorne', 'star:barik', 'star:glart', 'star:bilerot']);
  const afterTwo = await match(36097, 2, [7, 7], { winner: 'B' });
  assert.deepEqual(afterTwo.results[1].spent, { A: 105_000, B: 1_850_000 });
  assert.deepEqual(afterTwo.budget, { A: 1_250_000, B: 1_030_000 });
  assert.deepEqual(afterTwo.wins, { A: 1, B: 1 });
  await page.locator('#bp-next').click();
  assert.ok(await card('star:luthor').isDisabled());
  assert.ok(await card('star:griff').isDisabled());

  await draftRound((await step()).team, {
    A: [...Array(6).fill('position:lizardmen:saurus'), 'star:boa'],
    B: ['position:tombKings:tombGuardian', 'position:tombKings:tombGuardian', 'position:tombKings:tombGuardian',
      'position:tombKings:tombGuardian', 'position:human:lineman', 'position:human:lineman', 'position:human:lineman'],
  }, ['star:akhorne', 'star:barik', 'star:glart', 'star:bilerot']);
  const completed = await match(40621, 3, [7, 7], { winner: 'A', half: 3 });
  await page.locator('#bp-complete').waitFor();
  assert.equal(completed.phase, 'complete');
  assert.equal(completed.wins[completed.results[2].winner], 2);
  assert.deepEqual(completed.results[2].spent, { A: 720_000, B: 610_000 });
  assert.deepEqual(completed.budget, { A: 530_000, B: 420_000 });
  console.log('PASS complete three-game BO3, both-side manual BP, benches, carry-over budgets, and cross-game locks');
}

async function playShootout() {
  await draftRound((await step()).team, { A: Array(7).fill(fallback), B: Array(7).fill(fallback) }, []);
  const settled = await match(5, 1, [7, 7], { winner: 'A', half: 3, shootout: true });
  const winner = settled.results[0].winner;
  assert.equal(settled.phase, 'between');
  assert.equal(settled.wins[winner], 1);
  assert.equal(settled.wins[other(winner)], 0);
  await page.locator('#bp-next').waitFor();
  console.log('PASS the opening game settles after extra time and the shoot-out');
}

async function checkPreviews() {
  const before = await series();
  const preview = page.locator('#bp-preview');
  const lock = page.locator('#bp-lock');
  assert.ok(await lock.isDisabled());
  await page.keyboard.press('Enter');
  assert.deepEqual(await series(), before);
  await card('star:akhorne').click();
  assert.ok(await preview.isVisible());
  assert.ok(await preview.getByText('Blind Rage', { exact: true }).isVisible());
  assert.equal(await preview.locator('.bp-profile-stats dt').count(), 5);
  assert.ok((await preview.locator('[data-star-art]').boundingBox()).width >= 75);
  await preview.locator('summary').first().click();
  assert.ok(await preview.locator('details[open] p').isVisible());
  await page.keyboard.press('Escape');
  assert.ok(await preview.isHidden());
  assert.deepEqual(await series(), before);

  await card('star:crumbleberry+grak').click();
  assert.equal(await preview.locator('.bp-profile').count(), 2);
  assert.equal(await preview.locator('[data-star-art]').count(), 2);
  await page.locator('#bp-preview-close').click();
  assert.deepEqual(await series(), before);

  const list = page.locator('.bp-pool-list');
  const griff = card('star:griff');
  await griff.focus();
  const scroll = await list.evaluate(el => el.scrollTop);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator(':focus').getAttribute('id'), 'bp-lock');
  assert.ok(await preview.isVisible());
  assert.equal(await list.evaluate(el => el.scrollTop), scroll);
  assert.deepEqual(await series(), before);
  await page.keyboard.press('Enter');
  assert.deepEqual((await series()).bans[before.first], ['star:griff']);
  assert.equal(await page.locator(':focus').getAttribute('id'), 'bp-search');
  await page.keyboard.press('Enter');
  assert.equal((await series()).step, 1, 'Enter does not repeat the prior ban');
  await page.locator('#bp-pass').click();

  await page.locator('#bp-fallback').click();
  assert.ok(await preview.locator('[data-roster-art="snotling/lineman"]').isVisible());
  assert.ok(await card('position:snotling:lineman').locator('[data-roster-art="snotling/lineman"]').isVisible());
  assert.match(await preview.locator('.bp-preview-cost').textContent(), /2985k/);
  assert.ok(await preview.getByText('ST', { exact: true }).isVisible());
  assert.ok(await preview.getByText('15k', { exact: false }).first().isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (process.env.BB_BP_SCREENSHOT) {
    await page.evaluate(async () => {
      const source = new Image();
      source.src = document.querySelector('#bp-preview [data-roster-art] image').getAttribute('href');
      await source.decode();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.screenshot({ path: process.env.BB_BP_SCREENSHOT, fullPage: true });
  }
  await page.keyboard.press('Enter');
  assert.deepEqual((await series()).picks[before.first], ['position:snotling:lineman']);
  assert.ok(await preview.isHidden());
  console.log('PASS separate preview/lock, Enter, Escape, preserved scroll, paired Star portraits, Snotling profile and budget');
}

async function checkTimer() {
  const timer = page.locator('#bp-timer');
  const initial = await series();
  const first = initial.first;
  assert.match(await timer.textContent(), /^(29|30)s$/);

  await card('star:akhorne').click();
  await page.clock.fastForward(30_100);
  assert.deepEqual((await series()).bans[first], ['star:akhorne']);
  assert.deepEqual(await step(), { kind: 'ban', team: other(first) });

  await page.clock.fastForward(30_100);
  assert.deepEqual((await series()).bans[other(first)], []);
  assert.deepEqual(await step(), { kind: 'pick', team: first });

  await page.clock.fastForward(30_100);
  assert.deepEqual((await series()).picks[first], ['position:snotling:lineman']);
  assert.deepEqual(await step(), { kind: 'pick', team: other(first) });

  await page.clock.fastForward(21_000);
  await card('star:griff').click();
  await page.keyboard.press('Enter');
  assert.deepEqual((await series()).picks[other(first)], ['star:griff']);
  assert.ok(Number.parseInt(await timer.textContent()) <= 10, 'locking the first player does not restart a double-pick timer');
  await page.clock.fastForward(10_000);
  assert.deepEqual((await series()).picks[other(first)], ['star:griff', 'position:snotling:lineman']);
  assert.deepEqual(await step(), { kind: 'pick', team: first });
  console.log('PASS 30-second turns, timeout locks a preview, skip empty bans, and fill mandatory slots on the shared pick clock');
}

try {
  await page.evaluate(() => window.BroadboardLanguage.setLanguage('en'));
  if (process.argv.includes('--timer')) await page.clock.install();
  await page.locator('#mode-bp-series').click();
  await page.locator('#bp-series').waitFor();
  if (process.argv.includes('--timer')) await checkTimer();
  else if (process.argv.includes('--preview')) await checkPreviews();
  else if (process.argv.includes('--shootout')) await playShootout();
  else await playMixedSeries((await step()).team);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
