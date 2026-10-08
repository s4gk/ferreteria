import { Job } from 'bullmq';
import { prisma } from '@ferreteria/db';

/**
 * Alertas de inventario (RF-INV-06 / RF-COM-01):
 *  - Lotes próximos a vencer (30/60/90 días).
 *  - Productos por debajo del stock mínimo (sugerencia de reorden).
 * Se ejecuta como job programado (cron) encolado por la API/scheduler.
 */
export async function procesarAlertasInventario(_job: Job): Promise<{ vencimientos: number; reorden: number }> {
  const ahora = new Date();
  const en90dias = new Date(ahora.getTime() + 90 * 24 * 60 * 60 * 1000);

  const lotesPorVencer = await prisma.lote.findMany({
    where: { fechaVencimiento: { gte: ahora, lte: en90dias } },
    include: { producto: true },
  });

  // Reorden: comparar saldo proyectado vs stock mínimo.
  const saldosBajos = await prisma.saldoInventario.findMany({
    include: { producto: true },
  });
  const reorden = saldosBajos.filter(
    (s) => Number(s.cantidad) <= Number(s.producto.stockMinimo) && Number(s.producto.stockMinimo) > 0,
  );

  // TODO(Fase 6): emitir notificaciones (WhatsApp/email) con estos resultados.
  return { vencimientos: lotesPorVencer.length, reorden: reorden.length };
}
