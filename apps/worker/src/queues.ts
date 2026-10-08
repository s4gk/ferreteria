import { Queue } from 'bullmq';
import IORedis from 'ioredis';

export const connection = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null,
});

/** Nombres de cola centralizados (compartidos entre productor API y worker). */
export const COLAS = {
  COSTO: 'recalculo-costo',
  ALERTAS: 'alertas-inventario', // vencimientos / reorden
  DIAN: 'transmision-dian',
  NOTIFICACIONES: 'notificaciones', // WhatsApp / PDF
} as const;

export const colaCosto = new Queue(COLAS.COSTO, { connection });
export const colaAlertas = new Queue(COLAS.ALERTAS, { connection });
export const colaDian = new Queue(COLAS.DIAN, { connection });
export const colaNotificaciones = new Queue(COLAS.NOTIFICACIONES, { connection });
