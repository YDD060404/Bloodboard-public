import { s } from './dom';
import catalog from './art/inducement-frames.json';

const frames = new Map(Object.entries(catalog.frames));
const atlas = { href: './inducements.webp', width: catalog.width, height: catalog.height };

export function inducementArtIcon(id: string, size = 24): SVGSVGElement | null {
  const frame = frames.get(id);
  if (!frame) return null;
  return s('svg', {
    width: size, height: size, viewBox: frame.join(' '), overflow: 'hidden',
    'aria-hidden': true, 'data-inducement-art': id,
    style: 'vertical-align:middle;margin-inline-end:.28em;flex:none;image-rendering:pixelated',
  }, s('image', atlas));
}
