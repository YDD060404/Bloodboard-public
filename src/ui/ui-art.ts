import { h } from './dom';

const symbols = ['quick', 'tournament', 'league', 'exhibition', 'teams', 'learn', 'training', 'network', 'board', 'dice', 'star', 'stadium'] as const;

export function uiIcon(symbol: typeof symbols[number]) {
  const index = symbols.indexOf(symbol);
  const position = (index % 4) * 100 / 3 + '% ' + Math.floor(index / 4) * 50 + '%';
  return h('span', { class: 'ui-icon', 'aria-hidden': 'true', style: 'background-position:' + position });
}
