import { randomBytes } from 'node:crypto';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    env: {
      DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/hypercoco_test',
      REDIS_URL: 'redis://127.0.0.1:1',
      JWT_SECRET: randomBytes(32).toString('hex'),
      AGENT_KEY_ENC_SECRET: randomBytes(32).toString('hex'),
      EXECUTOR_MODE: 'simulated',
      COPY_ENGINE_MODE: 'shadow',
      ENABLE_SCHEDULER: 'false',
    },
    coverage: {
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/index.ts'],
    },
  },
});
