import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';
import { installStrayPdfErrorGuard } from './core/errors/stray-pdf-errors.js';
import { setupApp } from './setup-app.js';

// A damaged PDF must never stop the API (pdf.js can reject a promise nobody awaits).
installStrayPdfErrorGuard();

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  setupApp(app);
  const port = app.get<ConfigService<Env, true>>(ConfigService).get('PORT', {
    infer: true,
  });
  await app.listen(port);
  console.log('Server running on this port: ', port);
  console.log('Smartconferu API started in', process.env.NODE_ENV ?? 'development', 'mode');
}
await bootstrap();
