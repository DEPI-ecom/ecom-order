import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.js'],
    // Must be set before src/config/env.js is imported (it exits on invalid env).
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      JWT_SECRET: 'test-secret-at-least-16-chars',
      CART_SERVICE_URL: 'http://cart.test',
      USER_SERVICE_URL: 'http://user.test',
      CATALOG_SERVICE_URL: 'http://catalog.test',
      PAYMENT_SERVICE_URL: 'http://payment.test',
      DEFAULT_CURRENCY: 'usd'
    },
    coverage: { provider: 'v8', include: ['src/**/*.js'], exclude: ['src/server.js'] }
  }
});
