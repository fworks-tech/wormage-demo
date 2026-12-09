// Types for the plain-ESM rules-version gate; the runtime lives in check-deployed-rules.mjs.
export function bundledVersion(root?: string): number;
export function shouldGate(env?: Record<string, string | undefined>): boolean;
export function waitForRulesVersion(input: {
  baseUrl: string;
  expected: number;
  waitSeconds?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}): Promise<number>;
