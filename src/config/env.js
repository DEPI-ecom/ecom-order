import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(3005),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  CART_SERVICE_URL: z.string().url(),
  USER_SERVICE_URL: z.string().url(),
  CATALOG_SERVICE_URL: z.string().url(),
  PAYMENT_SERVICE_URL: z.string().url(),
  INTERNAL_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  DEFAULT_CURRENCY: z.string().length(3).default('USD'),
  LOG_LEVEL: z.string().default('info')
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = parsed.data;
