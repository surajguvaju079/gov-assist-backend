// Uses dedicated, disposable PostgreSQL/AI services. Never point at production.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PrismaClient } = require('../dist/generated/prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const argon2 = require('argon2');
const { scryptSync, randomUUID } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { JobWorker } = require('../dist/knowledge/job-worker.service');
const { StorageService } = require('../dist/knowledge/storage.service');
const { AiService } = require('../dist/knowledge/ai.service');
const { readFile } = require('node:fs/promises');
const base = process.env.TEST_BACKEND_URL ?? 'http://127.0.0.1:55441/api';
const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
async function call(path, options = {}) {
  const r = await fetch(base + '/' + path, options);
  return {
    status: r.status,
    headers: r.headers,
    body: r.status === 204 ? null : await r.json(),
  };
}
function fixture(topic) {
  const text = `SYNTHETIC FIXTURE. ${topic} application requires an appointment and an identity document. Please keep the application reference for your appointment.`;
  const stream = `BT /F1 12 Tf 30 700 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n',
    offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1))
    pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(
    pdf + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
}

void test('separated services: authentication, storage, durable jobs, citations, history, deletion', async (t) => {
  assert.equal(process.env.NODE_ENV, 'test', 'Use isolated test configuration');
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  const worker = app.get(JobWorker);
  const suffix = randomUUID();
  const password = 'Fixture-Password-123!';
  const salt = 'abcd'.repeat(8),
    legacyHash =
      'scrypt$' + salt + ':' + scryptSync(password, salt, 64).toString('hex');
  const admin = await db.user.create({
    data: {
      email: `admin-${suffix}@example.com`,
      role: 'ADMIN',
      passwordHash: legacyHash,
    },
  });
  const citizen = await db.user.create({
    data: {
      email: `citizen-${suffix}@example.com`,
      role: 'USER',
      passwordHash: await argon2.hash(password),
    },
  });
  let id, cookie;
  try {
    await t.test(
      'anonymous chat works; management and private storage require credentials',
      async () => {
        assert.equal(
          (await call('query', json({ question: 'fixture' }))).status,
          200,
        );
        assert.equal((await call('documents')).status, 401);
        assert.equal((await call('documents', { method: 'POST' })).status, 401);
        assert.equal(
          (await call(`internal/documents/${randomUUID()}/file`)).status,
          403,
        );
        assert.equal(
          (await fetch(process.env.AI_SERVICE_URL + '/internal/health')).status,
          401,
        );
        assert.equal(
          (await fetch(process.env.AI_SERVICE_URL + '/auth/me')).status,
          404,
        );
      },
    );
    await t.test(
      'admin login rejects ordinary accounts and upgrades migrated password hashes',
      async () => {
        assert.equal(
          (
            await call(
              'auth/admin/login',
              json({ email: admin.email, password: 'wrong' }),
            )
          ).status,
          401,
        );
        assert.equal(
          (
            await call(
              'auth/admin/login',
              json({ email: citizen.email, password }),
            )
          ).status,
          403,
        );
        const response = await call(
          'auth/admin/login',
          json({ email: admin.email, password }),
        );
        assert.equal(response.status, 200);
        assert.equal(response.body.role, 'ADMIN');
        cookie = response.headers.get('set-cookie').split(';')[0];
        assert.match(response.headers.get('set-cookie'), /HttpOnly/);
        assert.match(response.headers.get('set-cookie'), /SameSite=Strict/);
        assert.ok(
          (
            await db.user.findUnique({ where: { id: admin.id } })
          ).passwordHash.startsWith('$argon2'),
        );
        assert.equal(
          (await call('auth/me', { headers: { Cookie: cookie } })).status,
          200,
        );
        assert.equal(
          (
            await call('auth/logout', {
              method: 'POST',
              headers: { Cookie: cookie, Origin: 'https://untrusted.invalid' },
            })
          ).status,
          403,
        );
      },
    );
    const bytes = fixture('fixture' + suffix.replaceAll('-', ''));
    async function upload(source = 'https://example.gov.np/fixture') {
      const body = new FormData();
      body.set('title', 'Synthetic fixture');
      body.set('department', 'Testing');
      body.set('source_url', source);
      body.set('language', 'en');
      body.set(
        'file',
        new Blob([bytes], { type: 'application/pdf' }),
        'test.pdf',
      );
      return call('documents', {
        method: 'POST',
        headers: { Cookie: cookie },
        body,
      });
    }
    await t.test(
      'upload validates source and saves a PDF plus an atomic durable job',
      async () => {
        assert.equal(
          (await upload('https://unofficial.invalid/test')).status,
          400,
        );
        const r = await upload();
        assert.equal(r.status, 202, JSON.stringify(r.body));
        id = r.body.id;
        assert.equal(r.body.status, 'processing');
        assert.equal((await upload()).status, 409);
        const record = await db.document.findUniqueOrThrow({ where: { id } });
        assert.deepEqual(
          await app.get(StorageService).get(record.objectKey, record.storage),
          bytes,
        );
        assert.equal(
          await db.processingJob.count({
            where: { documentId: id, status: 'pending' },
          }),
          1,
        );
        assert.equal((await call(`documents/${id}/file`)).status, 404);
        assert.equal(
          (
            await call(`documents/${id}/reindex`, {
              method: 'POST',
              headers: { Cookie: cookie },
            })
          ).status,
          409,
        );
      },
    );
    await t.test(
      'worker recovers an expired lease, AI downloads storage and indexes, query returns citations',
      async () => {
        await db.processingJob.updateMany({
          where: { documentId: id },
          data: {
            status: 'running',
            lockedUntil: new Date(Date.now() - 1000),
            leaseToken: 'expired-worker',
            attempts: 1,
          },
        });
        await worker.tick();
        const record = await db.document.findUniqueOrThrow({ where: { id } });
        assert.equal(record.status, 'ready');
        assert.ok(record.chunkCount > 0);
        const question = 'fixture' + suffix.replaceAll('-', '');
        const answer = await call('query', {
          ...json({ question }),
          headers: { ...json({}).headers, Cookie: cookie },
        });
        assert.equal(answer.status, 200);
        assert.ok(answer.body.sources.some((s) => s.document_id === id));
        assert.ok(answer.body.query_id);
        assert.equal((await call(`documents/${id}/pages/1`)).status, 200);
        const response = await fetch(base + `/documents/${id}/file`);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
        const history = await call('history', { headers: { Cookie: cookie } });
        assert.ok(history.body.some((q) => q.id === answer.body.query_id));
        assert.equal((await call('history')).status, 401);
        assert.equal(
          (
            await call(`history/${answer.body.query_id}/feedback`, {
              ...json({ value: 'helpful' }),
              headers: { ...json({}).headers, Cookie: cookie },
            })
          ).status,
          200,
        );
      },
    );
    await t.test(
      'reindex changes version without duplicating chunks',
      async () => {
        const before = await db.document.findUniqueOrThrow({ where: { id } });
        assert.equal(
          (
            await call(`documents/${id}/reindex`, {
              method: 'POST',
              headers: { Cookie: cookie },
            })
          ).status,
          202,
        );
        await worker.tick();
        const after = await db.document.findUniqueOrThrow({ where: { id } });
        assert.equal(after.status, 'ready');
        assert.equal(after.version, before.version + 1);
        assert.equal(after.chunkCount, before.chunkCount);
      },
    );
    await t.test(
      'failed jobs back off, stop after three attempts and can be requeued',
      async () => {
        assert.equal(
          (
            await call(`documents/${id}/reindex`, {
              method: 'POST',
              headers: { Cookie: cookie },
            })
          ).status,
          202,
        );
        const ai = app.get(AiService),
          original = ai.request.bind(ai);
        ai.request = async () => {
          throw new Error('Synthetic service failure');
        };
        try {
          for (let attempt = 1; attempt <= 3; attempt++) {
            await worker.tick();
            const job = await db.processingJob.findFirstOrThrow({
              where: { documentId: id, version: 3 },
            });
            assert.equal(job.attempts, attempt);
            assert.equal(job.status, attempt === 3 ? 'failed' : 'pending');
            if (attempt < 3)
              await db.processingJob.update({
                where: { id: job.id },
                data: { availableAt: new Date(Date.now() - 1000) },
              });
          }
          assert.equal(
            (await db.document.findUniqueOrThrow({ where: { id } })).status,
            'failed',
          );
        } finally {
          ai.request = original;
        }
        assert.equal(
          (
            await call(`documents/${id}/reindex`, {
              method: 'POST',
              headers: { Cookie: cookie },
            })
          ).status,
          202,
        );
        await worker.tick();
        assert.equal(
          (await db.document.findUniqueOrThrow({ where: { id } })).status,
          'ready',
        );
      },
    );
    await t.test(
      'deletion immediately excludes evidence, then cleans index and storage',
      async () => {
        assert.equal(
          (
            await call(`documents/${id}`, {
              method: 'DELETE',
              headers: { Cookie: cookie },
            })
          ).status,
          204,
        );
        const response = await call(
          'query',
          json({ question: 'fixture' + suffix.replaceAll('-', '') }),
        );
        assert.ok(!response.body.sources.some((s) => s.document_id === id));
        await worker.tick();
        assert.equal(await db.document.count({ where: { id } }), 0);
        assert.equal((await call(`documents/${id}/file`)).status, 404);
      },
    );
    await t.test('logout revokes the server session', async () => {
      assert.equal(
        (
          await call('auth/logout', {
            method: 'POST',
            headers: { Cookie: cookie },
          })
        ).status,
        204,
      );
      assert.equal(
        (await call('auth/me', { headers: { Cookie: cookie } })).status,
        401,
      );
    });
  } finally {
    if (id) {
      await db.processingJob.deleteMany({ where: { documentId: id } });
      await db.document.deleteMany({ where: { id } });
    }
    await db.user.deleteMany({ where: { id: { in: [admin.id, citizen.id] } } });
    await app.close();
    await db.$disconnect();
  }
});

void test('legacy migration preserves passwords, document IDs and source files, and is safe to rerun', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  const { execFileSync, spawn } = require('node:child_process');
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const pathTools = require('node:path');
  const resolve = (...parts) => pathTools.resolve(...parts);
  const join = (...parts) => pathTools.join(...parts);
  const directory = await mkdtemp(join(tmpdir(), 'govassist-legacy-test-'));
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const userId = randomUUID(),
    documentId = randomUUID(),
    email = `migration-${userId}@example.com`;
  const python = resolve('../gov-assist-ai/.venv/bin/python');
  const sourceEnv = {
    ...process.env,
    PYTHONPATH: resolve('../gov-assist-ai'),
    DATA_DIR: directory,
    DATABASE_URL: `sqlite:///${directory}/legacy.db`,
    FIXTURE_USER_ID: userId,
    FIXTURE_DOCUMENT_ID: documentId,
    FIXTURE_EMAIL: email,
  };
  const manifest = join(directory, 'export.json');
  let app;
  try {
    execFileSync(python, ['test/migration-fixture.py'], {
      env: sourceEnv,
      stdio: 'pipe',
    });
    execFileSync(python, ['-m', 'govassist.export_legacy', manifest], {
      env: sourceEnv,
      stdio: 'pipe',
    });
    execFileSync(process.execPath, ['dist/import-legacy.js', manifest], {
      env: process.env,
      stdio: 'pipe',
    });
    assert.equal(
      await db.user.count({ where: { id: userId } }),
      0,
      'preflight must not write',
    );
    for (let i = 0; i < 2; i++)
      execFileSync(
        process.execPath,
        ['dist/import-legacy.js', manifest, '--apply'],
        { env: process.env, stdio: 'pipe' },
      );
    assert.equal(await db.document.count({ where: { id: documentId } }), 1);
    assert.equal(await db.processingJob.count({ where: { documentId } }), 1);
    const response = await call(
      'auth/admin/login',
      json({ email, password: 'Migration-Fixture-123!' }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.id, userId);
    app = await NestFactory.createApplicationContext(AppModule, {
      logger: ['error'],
    });
    // Exercise the real worker entry point, including configuration ordering.
    const child = spawn(process.execPath, ['dist/worker.js'], {
      env: process.env,
      stdio: 'ignore',
    });
    try {
      for (let i = 0; i < 100; i++) {
        const pending = await db.document.findUniqueOrThrow({
          where: { id: documentId },
        });
        if (pending.status !== 'processing') break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await exited;
      }
    }
    const record = await db.document.findUniqueOrThrow({
      where: { id: documentId },
    });
    assert.equal(record.status, 'needs_ocr');
    assert.deepEqual(
      await app.get(StorageService).get(record.objectKey, record.storage),
      await readFile(join(directory, 'documents', documentId + '.pdf')),
    );
    const cookie = response.headers.get('set-cookie').split(';')[0];
    await call(`documents/${documentId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    await app.get(JobWorker).tick();
  } finally {
    await db.document.deleteMany({ where: { id: documentId } });
    await db.user.deleteMany({ where: { id: userId } });
    if (app) await app.close();
    await db.$disconnect();
    await rm(directory, { recursive: true, force: true });
  }
});
