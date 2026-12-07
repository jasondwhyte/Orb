import { defineConfig, devices } from '@playwright/test';

// UI smoke tests: the built renderer with a stubbed window.orb (no Electron, no engine). Runs on any OS.
export default defineConfig({
  testDir: 'tests/ui',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1480, height: 920 },
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1480, height: 920 },
        locale: 'en-US',
        // A time input reads typed digits as 12- or 24-hour time by the browser's own locale, which Chromium takes
        // from the environment (Linux) or --lang (Windows) rather than from the locale option, so pin those too.
        launchOptions: {
          args: ['--lang=en-US'],
          env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en_US' },
        },
      },
    },
  ],
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173/index.html',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
