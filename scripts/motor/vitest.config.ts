import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    // tests/smart-grid/ excluidos — no se usan en el flujo IC Matrix actual
    environment: 'node',
  },
});
