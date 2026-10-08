import { Module } from '@nestjs/common';
import { AuditoriaModule } from '../auditoria/auditoria.module';
import { NotificacionesModule } from '../notificaciones/notificaciones.module';
import { InventarioModule } from '../inventario/inventario.module';
import { CotizacionesModule } from '../cotizaciones/cotizaciones.module';
import { AgenteService } from './agente.service';
import { ConsultasToolset } from './consultas.toolset';
import { IdentidadService } from './identidad.service';
import { ConocimientoService } from './conocimiento.service';
import { MemoriaExtractor } from './memoria.extractor';
import { WaAdminController } from './wa-admin.controller';
import { WhatsappController } from './whatsapp.controller';
import { TraspasoService } from './traspaso.service';
import { TraspasoController } from './traspaso.controller';

/**
 * Agente de WhatsApp del ERP, montado sobre la librería `@s4gk/wa-agent`.
 *
 * El reparto de responsabilidades es el que propone la librería:
 *   · `IdentidadService` → quién es el número que escribe (y con qué permisos).
 *   · `ConsultasToolset` → qué sabe hacer una ferretería (consulta y cotiza,
 *      reutilizando los servicios del ERP en vez de duplicar sus cálculos).
 *   · `AgenteService`    → configura el motor y el transporte (Kapso).
 *   · `WhatsappController` → recibe el webhook, valida firma, despacha.
 *   · `MemoriaExtractor`  → qué hechos vale la pena recordar de cada persona.
 *   · `WaAdminController` → el panel de la librería, tras el login del ERP.
 *   · `TraspasoService`   → a quién se avisa cuando el bot se aparta, y cuándo
 *      vuelve a responder. Sin destinatarios configurados no se monta.
 *
 * Todo lo demás —historial, deduplicación, rate-limit, transcripción de notas de
 * voz, confirmación de escrituras, auditoría— lo pone el motor. Actualizar la
 * versión del paquete mejora el bot sin tocar este módulo.
 */
@Module({
  imports: [AuditoriaModule, InventarioModule, CotizacionesModule, NotificacionesModule],
  controllers: [WhatsappController, WaAdminController, TraspasoController],
  providers: [
    AgenteService,
    IdentidadService,
    ConsultasToolset,
    MemoriaExtractor,
    ConocimientoService,
    TraspasoService,
  ],
  exports: [AgenteService, ConocimientoService],
})
export class WhatsappModule {}
