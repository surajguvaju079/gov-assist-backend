import { NestFactory } from '@nestjs/core';
async function start() {
  process.env.PROCESS_JOBS = 'true';
  const { AppModule } = await import('./app.module.js');
  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();
}
void start();
