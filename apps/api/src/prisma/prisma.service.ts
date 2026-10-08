import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@ferreteria/db';

/**
 * Servicio Prisma inyectable. Extiende el PrismaClient generado.
 * Centraliza la conexión para toda la aplicación NestJS.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super({
      /**
       * Los valores por omisión de Prisma (esperar 2 s a que le toque el turno
       * a una transacción y abortarla a los 5 s) se quedan cortos en el pico de
       * una ferretería.
       *
       * Una venta hace todo en una sola transacción y, dentro de ella, toma el
       * número de la resolución DIAN: esa fila obliga a que las ventas se
       * serialicen — no hay otra forma de que la numeración no salte. En una
       * ráfaga de varias cajas cobrando a la vez las transacciones se encolan, y
       * con 5 s la cola desbordaba: medido, 15 de 60 ventas simultáneas morían
       * con "Transaction already closed" (HTTP 500). El inventario NO se
       * corrompía —el kardex siguió cuadrando— pero la venta se perdía y la
       * cajera veía un error.
       *
       * Con estos márgenes la ráfaga se encola en vez de reventar. El techo real
       * medido es de ~8-10 ventas por segundo, de sobra para el negocio.
       */
      transactionOptions: {
        maxWait: 15_000,
        timeout: 30_000,
      },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
