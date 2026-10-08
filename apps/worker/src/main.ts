import './instrument'; // Sentry: debe ir antes de cargar el resto.
import * as Sentry from '@sentry/node';
import { Worker } from 'bullmq';
import pino from 'pino';
import { COLAS, connection } from './queues';
import { procesarAlertasInventario } from './processors/alertas.processor';
import { procesarTransmisionDian } from './processors/dian.processor';

const log = pino({ name: 'worker' });

/**
 * Punto de entrada del worker BullMQ.
 * Registra los procesadores de cada cola. Los jobs los encola la API.
 * (Procesadores de costo y notificaciones se añaden en sus fases.)
 */
function main() {
  const workers = [
    new Worker(COLAS.ALERTAS, procesarAlertasInventario, { connection }),
    new Worker(COLAS.DIAN, procesarTransmisionDian, { connection }),
  ];

  for (const w of workers) {
    w.on('completed', (job) => log.info({ cola: w.name, job: job.id }, 'job completado'));
    w.on('failed', (job, err) => {
      log.error({ cola: w.name, job: job?.id, err: err.message }, 'job falló');
      // Un job que falla es invisible: no hay usuario mirando una pantalla.
      // Sin esto, una transmisión a la DIAN que revienta de madrugada no se
      // entera nadie hasta que el cliente pregunta por su factura.
      Sentry.withScope((scope) => {
        scope.setContext('job', { cola: w.name, id: job?.id, nombre: job?.name, intentos: job?.attemptsMade });
        Sentry.captureException(err);
      });
    });
  }

  log.info('Worker iniciado. Colas: %s', Object.values(COLAS).join(', '));
}

main();
