# GovAssist application backend

NestJS owns admin authentication, PostgreSQL application records, PDF storage, processing jobs, query history and feedback. The frontend calls this API; FastAPI is a private downstream service. See [the complete setup and migration guide](../docs/separate-services.md).

```bash
pnpm install --frozen-lockfile
cp .env.example .env # only if .env does not already exist
# Set DATABASE_URL and AI_INTERNAL_SECRET; configure storage as described in the guide.
npx prisma generate
npx prisma migrate deploy
npm run build
npm run start:prod
```

In a separate terminal, from this directory:

```bash
npm run worker
```

The API listens on its configured `PORT` (default 5000) under `/api`. The worker uses the same `.env`, PostgreSQL and storage configuration. Keep `PROCESS_JOBS=false` in web replicas; the dedicated worker entry point enables it for itself. API restarts do not discard queued jobs. Workers claim jobs with PostgreSQL row locks and leases, retry failures up to three times, and expose final errors in the admin library.

For a new administrator:

```bash
read -rs -p 'New admin password: ' ADMIN_PASSWORD
export ADMIN_PASSWORD
npm run admin -- admin@example.com
unset ADMIN_PASSWORD
```

Existing accounts can be promoted with the same command without setting `ADMIN_PASSWORD`. Existing passwords are preserved. Ordinary accounts cannot obtain an admin session. The browser receives an HttpOnly, SameSite=Strict opaque session cookie; sessions and role checks are server-side. JWT scaffolding has been removed from the active authentication path.

`STORAGE_BACKEND=local` persists PDFs in the configured directory, which must be shared by the web API and worker. `STORAGE_BACKEND=s3` uses a private bucket and the AWS SDK's credential chain. AI receives short-lived signed download URLs for S3, or downloads local-development files through a service-authenticated backend route. URLs and credentials are never returned in document metadata.

Checks:

```bash
npm test -- --runInBand
npm run build
# With disposable PostgreSQL and FastAPI configured; see test setup in the guide:
NODE_ENV=test npm run test:integration
```

The integration suite writes synthetic accounts and documents to the configured database. Never run it against real application data. The S3 unit tests mock SDK transport; they do not prove real AWS credentials or bucket policy.
