import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// One config for the whole repo. UI test files opt into jsdom with `// @vitest-environment jsdom`.
export default defineConfig({
  plugins: [react()],
  test: {
    include: ['{apps,packages,scripts}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'node',
    // Pretend settings, so the tests run on a fresh copy without .env.local and never reach a real service.
    env: {
      VITE_SUPABASE_URL: 'http://supabase.test',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'test',
      VITE_API_URL: 'http://api.test',
      VITE_CHATWOOT_ACCOUNT_ID: '1',
    },
  },
});
