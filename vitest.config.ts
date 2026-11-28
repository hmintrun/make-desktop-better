process.env.NODE_ENV = 'test';

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  mode: 'test',
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    env: {
      NODE_ENV: 'test',
    },
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
  },
});
