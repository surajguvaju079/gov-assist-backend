import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PrismaService } from './database/prisma.service';
import { StorageService } from './knowledge/storage.service';
import type { Prisma } from './generated/prisma/client';
type Legacy = {
  format: number;
  users: {
    id: string;
    email: string;
    name: string;
    role: 'USER' | 'ADMIN';
    password_hash: string;
  }[];
  documents: {
    id: string;
    title: string;
    source_url: string;
    department: string;
    language: string;
    sha256: string;
    created_at: string;
    uploaded_by: string;
    file_path: string;
  }[];
  queries: {
    id: string;
    user_id: string;
    question: string;
    response: string;
    created_at: string;
    feedback: string | null;
  }[];
};
async function main() {
  const path = process.argv[2];
  if (!path)
    throw new Error('Usage: pnpm import:legacy /path/export.json [--apply]');
  process.env.PROCESS_JOBS = 'false';
  const { AppModule } = await import('./app.module.js');
  const data = JSON.parse(await readFile(path, 'utf8')) as Legacy;
  if (
    data.format !== 1 ||
    !Array.isArray(data.users) ||
    !Array.isArray(data.documents)
  )
    throw new Error('Invalid export format.');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });
  const db = app.get(PrismaService),
    storage = app.get(StorageService);
  try {
    // Preflight every record and PDF before changing anything.
    for (const u of data.users) {
      if (
        !/^[a-f0-9-]{36}$/.test(u.id) ||
        !['USER', 'ADMIN'].includes(u.role) ||
        !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(u.password_hash)
      )
        throw new Error('Invalid legacy user.');
      const existing = await db.user.findFirst({
        where: { OR: [{ email: u.email }, { id: u.id }] },
      });
      if (existing && (existing.id !== u.id || existing.email !== u.email))
        throw new Error(
          'User conflict: refusing to overwrite an existing account.',
        );
    }
    for (const d of data.documents) {
      if (
        !/^[a-f0-9-]{36}$/.test(d.id) ||
        !data.users.some((u) => u.id === d.uploaded_by)
      )
        throw new Error('Invalid document ownership.');
      const bytes = await readFile(d.file_path);
      if (
        bytes.length > 10 * 1024 * 1024 ||
        !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
        createHash('sha256').update(bytes).digest('hex') !== d.sha256
      )
        throw new Error('Missing or modified legacy PDF.');
      const existing = await db.document.findFirst({
        where: { OR: [{ id: d.id }, { sha256: d.sha256 }] },
      });
      if (existing && (existing.id !== d.id || existing.sha256 !== d.sha256))
        throw new Error('Document conflict: refusing to replace a record.');
    }
    if (!process.argv.includes('--apply')) {
      console.log(
        `Preflight passed: ${data.users.length} users, ${data.documents.length} documents. Run again with --apply to import.`,
      );
      return;
    }
    for (const u of data.users)
      await db.user.upsert({
        where: { id: u.id },
        create: {
          id: u.id,
          email: u.email,
          name: u.name,
          role: u.role,
          passwordHash: 'scrypt$' + u.password_hash,
        },
        update: {},
      });
    for (const d of data.documents) {
      if (await db.document.findUnique({ where: { id: d.id } })) continue;
      const objectKey = `documents/${d.id}.pdf`;
      await storage.put(objectKey, await readFile(d.file_path));
      await db.$transaction(async (tx) => {
        await tx.document.create({
          data: {
            id: d.id,
            title: d.title,
            sourceUrl: d.source_url,
            department: d.department,
            language: d.language,
            sha256: d.sha256,
            objectKey,
            storage: storage.backend,
            uploadedBy: d.uploaded_by,
            createdAt: new Date(d.created_at),
          },
        });
        await tx.processingJob.create({
          data: { documentId: d.id, version: 1, operation: 'MIGRATE' },
        });
      });
    }
    for (const q of data.queries ?? [])
      await db.queryRecord.upsert({
        where: { id: q.id },
        create: {
          id: q.id,
          userId: q.user_id,
          question: q.question,
          response: JSON.parse(q.response) as Prisma.InputJsonValue,
          feedback: q.feedback,
          createdAt: new Date(q.created_at),
        },
        update: {},
      });
    console.log(
      'Import complete. IDs and passwords preserved; documents queued for indexing. Source data unchanged. Existing sessions require signing in again.',
    );
  } finally {
    await app.close();
  }
}
main().catch(() => {
  console.error(
    'Import failed. Check database/storage configuration, manifest integrity, and conflicting records. The import is safe to rerun; source data is unchanged.',
  );
  process.exitCode = 1;
});
