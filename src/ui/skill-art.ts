import { h } from './dom';
import atlas from './art/skill-icons.json';

/** Decorative: the adjacent skill name remains the accessible label. */
export function skillArtIcon(id: string): HTMLElement | null {
  const n = (atlas.frames as Record<string, number>)[id];
  if (n === undefined) return null;
  const size = 20;
  const x = -(n % atlas.columns) * size;
  const y = -Math.floor(n / atlas.columns) * size;
  return h('span', {
    class: 'skill-art-icon', 'aria-hidden': 'true',
    style: `display:inline-block;flex:none;width:${size}px;height:${size}px;vertical-align:middle;margin-right:3px;background-image:url(skill-icons.webp);background-size:${atlas.columns * size}px ${Math.ceil(Object.keys(atlas.frames).length / atlas.columns) * size}px;background-position:${x}px ${y}px;image-rendering:pixelated`,
  });
}

/** Native option elements cannot contain icons; show the current choice beside the select. */
export function skillSelectPreview(select: HTMLSelectElement): HTMLElement {
  const preview = h('span', { class: 'skill-select-preview' });
  const refresh = () => preview.replaceChildren(...[skillArtIcon(select.value)].filter((icon): icon is HTMLElement => icon !== null));
  select.addEventListener('change', refresh);
  refresh();
  return preview;
}
