/** CSS owns the actual color values; the engine carries these names without reading the DOM. */
export const TEAM_COLOR_TOKENS = ['--team-a', '--team-b', '--team-c', '--team-d'] as const;

export type TeamColorToken = (typeof TEAM_COLOR_TOKENS)[number];

/** CSS variable names used by the procedural world painter for each existing map preset. */
export const MAP_SCENE_TOKENS = {
  island: {
    sky: ['--sky-top', '--sky-mid', '--sky-horizon', '--sky-sunset'],
    soil: ['--soil-top', '--soil-mid', '--soil-deep', '--soil-bottom'],
    grass: ['--grass-shadow', '--grass-deep', '--grass'],
    shelfSoil: ['--shelf-soil-top', '--shelf-soil-mid', '--shelf-soil-deep'],
    shelfGrass: ['--shelf-grass-top', '--shelf-grass-mid', '--grass-shadow'],
    subsoil: ['--subsoil-top', '--subsoil-mid', '--subsoil-deep'],
    mote: '--cave-mote',
  },
  mesa: {
    sky: ['--mesa-sky-top', '--mesa-sky-mid', '--mesa-sky-horizon', '--mesa-sky-sunset'],
    soil: ['--mesa-soil-top', '--mesa-soil-mid', '--mesa-soil-deep', '--mesa-soil-bottom'],
    grass: ['--mesa-grass-shadow', '--mesa-grass-deep', '--mesa-grass'],
    shelfSoil: ['--mesa-soil-top', '--mesa-soil-mid', '--mesa-soil-deep'],
    shelfGrass: ['--mesa-grass-shadow', '--mesa-grass-deep', '--mesa-grass-shadow'],
    subsoil: ['--mesa-subsoil-top', '--mesa-subsoil-mid', '--mesa-subsoil-deep'],
    mote: '--mesa-cave-mote',
  },
  canyon: {
    sky: ['--canyon-sky-top', '--canyon-sky-mid', '--canyon-sky-horizon', '--canyon-sky-sunset'],
    soil: ['--canyon-soil-top', '--canyon-soil-mid', '--canyon-soil-deep', '--canyon-soil-bottom'],
    grass: ['--canyon-grass-shadow', '--canyon-grass-deep', '--canyon-grass'],
    shelfSoil: ['--canyon-soil-top', '--canyon-soil-mid', '--canyon-soil-deep'],
    shelfGrass: ['--canyon-grass-shadow', '--canyon-grass-deep', '--canyon-grass-shadow'],
    subsoil: ['--canyon-subsoil-top', '--canyon-subsoil-mid', '--canyon-subsoil-deep'],
    mote: '--canyon-cave-mote',
  },
  desert: {
    sky: ['--desert-sky-top', '--desert-sky-mid', '--desert-sky-horizon', '--desert-sky-sunset'],
    soil: ['--desert-soil-top', '--desert-soil-mid', '--desert-soil-deep', '--desert-soil-bottom'],
    grass: ['--desert-grass-shadow', '--desert-grass-deep', '--desert-grass'],
    shelfSoil: ['--desert-soil-top', '--desert-soil-mid', '--desert-soil-deep'],
    shelfGrass: ['--desert-grass-shadow', '--desert-grass-deep', '--desert-grass-shadow'],
    subsoil: ['--desert-subsoil-top', '--desert-subsoil-mid', '--desert-subsoil-deep'],
    mote: '--desert-cave-mote',
  },
  arctic: {
    sky: ['--arctic-sky-top', '--arctic-sky-mid', '--arctic-sky-horizon', '--arctic-sky-sunset'],
    soil: ['--arctic-soil-top', '--arctic-soil-mid', '--arctic-soil-deep', '--arctic-soil-bottom'],
    grass: ['--arctic-grass-shadow', '--arctic-grass-deep', '--arctic-grass'],
    shelfSoil: ['--arctic-soil-top', '--arctic-soil-mid', '--arctic-soil-deep'],
    shelfGrass: ['--arctic-grass-shadow', '--arctic-grass-deep', '--arctic-grass-shadow'],
    subsoil: ['--arctic-subsoil-top', '--arctic-subsoil-mid', '--arctic-subsoil-deep'],
    mote: '--arctic-cave-mote',
  },
  highlands: {
    sky: ['--highlands-sky-top', '--highlands-sky-mid', '--highlands-sky-horizon', '--highlands-sky-sunset'],
    soil: ['--highlands-soil-top', '--highlands-soil-mid', '--highlands-soil-deep', '--highlands-soil-bottom'],
    grass: ['--highlands-grass-shadow', '--highlands-grass-deep', '--highlands-grass'],
    shelfSoil: ['--highlands-soil-top', '--highlands-soil-mid', '--highlands-soil-deep'],
    shelfGrass: ['--highlands-grass-shadow', '--highlands-grass-deep', '--highlands-grass-shadow'],
    subsoil: ['--highlands-subsoil-top', '--highlands-subsoil-mid', '--highlands-subsoil-deep'],
    mote: '--highlands-cave-mote',
  },
} as const;

export type MapSceneTokens = (typeof MAP_SCENE_TOKENS)[keyof typeof MAP_SCENE_TOKENS];

export const GAMEPLAY_COLOR_TOKENS = {
  amber: '--amber',
  bone: '--bone',
  damage: '--signal-damage',
  danger: '--signal-danger',
  fire: '--signal-fire',
  impact: '--signal-impact',
  mob: '--signal-mob',
  success: '--signal-success',
  warning: '--signal-warning',
  windCalm: '--wind-calm',
  windBreeze: '--wind-breeze',
  windGust: '--wind-gust',
  windGale: '--wind-gale',
} as const;

/** Convert a resolved CSS hex color to Pixi's numeric color format. */
export function cssColorToNumber(value: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) throw new Error(`Expected a six-digit CSS hex color, received "${value}"`);
  return Number.parseInt(match[1], 16);
}

export function cssColorVariable(token: string): string {
  return `var(${token})`;
}
