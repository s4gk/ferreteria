import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AuditoriaModule } from './auditoria/auditoria.module';
import { AuthModule } from './auth/auth.module';
import { CajasModule } from './cajas/cajas.module';
import { ConfiguracionModule } from './configuracion/configuracion.module';
import { CarteraModule } from './cartera/cartera.module';
import { ComprasModule } from './compras/compras.module';
import { CotizacionesModule } from './cotizaciones/cotizaciones.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { DosFactoresGuard } from './common/guards/dos-factores.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { FacturacionModule } from './facturacion/facturacion.module';
import { GestionModule } from './gestion/gestion.module';
import { HealthController } from './health/health.controller';
import { InventarioModule } from './inventario/inventario.module';
import { NotificacionesModule } from './notificaciones/notificaciones.module';
import { PedidosModule } from './pedidos/pedidos.module';
import { PrismaModule } from './prisma/prisma.module';
import { PromocionesModule } from './promociones/promociones.module';
import { ServiciosModule } from './servicios/servicios.module';
import { FinanzasModule } from './finanzas/finanzas.module';
import { ReportesModule } from './reportes/reportes.module';
import { SaludModule } from './salud/salud.module';
import { UsuariosModule } from './usuarios/usuarios.module';
import { VentasModule } from './ventas/ventas.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        transport:
          process.env.NODE_ENV !== 'production' ? { target: 'pino-pretty' } : undefined,
        redact: ['req.headers.authorization'],
      },
    }),
    // Rate limiting por IP (NFR seguridad). 100 req/min se quedaba corto para un
    // POS real: el buscador en vivo dispara una petición por tecla y la caja se
    // quedaba sin cupo a media venta. El login tiene su propio límite estricto.
    ThrottlerModule.forRoot([
      { ttl: 60_000, limit: Number(process.env.RATE_LIMIT ?? 600) },
    ]),
    PrismaModule,
    AuditoriaModule,
    AuthModule,
    InventarioModule,
    FacturacionModule,
    GestionModule,
    VentasModule,
    CajasModule,
    ConfiguracionModule,
    CarteraModule,
    UsuariosModule,
    NotificacionesModule,
    CotizacionesModule,
    PedidosModule,
    ComprasModule,
    ReportesModule,
    SaludModule,
    PromocionesModule,
    ServiciosModule,
    FinanzasModule,
    WhatsappModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: DosFactoresGuard },
  ],
})
export class AppModule {}
