import { defineConfig } from 'vitest/config';

// Playwright owns tests/*.spec.ts; browserless unit tests live under tests/unit.
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // Simulation-heavy units exceed the 5s default under parallel load on
    // busy machines (all pass isolated); 20s still catches a genuine hang.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
