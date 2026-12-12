import { defineConfig } from 'vitest/config';

const nativeTests = [
  'action-policy', 'browser-diagnostics', 'browser-privacy.integration',
  'chromium-contract', 'flow-replay', 'inspect-server', 'integration',
  'session-safety', 'wrapper-runtime',
].map(file => `tests/${file}.test.ts`);

export default defineConfig({
  test: {
    globals: true,
    testTimeout: 30_000,
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/*.test.ts'], exclude: nativeTests } },
      // A free CloakBrowser license allows one running Chromium process.
      {
        extends: true,
        test: {
          name: 'browser',
          include: nativeTests,
          fileParallelism: false,
          env: { CLOAK_AGENT_BACKEND: 'cloakbrowser' },
        },
      },
    ],
  },
});
