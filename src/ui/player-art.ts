import { s } from './dom';
import type { App } from './app';
import { E, type Coord, type GameState, type Player } from './engine-global';
import catalog from './art/catalog.json';
import { starAtlas, starFrame, starPresentation } from './star-art';
import { pitchViewPoint } from './pitch-view';

interface SpritePresentation {
  scale: number;
  facing: -1 | 1;
  anchorY?: number;
  emptyFrame?: string;
}

const rosterFrames = new Map<string, string>();
const legacyFrames = new Map<string, string>();
const spriteFrames: Record<string, readonly number[] | undefined> = catalog.frames;
const presentations = (catalog as typeof catalog & {
  presentations?: Record<string, SpritePresentation>;
}).presentations ?? {};
const positionLabel = (value: string) => value.trim().toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ');
for (const roster of E.ROSTERS) {
  for (const player of [...roster.positions, ...roster.retiredPositions ?? []]) {
    const label = positionLabel(player.name);
    const key = `${roster.id}/${player.id}`;
    rosterFrames.set(`${roster.id}/${label}`, key);
    if (!legacyFrames.has(label)) legacyFrames.set(label, key);
  }
}

export function rosterArtIcon(roster: string, position: string, size: number): SVGSVGElement | null {
  const key = roster + '/' + position;
  const frame = spriteFrames[presentations[key]?.emptyFrame ?? key];
  if (!frame) return null;
  return s('svg', {
    width: size, height: size, viewBox: frame.join(' '), 'aria-hidden': true,
    'data-roster-art': key, style: 'image-rendering:pixelated',
  }, s('image', { href: './sprites.webp', width: catalog.width, height: catalog.height }));
}

export function playerSpriteKey(player: Player, roster?: string): string | undefined {
  if (player.frog) return 'special/frog';
  if (player.star && (starFrame(player.star) || spriteFrames['star/' + player.star])) return 'star/' + player.star;
  const label = positionLabel(player.position);
  return (roster ? rosterFrames.get(`${roster}/${label}`) : undefined) ?? legacyFrames.get(label);
}

export function playerUsesBakedFootball(player: Player, game: GameState): boolean {
  if (player.stance !== 'standing' || game.ball.kind !== 'held' || game.ball.playerId !== player.id) return false;
  const key = playerSpriteKey(player, game.teams[player.team].rosterId);
  return !!(key && presentations[key]?.emptyFrame);
}

// Tight crops of the compact player atlas, with a small transparent margin.
const FRAMES = {
  lineman: [24, 50, 271, 260],
  blitzer: [347, 14, 256, 297],
  thrower: [639, 45, 272, 267],
  catcher: [950, 50, 284, 262],
  elf: [31, 333, 252, 287],
  dwarf: [324, 363, 293, 257],
  orc: [635, 333, 295, 287],
  goblin: [970, 372, 253, 248],
  skaven: [12, 652, 284, 279],
  lizard: [304, 637, 301, 294],
  undead: [643, 644, 261, 287],
  troll: [934, 644, 314, 288],
  caveSquig: [11, 1004, 286, 237],
  hopper: [314, 959, 274, 283],
  wrangler: [594, 999, 342, 247],
  beastman: [946, 956, 298, 286],
} as const;

// Only armour is dyed. Crop the tint to pads so hair, teeth and skin keep
// their original colours even when they share the armour's warm highlights.
const ARMOUR: Record<keyof typeof FRAMES, readonly [number, number, number, number]> = {
  lineman: [40, 117, 72, 76],
  blitzer: [369, 122, 67, 62],
  thrower: [839, 138, 56, 70],
  catcher: [1004, 144, 67, 62],
  elf: [86, 436, 62, 58],
  dwarf: [335, 414, 82, 86],
  orc: [651, 399, 106, 84],
  goblin: [995, 482, 71, 63],
  skaven: [55, 712, 77, 62],
  lizard: [353, 724, 96, 78],
  undead: [681, 722, 76, 61],
  troll: [1158, 699, 75, 76],
  caveSquig: [31, 1048, 81, 72],
  hopper: [327, 1083, 86, 84],
  wrangler: [615, 1054, 89, 91],
  beastman: [974, 1029, 107, 81],
};
const SECOND_PAD: Partial<Record<keyof typeof FRAMES, readonly [number, number, number, number]>> = {
  lineman: [220, 115, 67, 74],
  blitzer: [529, 125, 58, 63],
  catcher: [1137, 144, 63, 56],
  elf: [207, 447, 51, 54],
  dwarf: [525, 421, 68, 69],
  orc: [864, 419, 53, 72],
  goblin: [1151, 487, 57, 60],
  undead: [837, 740, 47, 60],
  caveSquig: [228, 1058, 54, 58],
  beastman: [1166, 1034, 58, 72],
};

