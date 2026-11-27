export const arenaNames = {
  home: 'Home ground', brick: 'Old Brick Yard', turf: 'Reikland Greensward', basalt: 'Ironhold Bowl',
  clay: 'Khemri Dust Bowl', ice: 'Frostfjord Rink',
} as const;
export type ArenaChoice = keyof typeof arenaNames;
export type ArenaSurface = Exclude<ArenaChoice, 'home'>;

export function arenaChoice(value: unknown): ArenaChoice {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(arenaNames, value) ? value as ArenaChoice : 'home';
}

const homeGrounds: Partial<Record<string, ArenaSurface>> = {
  dwarf: 'basalt', chaosDwarf: 'basalt', underworld: 'basalt', blackOrc: 'basalt',
  tombKings: 'clay', ogre: 'clay', khorne: 'clay', orc: 'clay',
  norse: 'ice', highElf: 'ice', darkElf: 'ice',
  bretonnian: 'turf', imperialNobility: 'turf', woodElf: 'turf', elvenUnion: 'turf',
  amazon: 'turf', halfling: 'turf', gnome: 'turf', lizardmen: 'turf', slann: 'turf',
};
export function resolveArena(choice: ArenaChoice, homeRoster?: string): ArenaSurface {
  return choice === 'home' ? homeGrounds[homeRoster ?? ''] ?? 'brick' : choice;
}
