import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { ProcessingJob } from '../generated/prisma/client';
import { StorageService } from './storage.service';
import { AiService } from './ai.service';
@Injectable()
export class JobWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running?: Promise<void>;
  private readonly logger = new Logger(JobWorker.name);
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
    private readonly ai: AiService,
    private readonly config: ConfigService,
  ) {}
  onModuleInit() {
    if (this.config.get('PROCESS_JOBS') === 'true') this.schedule();
  }
  private schedule() {
    if (!this.stopped)
      this.timer = setTimeout(() => {
        this.running = this.tick()
          .catch((e) => this.logger.error('Processing job failed', e))
          .finally(() => this.schedule());
      }, 1500);
  }
  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
  async tick() {
    const lease = randomUUID();
    const job = await this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        ProcessingJob[]
      >`SELECT * FROM processing_jobs WHERE (status='pending' AND "availableAt"<=NOW()) OR (status='running' AND "lockedUntil"<NOW()) ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1`;
      if (!rows[0]) return null;
      return tx.processingJob.update({
        where: { id: rows[0].id },
        data: {
          status: 'running',
          attempts: { increment: 1 },
          leaseToken: lease,
          lockedUntil: new Date(Date.now() + 20 * 60000),
        },
      });
    });
    if (!job) return;
    try {
      const d = await this.db.document.findUniqueOrThrow({
        where: { id: job.documentId },
      });
      if (d.version !== job.version) throw new Error('Superseded job');
      if (job.operation === 'DELETE') {
        await this.ai.request(`documents/${d.id}`, undefined, 'DELETE', 600000);
        await this.storage.remove(d.objectKey, d.storage);
        await this.db.$transaction(async (tx) => {
          const owned = await tx.processingJob.updateMany({
            where: { id: job.id, leaseToken: lease },
            data: { status: 'done' },
          });
          if (owned.count) await tx.document.delete({ where: { id: d.id } });
        });
      } else {
        const source = await this.storage.source(d.id, d.objectKey, d.storage);
        const result = await this.ai.request<{
          status: string;
          detail: string;
          page_count: number;
          chunk_count: number;
        }>(
          `documents/${d.id}/index`,
          {
            version: d.version,
            reuse_existing: job.operation === 'MIGRATE',
            title: d.title,
            source_url: d.sourceUrl,
            department: d.department,
            language: d.language,
            sha256: d.sha256,
            download_url: source,
          },
          'POST',
          600000,
        );
        if (!['ready', 'partial_ocr', 'needs_ocr'].includes(result.status))
          throw new Error(result.detail || 'Document processing failed.');
        await this.db.$transaction(async (tx) => {
          const owned = await tx.processingJob.updateMany({
            where: { id: job.id, leaseToken: lease },
            data: { status: 'done', lockedUntil: null },
          });
          if (owned.count)
            await tx.document.updateMany({
              where: { id: d.id, version: job.version },
              data: {
                status: result.status,
                detail: result.detail,
                pageCount: result.page_count,
                chunkCount: result.chunk_count,
              },
            });
        });
      }
    } catch (error) {
      this.logger.warn(`Job ${job.id} attempt ${job.attempts} failed`);
      const detail =
        error instanceof Error
          ? error.message.slice(0, 500)
          : 'Processing failed.';
      await this.db.$transaction(async (tx) => {
        const owned = await tx.processingJob.updateMany({
          where: { id: job.id, leaseToken: lease },
          data: {
            status: job.attempts >= 3 ? 'failed' : 'pending',
            lastError: detail,
            lockedUntil: null,
            leaseToken: null,
            availableAt: new Date(
              Date.now() + Math.min(300, 10 * 2 ** job.attempts) * 1000,
            ),
          },
        });
        if (owned.count && job.attempts >= 3)
          await tx.document.updateMany({
            where: { id: job.documentId, version: job.version },
            data: {
              status: job.operation === 'DELETE' ? 'delete_failed' : 'failed',
              detail:
                'Operation failed after 3 attempts. Check the worker and AI logs, then retry.',
            },
          });
      });
    }
  }
}
