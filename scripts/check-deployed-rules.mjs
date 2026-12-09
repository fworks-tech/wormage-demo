// Blocks a production frontend promotion while the deployed API still serves a
// different rules version: the browser sends its ENGINE_VERSION on create and
// join, and the Lambda answers 409 until the infra deploy lands. The build
// waits for the deploy to finish, then fails rather than promote a mismatched
// client. Previews, mock builds and local builds are not gated.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WAIT_SECONDS = Number(process.env.RULES_VERSION_WAIT_SECONDS ?? 600);
const POLL_MS = 15_000;

export function bundledVersion(root = ROOT) {
  const source = readFileSync(join(root, 'src/game/engineVersion.ts'), 'utf8');
  const match = source.match(/ENGINE_VERSION\s*=\s*(\d+)/);
  if (!match) throw new Error('ENGINE_VERSION not found in src/game/engineVersion.ts');
  return Number(match[1]);
}

export function shouldGate(env = process.env) {
  const live = env.VITE_API_MODE === 'live' || env.VITE_LIVE_API === 'true';
  return env.VERCEL_ENV === 'production' && live && !!env.VITE_API_BASE_URL;
}

// Vite also exposes VITE_* from .env files; process env wins, as in Vite.
export function buildEnv(processEnv = process.env, root = ROOT) {
  return { ...loadEnv('production', root, 'VITE_'), ...processEnv };
}

async function servedVersion(baseUrl, fetchImpl, signal) {
  const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/health?ts=${Date.now()}`, { signal });
  if (!response.ok) throw new Error(`GET /health answered ${response.status}`);
  return (await response.json()).engineVersion;
}

export async function waitForRulesVersion({
  baseUrl,
  expected,
  waitSeconds = WAIT_SECONDS,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}) {
  const deadline = now() + waitSeconds * 1000;
  let served;
  let lastError;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) break;
    // Bound the request and its body read by the budget, not just the loop.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      served = await servedVersion(baseUrl, fetchImpl, controller.signal);
      lastError = undefined;
      if (served === expected) return served;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
    const left = deadline - now();
    if (left <= 0) break;
    await sleep(Math.min(POLL_MS, left));
  }
  throw new Error(`API serves rules v${served ?? '?'}, bundle is v${expected}${lastError ? ` (${lastError.message})` : ''}. Wait for the infra deploy, then redeploy the frontend.`);
}

export async function main({ env = buildEnv(), fetchImpl = fetch } = {}) {
  if (!shouldGate(env)) {
    console.log('rules version gate: not a production live build, skipping');
    return;
  }
  const expected = bundledVersion();
  const served = await waitForRulesVersion({ baseUrl: env.VITE_API_BASE_URL, expected, fetchImpl });
  console.log(`rules version gate: API serves v${served}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`rules version gate: ${error.message}`);
    process.exit(1);
  });
}