type RGB = [number, number, number];

function rgb(value: string, fallback: RGB): RGB {
  const match = /^#([\da-f]{6}|[\da-f]{3})$/i.exec(value);
  if (!match) return fallback;
  const hex = match[1].length === 3 ? [...match[1]].map(c => c + c).join('') : match[1];
  return [0, 2, 4].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255) as RGB;
}

function difference(a: RGB, b: RGB): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function playerKitColors(home: string, away: string, awayAccent: string): { A: RGB; B: RGB; awayKit: string | null } {
  const blue: RGB = [0.23, 0.67, 0.99];
  const orange: RGB = [0.99, 0.45, 0.2];
  const A = rgb(home, blue);
  const primary = rgb(away, orange);
  if (difference(A, primary) >= 0.46) return { A, B: primary, awayKit: null };
  const alternate = difference(A, blue) > difference(A, orange) ? blue : orange;
  const accent = rgb(awayAccent, alternate);
  const B = difference(A, accent) >= 0.62 ? accent : alternate;
  return { A, B, awayKit: `rgb(${B.map(channel => Math.round(channel * 255)).join(' ')})` };
}

export function playerKitDefinitions(A: RGB, B: RGB): SVGElement[] {
  const clips = (Object.keys(ARMOUR) as Array<keyof typeof FRAMES>).map(kind => {
    const pads = [ARMOUR[kind], SECOND_PAD[kind]].map(pad => {
      if (!pad) return null;
      const [x, y, width, height] = pad;
      return s('rect', { x, y, width, height });
    });
    return s('clipPath', { id: 'kit-pad-' + kind }, ...pads);
  });
  const filters = ([['A', A], ['B', B]] as const).flatMap(([side, color]) => {
    const tinted = color.map(channel => {
      const shade = 0.23 + 0.77 * channel;
      return `${0.25 * shade} ${0.68 * shade} ${0.07 * shade} 0 0.06`;
    }).join(' ');
    const dye = (id: string, key: string, shades: string, cropped: boolean) =>
      s('filter', { id: id + side, 'color-interpolation-filters': 'sRGB',
        ...(cropped ? { filterUnits: 'userSpaceOnUse', x: -16.5, y: -16.5, width: 33, height: 33 } : { x: 0, y: 0, width: 1, height: 1 }) },
        s('feColorMatrix', { in: 'SourceGraphic', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ' + key, result: 'gear' }),
        s('feComposite', { in: 'gear', in2: 'SourceAlpha', operator: 'in', result: 'dye-mask' }),
        s('feColorMatrix', { in: 'SourceGraphic', values: shades + ' 0 0 0 1 0' }),
        s('feComposite', { in2: 'dye-mask', operator: 'in' }),
      );
    const spriteShades = color.map(channel => {
      const strength = 0.25 + 0.75 * channel;
      return `${0.5 * strength} ${0.08 * strength} ${0.5 * strength} 0 0.04`;
    }).join(' ');
    // Atlas uniforms use electric magenta only where the selected team colour belongs.
    return [dye('kit-dye-', '0 7 -7 0 -0.24', tinted, false), dye('sprite-dye-', '3.3 -7 3.7 0 -0.75', spriteShades, true)];
  });
  return [...clips, ...filters];
}

export function playerArtKind(player: Player): keyof typeof FRAMES {
  const position = player.position.toLowerCase();
  const tags = player.keywords;
  const has = (keyword: string) => tags.includes(keyword);
  if (position.includes('squig wrangler')) return 'wrangler';
  if (position.includes('squig hopper')) return 'hopper';
  if (position.includes('cave squig')) return 'caveSquig';
  if (has('Beastman') || position.includes('beastman')) return 'beastman';
  if (has('Skaven') || has('Rat Ogre')) return 'skaven';
  if (has('Lizardman') || has('Lizard') || has('Saurus') || has('Skink')) return 'lizard';
  if (has('Big Guy') || has('Troll') || has('Ogre') || has('Treeman')) return 'troll';
  if (has('Elf')) return 'elf';
  if (has('Dwarf')) return 'dwarf';
  if (has('Undead') || has('Skeleton') || has('Zombie') || has('Mummy')) return 'undead';
  if (has('Orc')) return 'orc';
  if (has('Goblin') || has('Snotling') || has('Halfling') || has('Gnome') || has('Gnoblar')) return 'goblin';
  if (position.includes('thrower') || has('Thrower')) return 'thrower';
  if (position.includes('catcher') || has('Catcher') || has('Runner')) return 'catcher';
  if (position.includes('blitzer') || has('Blitzer')) return 'blitzer';
  return 'lineman';
}

function pitchDirection(app: App, game: GameState, player: Player): Coord {
  const forward = { x: E.board.scoringEndZoneX(player.team) > 0 ? 1 : -1, y: 0 };
  const origin = player.pos;
  if (!origin || game.phase !== 'play') return forward;

  const toward = (target: Coord | null | undefined) => {
    if (!target) return forward;
    const x = Math.sign(target.x - origin.x), y = Math.sign(target.y - origin.y);
    return x || y ? { x, y } : forward;
  };
  const positionOf = (id: string | undefined) => id ? E.findPlayer(game, id)?.pos : undefined;
  const activation = game.turn.activation;
  const active = activation?.playerId === player.id && !activation.over;
  const draft = app.st.draft;
  const playback = app.st.playback;
  if (playback && (playback.shown < playback.events.length || (active && !draft))) {
    for (let i = playback.shown - 1; i >= 0; i--) {
      const event = playback.events[i], data = event.data;
      if (event.type === 'move' && data?.playerId === player.id && data.from && data.to) {
        const from = data.from as Coord, to = data.to as Coord;
        const x = Math.sign(to.x - from.x), y = Math.sign(to.y - from.y);
        if (x || y) return { x, y };
      }
      if (event.type === 'block' && data?.attacker === player.id && typeof data.defender === 'string') {
        return toward(positionOf(data.defender));
      }
    }
    if (playback.shown < playback.events.length) return forward;
  }

  if (!app.game.pending && draft?.playerId === player.id) {
    const target = draft.blockTarget ?? draft.vomitTarget ?? draft.foulTarget ?? draft.handoffTarget ?? draft.blitzTarget;
    return toward(draft.path[0]?.to ?? positionOf(target) ?? draft.passTarget ?? draft.throwTarget ?? draft.bombTarget);
  }
  return toward(active ? positionOf(activation.blitzTarget) : undefined);
}

export function playerArt(player: Player, game: GameState, app: App, rotation: number): SVGGElement {
  const sprite = playerSpriteKey(player, game.teams[player.team].rosterId);
  const star = sprite?.startsWith('star/') ? starFrame(player.star) : undefined;
  const profile: SpritePresentation | undefined = star ? starPresentation(player.star) : sprite ? presentations[sprite] : undefined;
  const frameKey = profile?.emptyFrame && !playerUsesBakedFootball(player, game) ? profile.emptyFrame : sprite;
  const frame = star ?? (frameKey && spriteFrames[frameKey]);
  const kind = frame && sprite ? sprite : playerArtKind(player);
  const down = player.stance !== 'standing';
  const height = down ? 29 : 30.5;
  const width = down ? 21 : 32;
  const y = down ? -height / 2 : -16.5;
  const atlas = star ? starAtlas : frame
    ? { href: './sprites.webp', width: catalog.width, height: catalog.height }
    : { href: './players.webp', width: 1254, height: 1254 };
  const box = frame || FRAMES[kind as keyof typeof FRAMES];
  const viewport = { x: -width / 2, y, width, height, viewBox: box.join(' '), preserveAspectRatio: 'xMidYMid meet', overflow: 'hidden' };
  const world = profile && !down ? pitchDirection(app, game, player) : null;
  const facing = world && pitchViewPoint(world, rotation);
  const scale = profile ? (down ? Math.min(1, profile.scale) : profile.scale) : 1;
  const flip = facing?.x && profile && facing.x !== profile.facing ? -1 : 1;
  const artTransform = profile ? `translate(0 ${(profile.anchorY ?? 10) * (1 - scale)}) scale(${flip * scale} ${scale})` : null;
  const art = s('g', { class: 'player-art', 'data-art': kind,
    'data-heading': facing && `${facing.x},${facing.y}`,
    transform: [down ? 'translate(0 -1) rotate(90)' : null, artTransform].filter(Boolean).join(' ') || null, 'aria-hidden': true },
    frame
      ? s('svg', viewport, s('image', atlas))
      : s('svg', viewport, s('image', atlas),
        s('image', { ...atlas, 'clip-path': `url(#kit-pad-${kind})`, filter: `url(#kit-dye-${player.team})` })),
    // Authored kit colors are part of the new sprites. The jersey number still carries the team's selected color.
    frame && !profile ? s('g', { filter: `url(#sprite-dye-${player.team})` }, s('svg', viewport, s('image', atlas))) : null,
  );
  if (!facing || facing.x || !facing.y) return art;
  // A side-facing sprite cannot show its front or back. Mark the heading on its base without tilting the figurine.
  return s('g', { 'aria-hidden': true }, art, s('path', {
    class: 'player-heading', d: 'M-2 2L0 0L2 2', transform: `translate(13 -4) rotate(${facing.y > 0 ? 180 : 0})`,
    fill: 'none', stroke: '#ffe2aa', 'stroke-width': 1.35, 'stroke-linejoin': 'round', 'pointer-events': 'none',
  }));
}
