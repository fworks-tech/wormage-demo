// Blocks a production frontend promotion while the deployed API still serves a
// different rules version: the browser sends its ENGINE_VERSION on create and
// join, and the Lambda answers 409 until the infra deploy lands. The build
// waits for the deploy to finish, then fails rather than promote a mismatched
// client. Previews, mock builds and local builds are not gated.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

async function servedVersion(baseUrl, fetchImpl) {
  const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/health?ts=${Date.now()}`);
  if (!response.ok) throw new Error(`GET /health answered ${response.status}`);
  return (await response.json()).engineVersion;
}

export async function waitForRulesVersion({
  baseUrl,
  expected,
  waitSeconds = WAIT_SECONDS,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const deadline = Date.now() + waitSeconds * 1000;
  let served;
  let lastError;
  for (;;) {
    try {
      served = await servedVersion(baseUrl, fetchImpl);
      lastError = undefined;
      if (served === expected) return served;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`API serves rules v${served ?? '?'}, bundle is v${expected}${lastError ? ` (${lastError.message})` : ''}. Wait for the infra deploy, then redeploy the frontend.`);
    }
    await sleep(POLL_MS);
  }
}

async function main() {
  if (!shouldGate()) {
    console.log('rules version gate: not a production live build, skipping');
    return;
  }
  const expected = bundledVersion();
  const served = await waitForRulesVersion({ baseUrl: process.env.VITE_API_BASE_URL, expected });
  console.log(`rules version gate: API serves v${served}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`rules version gate: ${error.message}`);
    process.exit(1);
  });
}
