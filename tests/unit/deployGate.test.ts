import { describe, expect, test } from 'vitest';
import { ENGINE_VERSION } from '../../src/game/engineVersion';
import { bundledVersion, shouldGate, waitForRulesVersion } from '../../scripts/check-deployed-rules.mjs';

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

  test('waits for a stale API and gives up reporting the served version', async () => {
    const served = await waitForRulesVersion({
      baseUrl: 'https://api',
      expected: 9,
      waitSeconds: 60,
      fetchImpl: fakeFetch([8, 8, 9]),
      sleep: async () => {},
    });
    expect(served).toBe(9);

    await expect(waitForRulesVersion({
      baseUrl: 'https://api',
      expected: 9,
      waitSeconds: 0,
      fetchImpl: fakeFetch([8]),
      sleep: async () => {},
    })).rejects.toThrow(/serves rules v8, bundle is v9/);
  });
});
