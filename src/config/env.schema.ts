import { z } from 'zod';
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    DATABASE_URL: z.url().refine((url) => /^postgres(ql)?:/.test(url)),
    FRONTEND_URL: z.url().default('http://localhost:3000'),
    AI_SERVICE_URL: z.url().default('http://127.0.0.1:8000'),
    AI_INTERNAL_SECRET: z.string().min(32),
    AI_REQUEST_TIMEOUT: z.coerce
      .number()
      .int()
      .min(1000)
      .max(600000)
      .default(150000),
    BACKEND_INTERNAL_URL: z.url().default('http://127.0.0.1:5000/api'),
    COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
    STORAGE_BACKEND: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('.data/documents'),
    S3_BUCKET: z.string().optional(),
    AWS_REGION: z.string().default('ap-south-1'),
    S3_ENDPOINT: z.url().optional(),
    S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false'),
    S3_KMS_KEY_ID: z.string().optional(),
    PROCESS_JOBS: z.enum(['true', 'false']).default('false'),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_BACKEND === 's3' && !env.S3_BUCKET)
      ctx.addIssue({
        code: 'custom',
        path: ['S3_BUCKET'],
        message: 'Required for S3 storage',
      });
    if (env.NODE_ENV === 'production' && env.COOKIE_SECURE !== 'true')
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'HTTPS cookies are required in production',
      });
  });
export type Env = z.infer<typeof envSchema>;
export function validateEnv(env: Record<string, unknown>): Env {
  const result = envSchema.safeParse(env);
  if (!result.success)
    throw new Error(
      'Invalid configuration: ' +
        result.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; '),
    );
  return result.data;
}
