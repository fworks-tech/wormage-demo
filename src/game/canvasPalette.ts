import { cssColorToNumber } from './palette';

const cssColorCache = new Map<string, string>();
const pixiColorCache = new Map<string, number>();

export function clearDesignTokenCaches(): void {
  cssColorCache.clear();
  pixiColorCache.clear();
}

/** Read the canonical token at the canvas boundary; the simulation stays DOM-free. */
export function readCssColor(token: string): string {
  const name = token.startsWith('var(') ? token.slice(4, -1) : token;
  const cached = cssColorCache.get(name);
  if (cached) return cached;

  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!value) throw new Error(`Missing design token "${name}"`);
  cssColorCache.set(name, value);
  return value;
}

export function readPixiColor(token: string): number {
  const name = token.startsWith('var(') ? token.slice(4, -1) : token;
  const cached = pixiColorCache.get(name);
  if (cached !== undefined) return cached;

  const color = cssColorToNumber(readCssColor(name));
  pixiColorCache.set(name, color);
  return color;
}
