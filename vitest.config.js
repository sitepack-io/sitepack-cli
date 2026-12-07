import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['tests/**/*.test.js'],
        restoreMocks: true,
        coverage: {
            provider: 'v8',
            include: ['src/**/*.js'],
            reporter: ['text', 'lcov'],
            // Every line, branch and function of src/ is tested. A pull
            // request that drops below 100% fails CI.
            thresholds: {
                100: true,
            },
        },
    },
});
