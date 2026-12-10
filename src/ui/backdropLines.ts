import type { MapId } from '../game/types';

/**
 * New Game subtitle per backdrop biome (#457): the card narrates whichever
 * scene MenuBackdrop is showing instead of always claiming an island.
 * Jokes aim at the crater and the spectacle, per the design voice; the
 * island line is the pre-existing copy, kept verbatim.
 */
export const BACKDROP_LINES: Record<MapId, string> = {
  island: 'One island. Rival teams. Plenty of ways to miss spectacularly.',
  mesa: 'High ground. Hard landings. Plenty of ways to miss spectacularly.',
  canyon: 'Deep walls. Deeper grudges. Plenty of ways to miss spectacularly.',
  desert: 'Hot sun. Cold aim. Plenty of ways to miss spectacularly.',
  arctic: 'Frozen ground. Warm grudges. Plenty of ways to miss spectacularly.',
  highlands: 'Thin air. Thick craters. Plenty of ways to miss spectacularly.',
};
