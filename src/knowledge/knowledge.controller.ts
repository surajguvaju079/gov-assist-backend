import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { memoryStorage } from 'multer';
import { timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import type { SessionRequest } from '../auth/session.guard';
import { KnowledgeService, documentJson } from './knowledge.service';
import { FeedbackDto, QuestionDto, UploadDto } from './dto';
@Controller()
export class KnowledgeController {
  constructor(
    private readonly service: KnowledgeService,
    private readonly config: ConfigService,
  ) {}
  @Public() @Get('health') async health() {
    return this.service.ai.request('health');
  }
  @Public() @Get('readiness') async readiness(
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.ai.request('readiness');
    if (!result.ready) res.status(503);
    return result;
  }
  @Get('documents') list() {
    return this.service.list(true);
  }
  @Post('documents')
  @HttpCode(202)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 4 },
    }),
  )
  upload(
    @Body() body: UploadDto,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: SessionRequest,
  ) {
    return this.service.upload(body, file, req.user!.id);
  }
  @Post('documents/:id/reindex')
  @HttpCode(202)
  reindex(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.queue(id, 'INDEX');
  }
  @Delete('documents/:id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.queue(id, 'DELETE');
  }
  @Public()
  @Get('documents/:id')
  async detail(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: SessionRequest,
  ) {
    const d = await this.service.document(id, req.user?.role === 'ADMIN');
    const snapshot = await this.service.ai.request<{ pages: unknown[] }>(
      `documents/${id}`,
    );
    return { ...snapshot, ...documentJson(d) };
  }
  @Public()
  @Get('documents/:id/pages/:page')
  async page(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('page') page: string,
    @Req() req: SessionRequest,
  ) {
    await this.service.document(id, req.user?.role === 'ADMIN');
    if (!/^[1-9][0-9]{0,2}$/.test(page)) throw new NotFoundException();
    return this.service.ai.request(`documents/${id}/pages/${page}`);
  }
  @Public()
  @Get('documents/:id/file')
  async file(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: SessionRequest,
    @Res() res: Response,
  ) {
    const d = await this.service.document(id, req.user?.role === 'ADMIN');
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="government-document.pdf"',
      'Cache-Control': 'no-store',
    });
    res.send(await this.service.storage.get(d.objectKey, d.storage));
  }
  @Public()
  @Get('internal/documents/:id/file')
  async internalFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: SessionRequest,
    @Res() res: Response,
  ) {
    const expected = Buffer.from(
      this.config.getOrThrow<string>('AI_INTERNAL_SECRET'),
    );
    const provided = Buffer.from(String(req.headers['x-service-key'] ?? ''));
    if (
      expected.length !== provided.length ||
      !timingSafeEqual(expected, provided)
    )
      throw new ForbiddenException();
    const d = await this.service.document(id, true);
    res
      .type('application/pdf')
      .set('Cache-Control', 'no-store')
      .send(await this.service.storage.get(d.objectKey, d.storage));
  }
  @Public()
  @Post('query')
  @HttpCode(200)
  query(@Body() body: QuestionDto, @Req() req: SessionRequest) {
    return this.service.query(body, req.user?.id);
  }
  @Public()
  @Post('search')
  @HttpCode(200)
  search(@Body() body: QuestionDto) {
    return this.service.query(body, undefined, true);
  }
  @Get('history') history(@Req() req: SessionRequest) {
    return this.service.history(req.user!.id);
  }
  @Delete('history')
  @HttpCode(204)
  async clear(@Req() req: SessionRequest) {
    await this.service.db.queryRecord.deleteMany({
      where: { userId: req.user!.id },
    });
  }
  @Post('history/:id/feedback')
  @HttpCode(200)
  async feedback(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: FeedbackDto,
    @Req() req: SessionRequest,
  ) {
    const result = await this.service.db.queryRecord.updateMany({
      where: { id, userId: req.user!.id },
      data: { feedback: body.value },
    });
    if (!result.count) throw new NotFoundException('Query not found.');
    return { feedback: body.value };
  }
}
