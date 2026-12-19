import { Module } from '@nestjs/common';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { StorageService } from './storage.service';
import { AiService } from './ai.service';
import { JobWorker } from './job-worker.service';
@Module({
  controllers: [KnowledgeController],
  providers: [KnowledgeService, StorageService, AiService, JobWorker],
})
export class KnowledgeModule {}
