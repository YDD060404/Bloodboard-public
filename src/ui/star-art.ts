import { s } from './dom';
import catalog from './art/star-frames.json';

const frames: Record<string, readonly number[] | undefined> = catalog.frames;
const presentations: Record<string, { scale: number; facing: -1 | 1; anchorY: number } | undefined> =
  catalog.presentations as Record<string, { scale: number; facing: -1 | 1; anchorY: number }>;

export const starAtlas = { href: './stars.webp', width: catalog.width, height: catalog.height };
export function starFrame(id: string | undefined): readonly number[] | undefined {
  return id === undefined ? undefined : frames[id];
}

export function starPresentation(id: string | undefined) {
  return id === undefined ? undefined : presentations[id];
}

export function starArtIcon(id: string | undefined, size = 28): SVGSVGElement | null {
  const frame = starFrame(id);
  if (!frame) return null;
  return s('svg', {
    width: size, height: size, viewBox: frame.join(' '), overflow: 'hidden',
    'aria-hidden': true, 'data-star-art': id,
    style: 'vertical-align:middle;margin-inline-end:.3em;image-rendering:pixelated',
  }, s('image', starAtlas));
}
