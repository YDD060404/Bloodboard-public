import type { ArenaSurface } from './arena-theme';
import { s } from './dom';

const turfWidth = 353, turfHeight = 239;
const turfPaths = (() => {
  const patches = [
    [[2, 0, 9, 2], [0, 2, 16, 3], [2, 5, 17, 3], [6, 8, 8, 2]],
    [[4, 0, 10, 2], [0, 2, 20, 2], [3, 4, 13, 3], [9, 7, 5, 2]],
    [[1, 0, 6, 2], [0, 2, 11, 3], [3, 5, 6, 3], [4, 8, 2, 2]],
    [[8, 0, 12, 2], [3, 2, 21, 3], [0, 5, 15, 2], [3, 7, 7, 2]],
  ];
  const paths = { clay: '', moss: '', light: '', dark: '' };
  let seed = 0x91c4;
  const pick = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * limit);
  };
  const px = (x: number, y: number, w: number, h: number) => `M${x} ${y}h${w}v${h}h${-w}z`;
  for (let i = 0; i < 53; i++) {
    const x = pick(turfWidth - 27), y = pick(turfHeight - 12), brush = patches[pick(patches.length)];
    const material = i % 3 === 0 ? 'moss' : 'clay';
    paths[material] += brush.map(([dx, dy, w, h]) => px(x + dx, y + dy, w, h)).join('');
    paths.light += px(x + brush[0][0] + 1, y, 3 + pick(5), 1);
    paths.dark += px(x + brush[3][0], y + brush[3][1] + 1, 2 + pick(4), 1);
  }
  for (let i = 0; i < 76; i++) {
    const tone = i % 2 === 0 ? 'light' : 'dark';
    paths[tone] += px(pick(turfWidth - 3), pick(turfHeight - 2), 1 + pick(2), 1 + pick(2));
  }
  return Object.entries(paths);
})();

// Original, repeatable 1-unit pixel clusters. The art never participates in hit testing.
export function arenaDefinitions(home: string, away: string, arena: ArenaSurface): SVGElement[] {
  const endZone = (id: string, color: string) =>
    s('pattern', { id, width: 12, height: 12, patternUnits: 'userSpaceOnUse' },
      s('rect', { width: 12, height: 12, fill: '#2f2524', opacity: 0.62 }),
      s('rect', { width: 12, height: 12, fill: color, opacity: 0.22 }),
      s('path', { d: 'M0 0h6v6H0z M6 6h6v6H6z', fill: color, opacity: 0.14 }),
    );
  return [
    endZone('ezA', home), endZone('ezB', away),
    arena === 'brick' ? s('pattern', { id: 'turf', width: turfWidth, height: turfHeight, patternUnits: 'userSpaceOnUse', 'shape-rendering': 'crispEdges' },
      ...turfPaths.map(([kind, d]) => s('path', { d, class: 'turf-' + kind }))) :
      s('pattern', { id: 'turf', width: 272, height: 272, patternUnits: 'userSpaceOnUse' },
        s('image', { href: './arena-' + arena + '.webp', width: 272, height: 272, opacity: 0.68, style: 'image-rendering:pixelated' })),
    s('pattern', { id: 'rail-studs', width: 34, height: 7, patternUnits: 'userSpaceOnUse', 'shape-rendering': 'crispEdges' },
      s('path', { d: 'M0 0h34v7H0z', fill: '#292426' }),
      s('path', { d: 'M1 1h32v1H1z M3 5h6v1H3z', fill: '#645345' }),
      s('path', { d: 'M15 2h4v3h-4z M33 0h1v7h-1z', fill: '#141517' }),
      s('path', { d: 'M15 2h3v1h-3z', fill: '#aa8561' }),
    ),
  ];
}

export function arenaSurface(x: number, y: number, w: number, h: number, square: number): SVGElement[] {
  const rect = (x: number, y: number, width: number, height: number, fill?: string, cls?: string) =>
    s('rect', { x, y, width, height, fill, class: cls });
  const rail = (atX: number, atY: number, length: number, rotate: number) =>
    s('rect', { x: 0, y: 0, width: length, height: 6, fill: 'url(#rail-studs)', transform: `translate(${atX} ${atY}) rotate(${rotate})` });
  return [
    rect(x - 6, y - 6, w + 12, h + 12, undefined, 'pitch-frame'),
    rail(x, y - 6, w, 0), rail(x + w, y + h + 6, w, 180),
    rail(x - 6, y + h, h, -90), rail(x + w + 6, y, h, 90),
    ...[[x - 6, y - 6], [x + w, y - 6], [x - 6, y + h], [x + w, y + h]].map(([cx, cy]) =>
      s('path', { d: 'M1 0h4v1h1v4H5v1H1V5H0V1h1z M2 2h2v2H2z', transform: `translate(${cx} ${cy})`, class: 'rail-corner', 'fill-rule': 'evenodd' })),
    ...Array.from({ length: w / square }, (_, col) => rect(x + col * square, y, square, h, col % 2 ? 'var(--grass-a)' : 'var(--grass-b)')),
    rect(x, y, w, h, 'url(#turf)'),
    rect(x, y, square, h, 'url(#ezA)'),
    rect(x + w - square, y, square, h, 'url(#ezB)'),
    // Faded field-stamp, independent of teams and rules.
    s('path', { d: 'M-14-18h28v4h4v28h-4v4h-28v-4h-4v-28h4z M-11-13v4h-4v18h4v4h22V9h4V-9h-4v-4z M0-9l9 9-9 9-9-9z M0-4l-4 4 4 4 4-4z',
      transform: `translate(${x + w / 2} ${y + h / 2})`, class: 'arena-stamp', 'fill-rule': 'evenodd' }),
  ];
}

export function ballIcon(x: number, y: number, r: number, cls: string): SVGGElement {
  return s('g', { class: `ball ${cls}`, transform: `translate(${x} ${y}) rotate(-30)`, 'aria-hidden': true },
    s('g', { transform: `scale(${r / 8})` },
      s('path', { class: 'ballbody', d: 'M-8-1h1v-2h2v-1h2v-1h6v1h2v1h2v2h1v2H7v2H5v1H3v1h-6V4h-2V3h-2V1h-1z' }),
      s('path', { class: 'ballgrain', d: 'M-5 2h10v1H3v1h-6V3h-2z M-6-2h2v1h-2z M4-2h2v1H4z' }),
      s('path', { class: 'balllace', d: 'M-3-.5h6v1h-6z M-2-2h1v4h-1z M1-2h1v4H1z' }),
    ),
  );
}
