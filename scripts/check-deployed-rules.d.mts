// Types for the plain-ESM rules-version gate; the runtime lives in check-deployed-rules.mjs.
export function bundledVersion(root?: string): number;
export function shouldGate(env?: Record<string, string | undefined>): boolean;
export function buildEnv(processEnv?: Record<string, string | undefined>, root?: string): Record<string, string | undefined>;
export function main(options?: {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<void>;
export function waitForRulesVersion(input: {
  baseUrl: string;
  expected: number;
  waitSeconds?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<number>;
