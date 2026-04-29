import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

const PORT = parseInt(process.env.PORT ?? '7331');

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] });
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  app.enableCors();
  await app.listen(PORT);
  console.log(`[SERVER] Motor corriendo — http://localhost:${PORT}`);
  console.log(`[SERVER] Endpoints: GET /status | GET /signal/pending | POST /signal/:id/fetch | POST /signal/:id/decision | GET /trades/today`);
}
bootstrap();
