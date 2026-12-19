import { ConfigService } from '@nestjs/config';
import { StorageService } from '../src/knowledge/storage.service';
import {
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('permanent document storage', () => {
  it('stores local PDFs across service instances and rejects unsafe object keys', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'govassist-storage-'));
    const config = new ConfigService({
      STORAGE_BACKEND: 'local',
      STORAGE_LOCAL_DIR: directory,
      AWS_REGION: 'ap-south-1',
    });
    const first = new StorageService(config),
      second = new StorageService(config);
    const key = 'documents/12345678-1234-1234-1234-123456789abc.pdf';
    try {
      await first.put(key, Buffer.from('%PDF-fixture'));
      expect(await second.get(key, 'local')).toEqual(
        Buffer.from('%PDF-fixture'),
      );
      await expect(first.get('../outside.pdf', 'local')).rejects.toThrow(
        'Invalid storage key',
      );
      await second.remove(key, 'local');
      await second.remove(key, 'local');
      await expect(first.get(key, 'local')).rejects.toThrow();
    } finally {
      first.onModuleDestroy();
      second.onModuleDestroy();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('uses private S3 object commands with encryption and no public ACL', async () => {
    const config = new ConfigService({
      STORAGE_BACKEND: 's3',
      S3_BUCKET: 'fixture-private-bucket',
      AWS_REGION: 'ap-south-1',
      S3_KMS_KEY_ID: 'fixture-key',
    });
    const service = new StorageService(config);
    const send = jest.fn().mockResolvedValue({});
    // Replace the transport only: production uses the SDK's normal credential chain.
    (service as unknown as { s3: { send: typeof send } }).s3.send = send;
    try {
      await service.put('documents/fixture.pdf', Buffer.from('%PDF-fixture'));
      const put = send.mock.calls[0][0] as PutObjectCommand;
      expect(put).toBeInstanceOf(PutObjectCommand);
      expect(put.input).toMatchObject({
        Bucket: 'fixture-private-bucket',
        ServerSideEncryption: 'aws:kms',
        SSEKMSKeyId: 'fixture-key',
      });
      expect(put.input.ACL).toBeUndefined();
      send.mockResolvedValueOnce({
        ContentLength: 12,
        Body: { transformToByteArray: async () => Buffer.from('%PDF-fixture') },
      });
      expect(await service.get('documents/fixture.pdf', 's3')).toEqual(
        Buffer.from('%PDF-fixture'),
      );
      expect(send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
      await service.remove('documents/fixture.pdf', 's3');
      expect(send.mock.calls[2][0]).toBeInstanceOf(DeleteObjectCommand);
    } finally {
      service.onModuleDestroy();
    }
  });
});
