import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuditoriaController } from './auditoria.controller';
import { AuditoriaInterceptor } from './auditoria.interceptor';
import { AuditoriaService } from './auditoria.service';

/**
 * Bitácora inmutable (RF-AUD-01). Global para que AuthService y cualquier
 * módulo puedan inyectar AuditoriaService; el interceptor se registra
 * globalmente y audita toda mutación (POST/PUT/PATCH/DELETE).
 */
@Global()
@Module({
  controllers: [AuditoriaController],
  providers: [
    AuditoriaService,
    { provide: APP_INTERCEPTOR, useClass: AuditoriaInterceptor },
  ],
  exports: [AuditoriaService],
})
export class AuditoriaModule {}
