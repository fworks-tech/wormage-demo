import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ENGINE_VERSION } from '../../src/game/engineVersion';
import { buildEnv, bundledVersion, main, shouldGate, waitForRulesVersion } from '../../scripts/check-deployed-rules.mjs';

const fakeFetch = (versions: number[]) =>
  (async () => ({ ok: true, json: async () => ({ engineVersion: versions.shift() }) })) as unknown as typeof fetch;

describe('deployed rules version gate', () => {
  test('parses the bundle rules version from its single source', () => {
    expect(bundledVersion()).toBe(ENGINE_VERSION);
  });

  test('only gates production live builds with an API url', () => {
    expect(shouldGate({ VERCEL_ENV: 'production', VITE_API_MODE: 'live', VITE_API_BASE_URL: 'https://api' })).toBe(true);
    expect(shouldGate({ VERCEL_ENV: 'production', VITE_LIVE_API: 'true', VITE_API_BASE_URL: 'https://api' })).toBe(true);
    expect(shouldGate({ VERCEL_ENV: 'preview', VITE_API_MODE: 'live', VITE_API_BASE_URL: 'https://api' })).toBe(false);
    expect(shouldGate({ VERCEL_ENV: 'production', VITE_API_MODE: 'mock', VITE_API_BASE_URL: 'https://api' })).toBe(false);
    expect(shouldGate({ VERCEL_ENV: 'production', VITE_API_MODE: 'live' })).toBe(false);
  });

  test('resolves VITE_* from .env files like the Vite build does', () => {
    const root = mkdtempSync(join(tmpdir(), 'wormage-gate-'));
    writeFileSync(join(root, '.env.production'), 'VITE_API_MODE=live\nVITE_API_BASE_URL=https://api.example\n');
    expect(shouldGate(buildEnv({ VERCEL_ENV: 'production' }, root))).toBe(true);
    expect(buildEnv({ VERCEL_ENV: 'production', VITE_API_MODE: 'mock' }, root).VITE_API_MODE).toBe('mock');
  });

  test('main polls the API from the resolved env and skips elsewhere', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      return { ok: true, json: async () => ({ engineVersion: ENGINE_VERSION }) };
    }) as unknown as typeof fetch;

    await main({ env: { VERCEL_ENV: 'production', VITE_API_MODE: 'live', VITE_API_BASE_URL: 'https://api.example' }, fetchImpl });
    expect(urls).toHaveLength(1);
    expect(urls[0].startsWith('https://api.example/health')).toBe(true);

    await main({ env: { VERCEL_ENV: 'preview', VITE_API_MODE: 'live', VITE_API_BASE_URL: 'https://api.example' }, fetchImpl });
    expect(urls).toHaveLength(1);
  });

  test('waits for a stale API and gives up reporting the served version', async () => {    let clock = 0;
    const now = () => clock;
    const served = await waitForRulesVersion({
      baseUrl: 'https://api',
      expected: 9,
      waitSeconds: 60,
      fetchImpl: fakeFetch([8, 8, 9]),
      sleep: async (ms) => { clock += ms; },
      now,
    });
    expect(served).toBe(9);

    await expect(waitForRulesVersion({
      baseUrl: 'https://api',
      expected: 9,
      waitSeconds: 30,
      fetchImpl: (async () => {
        clock += 31_000;
        return { ok: true, json: async () => ({ engineVersion: 8 }) };
      }) as unknown as typeof fetch,
      sleep: async (ms) => { clock += ms; },
      now,
    })).rejects.toThrow(/serves rules v8, bundle is v9/);
  });
});
