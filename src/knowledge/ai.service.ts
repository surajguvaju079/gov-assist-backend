import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
@Injectable()
export class AiService {
  constructor(private readonly config: ConfigService) {}
  async request<T = Record<string, unknown>>(
    path: string,
    body?: unknown,
    method?: string,
    timeout?: number,
  ): Promise<T> {
    try {
      const response = await fetch(
        this.config.getOrThrow<string>('AI_SERVICE_URL').replace(/\/$/, '') +
          '/internal/' +
          path,
        {
          method: method ?? (body === undefined ? 'GET' : 'POST'),
          headers: {
            'Content-Type': 'application/json',
            'X-Service-Key': this.config.getOrThrow('AI_INTERNAL_SECRET'),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(
            timeout ?? this.config.getOrThrow<number>('AI_REQUEST_TIMEOUT'),
          ),
        },
      );
      if (!response.ok) {
        if (path === 'readiness' && response.status === 503)
          return (await response.json()) as T;
        throw new Error(`AI returned ${response.status}`);
      }
      return response.status === 204
        ? (undefined as T)
        : ((await response.json()) as T);
    } catch {
      throw new ServiceUnavailableException(
        'AI service unavailable. Check the AI service and retry.',
      );
    }
  }
}
