import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { Document, Prisma } from '../generated/prisma/client';
import { StorageService } from './storage.service';
import { AiService } from './ai.service';
import { QuestionDto, UploadDto } from './dto';
export const documentJson = (d: Document) => ({
  id: d.id,
  title: d.title,
  source_url: d.sourceUrl,
  department: d.department,
  language: d.language,
  status: d.status,
  detail: d.detail,
  page_count: d.pageCount,
  chunk_count: d.chunkCount,
  created_at: d.createdAt.toISOString(),
});
const searchable = ['ready', 'partial_ocr'];
@Injectable()
export class KnowledgeService {
  constructor(
    readonly db: PrismaService,
    readonly storage: StorageService,
    readonly ai: AiService,
  ) {}
  async list(admin = false) {
    const rows = await this.db.document.findMany({
      where: admin ? {} : { status: { in: searchable } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(documentJson);
  }
  async document(id: string, admin = false) {
    const d = await this.db.document.findFirst({
      where: {
        id,
        ...(admin
          ? { status: { not: 'deleting' } }
          : { status: { in: searchable } }),
      },
    });
    if (!d) throw new NotFoundException('Document not found.');
    return d;
  }
  async upload(
    body: UploadDto,
    file: Express.Multer.File | undefined,
    userId: string,
  ) {
    let url: URL;
    try {
      url = new URL(body.source_url);
    } catch {
      throw new BadRequestException('Invalid source URL.');
    }
    if (
      url.protocol !== 'https:' ||
      !(url.hostname === 'gov.np' || url.hostname.endsWith('.gov.np')) ||
      url.username ||
      url.password
    )
      throw new BadRequestException(
        'Provide an HTTPS source URL on an official gov.np domain.',
      );
    if (!body.title.trim() || !body.department.trim())
      throw new BadRequestException('Title and department are required.');
    if (!file || !file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')))
      throw new BadRequestException('Upload a PDF document.');
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    if (await this.db.document.findUnique({ where: { sha256 } }))
      throw new ConflictException('This PDF has already been uploaded.');
    const id = randomUUID(),
      objectKey = `documents/${id}.pdf`,
      storage = this.storage.backend;
    await this.storage.put(objectKey, file.buffer, storage);
    try {
      return await this.db.$transaction(async (tx) => {
        const d = await tx.document.create({
          data: {
            id,
            title: body.title.trim(),
            department: body.department.trim(),
            sourceUrl: body.source_url,
            language: body.language,
            sha256,
            objectKey,
            storage,
            uploadedBy: userId,
          },
        });
        await tx.processingJob.create({ data: { documentId: id, version: 1 } });
        return documentJson(d);
      });
    } catch (error) {
      await this.storage.remove(objectKey, storage);
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      )
        throw new ConflictException('This PDF has already been uploaded.');
      throw error;
    }
  }
  async queue(id: string, operation: 'INDEX' | 'DELETE') {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Document[]
      >`SELECT * FROM documents WHERE id=${id} FOR UPDATE`;
      const d = rows[0];
      if (!d) throw new NotFoundException('Document not found.');
      if (operation === 'INDEX' && d.status === 'delete_failed')
        throw new ConflictException('Retry deletion for this document.');
      if (d.status === 'processing' || d.status === 'deleting')
        throw new ConflictException(
          'Document already has a pending operation.',
        );
      const next = await tx.document.update({
        where: { id },
        data: {
          version: { increment: 1 },
          status: operation === 'INDEX' ? 'processing' : 'deleting',
          detail: '',
        },
      });
      await tx.processingJob.create({
        data: { documentId: id, version: next.version, operation },
      });
      return documentJson(next);
    });
  }
  async query(body: QuestionDto, userId?: string, search = false) {
    if (!body.question.trim())
      throw new BadRequestException('Enter a question.');
    const docs = await this.db.document.findMany({
      where: { status: { in: searchable } },
      select: { id: true },
    });
    const result = await this.ai.request<Record<string, unknown>>(
      search ? 'search' : 'query',
      {
        question: body.question,
        language: body.language,
        limit: body.limit,
        document_ids: docs.map((d) => d.id),
      },
    );
    if (!search) {
      result.query_id = null;
      if (userId) {
        const row = await this.db.queryRecord.create({
          data: {
            userId,
            question: body.question,
            response: result as Prisma.InputJsonValue,
          },
        });
        result.query_id = row.id;
      }
    }
    return result;
  }
  async history(userId: string) {
    const rows = await this.db.queryRecord.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((r) => ({
      id: r.id,
      question: r.question,
      response: r.response,
      feedback: r.feedback,
      created_at: r.createdAt.toISOString(),
    }));
  }
}
