import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const status = error instanceof HttpException ? error.getStatus() : 500;
    let detail = 'The request could not be completed. Please try again.';
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (typeof body === 'string') detail = body;
      else if (body && typeof body === 'object' && 'message' in body)
        detail = Array.isArray(body.message)
          ? body.message.join('; ')
          : String(body.message);
    } else
      this.logger.error(
        error instanceof Error ? error.stack : 'Unhandled request error',
      );
    response
      .set('Cache-Control', 'no-store')
      .set('X-Content-Type-Options', 'nosniff')
      .status(status)
      .json({ detail });
  }
}
