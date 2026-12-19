import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly s3: S3Client;
  constructor(private readonly config: ConfigService) {
    this.s3 = new S3Client({
      region: config.get('AWS_REGION'),
      endpoint: config.get('S3_ENDPOINT'),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE') === 'true',
    });
  }
  onModuleDestroy() {
    this.s3.destroy();
  }
  get backend(): string {
    return this.config.getOrThrow('STORAGE_BACKEND');
  }
  private path(key: string) {
    if (!/^documents\/[a-f0-9-]{36}\.pdf$/.test(key))
      throw new Error('Invalid storage key');
    return resolve(this.config.getOrThrow<string>('STORAGE_LOCAL_DIR'), key);
  }
  private bucket() {
    return this.config.getOrThrow<string>('S3_BUCKET');
  }
  async put(key: string, content: Buffer, backend = this.backend) {
    if (backend === 's3') {
      const kms = this.config.get<string>('S3_KMS_KEY_ID');
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket(),
          Key: key,
          Body: content,
          ContentType: 'application/pdf',
          ServerSideEncryption: kms ? 'aws:kms' : 'AES256',
          SSEKMSKeyId: kms,
        }),
      );
    } else {
      const path = this.path(key);
      await mkdir(resolve(path, '..'), { recursive: true });
      await writeFile(path, content, { mode: 0o600 });
    }
  }
  async get(key: string, backend: string): Promise<Buffer> {
    if (backend !== 's3') return readFile(this.path(key));
    const object = await this.s3.send(
      new GetObjectCommand({ Bucket: this.bucket(), Key: key }),
    );
    if (!object.Body || (object.ContentLength ?? 0) > 10 * 1024 * 1024)
      throw new Error('Invalid stored PDF');
    return Buffer.from(await object.Body.transformToByteArray());
  }
  async source(id: string, key: string, backend: string) {
    if (backend === 's3')
      return getSignedUrl(
        this.s3,
        new GetObjectCommand({ Bucket: this.bucket(), Key: key }),
        { expiresIn: 900 },
      );
    return (
      this.config
        .getOrThrow<string>('BACKEND_INTERNAL_URL')
        .replace(/\/$/, '') + `/internal/documents/${id}/file`
    );
  }
  async remove(key: string, backend: string) {
    if (backend === 's3')
      await this.s3.send(
        new DeleteObjectCommand({ Bucket: this.bucket(), Key: key }),
      );
    else
      await unlink(this.path(key)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
  }
}
