import 'reflect-metadata';
import './instrument'; // Sentry: debe ir antes de cargar el resto de la app.
import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { SentryExceptionFilter } from './common/sentry-exception.filter';

async function bootstrap() {
  // `rawBody` guarda los bytes exactos de cada petición. Lo necesita el webhook
  // de WhatsApp: su firma es un HMAC sobre el cuerpo tal cual llegó, y el JSON
  // ya parseado y reserializado no da el mismo hash.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, rawBody: true });
  app.useLogger(app.get(Logger));

  // Reporta errores inesperados (5xx) a Sentry si SENTRY_DSN está configurado.
  const { httpAdapter } = app.get(HttpAdapterHost);
  app.useGlobalFilters(new SentryExceptionFilter(httpAdapter));

  // La API vive SIEMPRE detrás de un proxy (rewrite de Next → :4110). Sin esto
  // `req.ip` es el loopback del proxy: la auditoría registraría 127.0.0.1 para
  // todo el mundo y el rate limit metería a toda la tienda en un solo cupo.
  // 1 salto de confianza: express toma el penúltimo X-Forwarded-For, así que el
  // cliente no puede falsear su IP.
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
  );
  app.enableCors({ origin: process.env.API_CORS_ORIGIN?.split(',') ?? '*', credentials: true });

  // La documentación describe toda la superficie de la API (incluidas rutas de
  // plata) y no exige token para leerse: en producción queda apagada salvo que
  // se pida explícitamente con SWAGGER=on.
  const swaggerHabilitado =
    process.env.SWAGGER === 'on' ||
    (process.env.NODE_ENV !== 'production' && process.env.SWAGGER !== 'off');
  if (swaggerHabilitado) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Ferretería ERP API')
      .setDescription('API del ERP/CRM single-tenant (DIAN Colombia)')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerConfig));
  }

  const port = Number(process.env.API_PORT ?? 3001);
  await app.listen(port);
}

bootstrap();
