# 📄 REQUERIMIENTOS — SISTEMA ERP/CRM FERRETERÍA (v2 consolidado)

> **Documento unificado.** Toma como base de alcance el listado original de requerimientos (doc 1), corrige las contradicciones detectadas contra el informe técnico (doc 2), incorpora los módulos de **Servicios Técnicos** y **Empleados/Asistencia**, y fija la capa fiscal a **DIAN Colombia**.
>
> **Decisiones de alcance fijadas:**
> - **Despliegue:** instancia única — **una sola ferretería** (single-tenant). **Decisión firme:** no se modela `tenant_id` ni RLS por tenant; no es un SaaS multi-empresa. Esto evita riesgo de fuga de datos entre empresas y simplifica el manejo fiscal (un solo NIT, una sola resolución, un solo certificado DIAN).
> - **Sin ecommerce ni portal B2B.** El sistema es exclusivamente de **gestión interna**. Se elimina el portal B2B (antiguo RF-OMN-02). Un canal de venta online queda fuera de alcance (ver §5 si se reconsidera a futuro).
> - **País / fiscal:** Colombia → **DIAN** (factura electrónica, XML UBL 2.1, CUFE, notas crédito/débito, documento soporte). *No* CFDI/México.
> - **Stack:** NestJS + Prisma + PostgreSQL (backend) · Next.js (frontend) · Redis + BullMQ (jobs) · monorepo TypeScript.
> - **Multi-bodega/sucursal:** sí (Yopal, Villanueva, Monterrey, Aguazul, Tauramena u otras), pero bajo una sola entidad jurídica.
> - **Configuración de empresa:** los datos de la empresa (NIT, resolución de numeración, certificado DIAN, logo/branding) viven en una tabla de **configuración**, no quemados en código. Esto es buena práctica de un sistema single-tenant — **no** lo convierte en multitenant.

---

## 0. Glosario y supuestos transversales

- **UDM:** Unidad de medida. Todo producto tiene una **UDM base** (la del kardex) y N **UDM de venta/compra** con factor de conversión.
- **Kardex:** Libro **append-only** (inmutable) de movimientos de inventario. El saldo disponible se **deriva/cachea** de los movimientos, nunca se edita un campo de saldo a mano.
- **Tercero:** Persona/empresa que puede ser **cliente y/o proveedor** a la vez (patrón estándar en Colombia para retenciones). Reemplaza las tablas separadas `cliente`/`proveedor`.
- **Precisión decimal:** cantidades en `NUMERIC(18,4)`; valores monetarios en `NUMERIC(18,2)` con redondeo COP configurable.
- **Concurrencia:** toda operación que descuente stock usa **bloqueo optimista** (`version`) o reserva, para resolver el caso de dos cajeros vendiendo la última unidad.

---

## 1. REQUERIMIENTOS FUNCIONALES

### 1.1 Inventario y Catálogo (INV)

* **RF-INV-01 — Gestión Multi-UDM.** Cada producto define una UDM base y equivalencias (ej. caja = 12 unidades). Toda venta/compra/movimiento convierte a UDM base antes de afectar kardex.
  * *Modelo:* tablas `unidad_medida` y `producto_udm(producto_id, udm_id, factor, es_base)`.
  * *Aceptación:* vender 1 "caja" descuenta 12 en UDM base; el costo y el precio se calculan según la UDM seleccionada.
* **RF-INV-02 — Stock fraccional (4 decimales).** Soporte de cantidades con 4 decimales para peso, longitud y volumen.
  * **Corrección crítica vs. doc 2:** las cantidades **no** pueden ser `INTEGER`. Usar `NUMERIC(18,4)` en kardex, líneas de venta/compra, kits y materiales de servicio.
* **RF-INV-03 — Kardex inmutable.** Registro histórico append-only de movimientos (entrada, salida, ajuste, traslado, devolución) sin edición ni borrado.
  * **Corrección crítica vs. doc 2:** el stock **no** es un campo mutable `inventario.cantidad`. Es una vista/caché derivada de `movimiento_inventario`. Ver §5.
  * *Aceptación:* no existe endpoint ni permiso que permita UPDATE/DELETE de un movimiento; las correcciones se hacen con un movimiento de signo contrario.
* **RF-INV-04 — Combos / Kits.** Producto compuesto que al facturarse descuenta el stock de sus componentes.
  * *Modelo:* `kit_componente(producto_kit_id, producto_componente_id, cantidad)` (auto-referencia sobre `producto`).
* **RF-INV-05 — Multi-bodega y traslados.** Control por bodega/sucursal y traslados internos con estados de doble verificación: **Borrador → En Tránsito → Recibido** (y opción de discrepancia al recibir).
  * *Modelo:* entidad `traslado` + `traslado_linea`; cada transición genera movimientos de kardex (salida en origen al despachar, entrada en destino al recibir).
* **RF-INV-06 — Lotes y vencimientos.** Trazabilidad por lote con alertas a 30, 60 y 90 días de caducidad.
  * *Modelo:* tabla `lote(producto_id, codigo, fecha_vencimiento, ...)`; los movimientos referencian `lote_id`. Las alertas son **jobs programados** (ver NFR async).
* **RF-INV-07 — Series para artículos de alto valor (nuevo).** Seguimiento por número de serie para herramienta/equipo costoso (garantías, RMA).
  * *Modelo:* tabla `serie(producto_id, numero_serie, estado)`.
* **RF-INV-08 — Etiquetas de código de barras (nuevo).** Generación e impresión de etiquetas EAN/UPC para productos, incluido un código por presentación/UDM (la unidad y la caja pueden tener EAN distinto).
  * *Modelo:* `codigo_barras_producto(producto_id, udm_id?, codigo unique)`; `producto.codigoBarras` se conserva como código principal. Impresión por plantilla (no requiere modelo persistente).
  * *Aceptación:* un producto puede tener N códigos; al escanear cualquiera se resuelve el producto y su UDM. La generación de etiquetas es un **job** (cola), no bloquea el POS.
* **RF-INV-09 — Toma física de inventario (nuevo).** Proceso completo: generar planilla de conteo (snapshot del saldo del kardex), capturar el conteo, conciliar diferencias y **postear el ajuste como movimiento de kardex**.
  * *Modelo:* `toma_fisica` + `toma_fisica_linea(cantidad_sistema, cantidad_contada, diferencia, ajuste_movimiento_id)`; estados `BORRADOR → EN_CONTEO → CONCILIADA → POSTEADA`.
  * *Aceptación:* al postear, cada diferencia genera un `movimiento_inventario` `AJUSTE_POSITIVO`/`AJUSTE_NEGATIVO` (refTipo `TOMA_FISICA`); no se edita ningún saldo a mano (coherente con RF-INV-03). La planilla congela `cantidad_sistema` al generarse para no contaminar el conteo con ventas en curso.
* **RF-INV-10 — Mermas y averías (nuevo).** Registro de pérdidas (roto, vencido, hurto, deterioro) con **causal**, para análisis de pérdida.
  * *Modelo:* `merma(causal, bodega, total)` + `merma_linea(producto, cantidad, costo, movimiento_id)`; enum `CausalMerma`.
  * *Aceptación:* postea `AJUSTE_NEGATIVO` (refTipo `MERMA`) valorizado al costo promedio; reporte de pérdida por causal y periodo.

### 1.2 Ventas y POS (POS)

* **RF-POS-01 — Interfaz Keyboard-First.** Operación principal por teclado con búsqueda predictiva instantánea (NFR: <250ms).
* **RF-POS-02 — Ventas en espera.** Pausar y recuperar transacciones temporalmente. *Decisión a confirmar:* ¿la venta en espera **reserva** stock o solo guarda el carrito? (recomendado: no reserva hasta confirmar pago).
* **RF-POS-03 — Cotizaciones.** Entidad propia con validez temporal, convertible a factura **revalidando inventario y precios** al momento de la conversión.
* **RF-POS-04 — Pagos múltiples.** Un mismo comprobante se salda con varios métodos simultáneos (efectivo, transferencia, crédito, datáfono).
  * **Corrección vs. doc 2:** el pago debe modelarse con **dimensión de método** (`pago_linea(metodo, monto, referencia)`), no como un monto único.
* **RF-POS-05 — Facturación electrónica DIAN.** Ver módulo dedicado §1.8.
* **RF-POS-06 — Devoluciones y notas crédito (nuevo, faltaba en doc 1).** Devolución total/parcial desde POS que reintegra stock al kardex y emite **nota crédito** electrónica.
* **RF-POS-07 — Modo contingencia (nuevo, crítico).** Si DIAN o el internet no responden, la venta se completa en **contingencia** (numeración de contingencia) y el documento se transmite/legaliza al restablecerse el servicio. Sin esto, una caída de red detiene la caja.
* **RF-POS-08 — Concurrencia / reserva de stock (nuevo).** Control de bloqueo optimista para evitar sobreventa de la última unidad entre cajas concurrentes.
* **RF-POS-09 — Impresión térmica.** Plantillas para tickets 58mm/80mm además del PDF fiscal.
* **RF-POS-10 — Escaneo de código de barras (nuevo, crítico).** El lector EAN/UPC es input principal del POS, **junto** a la búsqueda keyboard-first ya existente (RF-POS-01). El lector se comporta como teclado (HID): la lectura resuelve el producto vía `codigo_barras_producto` (RF-INV-08) y agrega la línea con su UDM.
  * *Aceptación:* escanear un código añade la línea sin pasar por el buscador; un código no encontrado avisa sin romper el flujo de caja.
* **RF-POS-11 — Báscula / balanza para venta a granel (nuevo, crítico).** Venta por peso/longitud (tornillería, cable por metro, cemento/arena) aprovechando el stock fraccional `NUMERIC(18,4)` (RF-INV-02).
  * *Modelo:* `producto.pesable`; parámetros de báscula en `configuracion_empresa` (`bascula_prefijo`, `bascula_divisor_peso`). Soporta dos modos: (a) lectura directa del peso desde la balanza, y (b) **etiqueta EAN-13 peso-embebido** (prefijo de balanza → el código trae el peso, no una cantidad unitaria).
  * *Aceptación:* al escanear una etiqueta de balanza se interpreta el peso embebido como cantidad en UDM base; el precio se calcula sobre esa cantidad fraccional.

> **Nota de modelo POS:** una venta de mostrador **es** la factura; no debe forzarse a pasar por una `orden_venta`. El flujo `orden → factura` 1:1 del doc 2 se reemplaza por: factura directa en POS, y `pedido` (orden) solo para venta por encargo/backorder. Ver §5.

### 1.3 Clientes y Cartera (CLI)

* **RF-CLI-01 — Listas de precios.** Segmentación automática por perfil (General, Mayorista, Contratista).
  * **Corrección vs. doc 2:** no existe un único `producto.precio_unitario`. Modelar `lista_precio` + `precio_producto(producto_id, lista_id, precio, udm_id)`.
* **RF-CLI-02 — Control de crédito.** Bloqueo automático de facturación por superar cupo o por facturas en mora.
  * *Modelo:* campos `limite_credito`, `saldo_cartera`, `dias_mora` en el tercero; regla de bloqueo evaluada en el flujo de facturación.
* **RF-CLI-03 — Estado de cartera.** Reportes de deuda por antigüedad (aging) y registro de recibos de caja / abonos.

### 1.4 Compras y Proveedores (COM)

* **RF-COM-01 — Alertas de reorden.** Sugerencias de compra al llegar al stock mínimo (job programado, no cálculo en línea).
* **RF-COM-02 — Costo promedio ponderado.** Recálculo automático del costo al ingresar mercancía.
  * **Corrección vs. doc 2:** el modelo necesita campo de **costo** y lógica de costeo (no existía). Definir si **fletes/descuentos de compra** entran al costo.
* **RF-COM-03 — Cuentas por pagar.** Agenda de vencimientos con proveedores; pagos parciales/totales.
* **RF-COM-04 — Recepciones parciales / backorder de compra (nuevo).** Una orden de compra puede recibirse en varias entregas.
* **RF-COM-05 — Documento soporte DIAN (nuevo).** Generación de documento soporte para compras a no obligados a facturar electrónicamente.
* **RF-COM-06 — Devolución a proveedor (nuevo, crítico).** Flujo inverso a la compra: devolver mercancía defectuosa, afectando el kardex y generando la **nota débito** correspondiente.
  * *Modelo:* `devolucion_proveedor(proveedor, bodega, orden_compra?, motivo, total)` + `devolucion_proveedor_linea(producto, cantidad, costo, movimiento_id)`; estados `BORRADOR → CONFIRMADA`; enlaza un `documento_fiscal` tipo `NOTA_DEBITO` (vía outbox DIAN, RF-FE-03).
  * *Aceptación:* al confirmar postea `DEVOLUCION_PROVEEDOR` (salida) valorizado al costo de la capa devuelta, descuenta la CxP si aplica y encola la nota débito.
  * ⚠️ *Pendiente DIAN:* el mecanismo fiscal exacto (nota débito propia vs. nota crédito que emite el proveedor vs. ajuste sobre el documento soporte) debe confirmarse contra el anexo técnico vigente antes de fijar el XML (ver §5).

### 1.5 Logística y Despachos (LOG)

* **RF-LOG-01 — Consolidación de carga.** Agrupación de pedidos validando peso y volumen máximo del vehículo.
* **RF-LOG-02 — Trazabilidad.** Hojas de ruta y estados ("En Ruta", "Entregado") vía móvil.
* **RF-LOG-03 — Liquidación de fletes.** Parametrización de costo de envío por distancia geográfica o volumen.
  * *Modelo (faltaba por completo en doc 2):* `vehiculo`, `ruta`, `ruta_parada`, `flete`.

### 1.6 Financiero y Cajas (FIN)

* **RF-FIN-01 — Arqueo ciego.** Cierre de caja ocultando el saldo teórico al cajero.
* **RF-FIN-02 — Control de sangrías.** Registro obligatorio, categorizado y justificado de salidas de efectivo en turno.
* **RF-FIN-03 — Apertura de caja / fondo inicial y turnos (nuevo).** Apertura con base inicial, asociación de movimientos al turno y al cajero.
* **RF-FIN-04 — Conciliación bancaria (nuevo).** Cruce de pagos/transferencias contra extracto.

### 1.7 Servicios Técnicos / Órdenes de Trabajo (SRV) — *conservado del doc 2*

* **RF-SRV-01 — Orden de servicio.** Registrar reparación/mantenimiento con cliente, técnico asignado, diagnóstico y estado.
* **RF-SRV-02 — Materiales y horas.** Imputar materiales (descuenta inventario) y tiempo de mano de obra.
* **RF-SRV-03 — Facturación de servicio.** Al cerrar la orden genera factura/nota de servicio.
* **RF-SRV-04 — Garantías / RMA (nuevo).** Vincular series (RF-INV-07) a garantías y devoluciones técnicas.

### 1.8 Facturación Electrónica DIAN (FE) — *capa fiscal Colombia*

* **RF-FE-01 — Emisión.** Generación de XML UBL 2.1, cálculo de **CUFE**, firma y transmisión a DIAN (ambiente de **habilitación** y **producción**).
* **RF-FE-02 — Numeración.** Manejo de **resolución de numeración** (rangos, vigencia, prefijos) por punto de venta.
* **RF-FE-03 — Notas crédito y débito.** Emisión y referencia al documento original.
* **RF-FE-04 — Impuestos.** Motor de **IVA** por línea (tarifas diferenciadas), base gravable, e **INC/retenciones** cuando aplique.
  * **Corrección crítica:** el SQL del doc 2 no tiene impuestos. `factura.total` es insuficiente. Ver §5.
* **RF-FE-05 — Contingencia.** Coherente con RF-POS-07.
* **RF-FE-06 — Proveedor tecnológico.** Integración vía proveedor autorizado o directo DIAN (definir).

> ⚠️ Verificar la **versión vigente del anexo técnico DIAN** y la resolución aplicable al iniciar el desarrollo, ya que cambian periódicamente.

### 1.9 Empleados y Asistencia (EMP) — *conservado del doc 2*

* **RF-EMP-01 — Maestro de empleados** con datos personales, cargo y rol.
* **RF-EMP-02 — Asistencia básica** (entradas/salidas, calendario) para auditoría.
* **RF-EMP-03 — Altas/bajas/modificaciones** con registro en auditoría.

### 1.10 Notificaciones / WhatsApp (NOT)

* **RF-NOT-01 — Integración WhatsApp.** Envío automatizado de PDFs (facturas, cotizaciones, estados de entrega).
  * *Detalle técnico (faltaba):* vía **WhatsApp Business API** (Meta Cloud API / Twilio / Gupshup) + pipeline de generación de PDF; envíos como **jobs** en cola.

> *Portal B2B / autoservicio de clientes: eliminado del alcance (decisión §0). El sistema es de uso interno.*

### 1.11 Reportes y Auditoría

* **RF-REP-01 — Reportes/Dashboards.** Ventas por periodo, inventario, cartera (aging), flujo de caja, márgenes, rotación de inventario, fill rate. Filtros y export a PDF/Excel.
* **RF-AUD-01 — Auditoría inmutable.** Registro de usuario, fecha/hora, IP y detalle de cambios críticos.
  * *Definición técnica de "inmutable" (faltaba):* tabla **append-only** con `DELETE`/`UPDATE` revocados por permisos de BD; opcional **encadenamiento por hash** (hash del registro previo) para detección de manipulación.

### 1.12 Tributario colombiano (TRIB) — *capa fiscal completa*

> Complementa el motor de impuestos de §1.8. El IVA/INC ya se calculan **por línea** con base gravable (`factura_linea_impuesto`); aquí se cierra ICA municipal, retenciones por UVT y reportes fiscales. Todas las tarifas/bases son **parametrizables**, nunca quemadas en código.

* **RF-TRIB-01 — IVA diferenciado por producto.** Cada producto declara su clasificación de IVA: **19%, 5%, exento (0% con derecho a descontable) o excluido (no causa)**. La base gravable se calcula por línea.
  * *Modelo:* `producto.clasificacionIva` (`GRAVADO_19 | GRAVADO_5 | EXENTO | EXCLUIDO`) + `producto.ivaImpuestoId` → `impuesto(tipo=IVA, tarifa, codigoDian)`. La línea genera su `factura_linea_impuesto`.
* **RF-TRIB-02 — INC (impuesto al consumo) cuando aplique.** Algunos productos causan INC además/en vez de IVA.
  * *Modelo:* `producto.incAplica` + `producto.incImpuestoId` → `impuesto(tipo=INC)`. Se liquida por línea igual que el IVA.
* **RF-TRIB-03 — ICA municipal por sede.** La ferretería opera en **5 municipios** (Yopal, Villanueva, Monterrey, Aguazul, Tauramena) con tarifas distintas → tarifa de ICA por **municipio + actividad (CIIU)**.
  * *Modelo:* `tarifa_ica(municipio, actividad_ciiu, tarifa_x_mil)`; el municipio de causación es el de la **bodega** que factura.
* **RF-TRIB-04 — Retenciones (reteFuente, reteIVA, reteICA, autorretención).** Cálculo con **base y tope en UVT parametrizables** (no quemados), aplicado a **nivel documento por concepto** (decisión confirmada con el usuario; el IVA/INC siguen por línea).
  * *Modelo:* `uvt(anio, valor)` + `concepto_retencion(tipo, tarifa, base_uvt, codigoDian, cuentaPuc)` + `factura_retencion(concepto, base, tarifa, valor)`; `factura.retencionTotal`. Los flags del tercero (`autorretenedor`, `granContribuyente`, `regimen`, `responsableIva`) determinan qué retenciones aplican.
  * *Aceptación:* si la base de la operación supera el mínimo en UVT del concepto, se liquida la retención y se descuenta del total a pagar; en caso contrario no se retiene.
* **RF-TRIB-05 — Impuesto a nivel de línea.** La base gravable se determina **por línea** (no solo total de factura), soportando combinaciones de tarifas en un mismo comprobante. *(Ya soportado por `factura_linea_impuesto`; se consolida aquí como requerimiento explícito.)*
* **RF-TRIB-06 — Información exógena (medios magnéticos DIAN).** Generación de los formatos de información exógena a partir de terceros, documentos, impuestos y retenciones.
  * ⚠️ *Pendiente DIAN:* los formatos y especificaciones cambian por resolución anual; se construyen como **export parametrizable**, no se fija el layout hasta confirmar la resolución vigente.
* **RF-TRIB-07 — Certificados de retención.** Emisión de certificados de reteFuente, reteIVA y reteICA por tercero y periodo, a partir de `factura_retencion`.
* **RF-TRIB-08 — Libro / registro de IVA.** Reporte de IVA generado y descontable por periodo, derivado de `factura_linea_impuesto` (ventas) y de las compras/documento soporte.

> ⚠️ **Verificar contra el anexo técnico DIAN vigente** antes de fijar detalles: **valor del UVT del año**, bases mínimas en UVT de cada retención, tarifas de ICA por municipio, y **códigos de tarifa DIAN** para el XML UBL. Mientras no se confirmen, viven como datos semilla parametrizables (tablas `uvt`, `tarifa_ica`, `concepto_retencion`, `impuesto.codigoDian`).

### 1.12bis Integración contable (CONT) — *integración, NO contabilidad propia*

> **Decisión firme:** el sistema **no** construye contabilidad (PUC, asientos, estados financieros). En su lugar expone una **capa de exportación desacoplada** hacia software contable externo, con el mismo patrón puerto/adaptador del proveedor DIAN (`feAdapter`).

* **RF-CONT-01 — Outbox de eventos contables.** Cada documento relevante (factura, nota crédito/débito, recibo de caja, pago a proveedor, documento soporte) genera un **evento contable** normalizado en cola para exportación.
  * *Modelo:* `evento_contable(tipo, refTipo, refId, payload, estado, adapter, externoId)`, estados `PENDIENTE → EXPORTADO | ERROR | IGNORADO`. Procesado por **job** (BullMQ), nunca en línea con la venta.
* **RF-CONT-02 — Adaptadores intercambiables.** Soporte para **Siigo, Alegra, World Office, Helisa** mediante adaptador seleccionable por configuración (`configuracion_empresa.contableAdapter`), para poder cambiar de proveedor sin reescritura.
* **RF-CONT-03 — Mapeo de cuentas PUC.** Los conceptos internos (venta gravada, IVA generado, retenciones, cartera, etc.) se mapean a cuentas PUC en **configuración**, no en código.
  * *Modelo:* `mapeo_cuenta_contable(concepto, cuentaPuc)`.

### 1.13 CRM ligero (CRM) — *ligero, no full CRM*

> **Decisión firme:** CRM ligero. **No** se construye embudo de ventas/oportunidades ni CRM completo.

* **RF-CRM-01 — Historial de compras por cliente.** Vista del historial de compra por tercero, **derivada de `factura`** (no se duplica el dato).
* **RF-CRM-02 — Segmentación básica.** Clasificación de clientes en segmentos (p. ej. frecuente, mayorista, inactivo) por reglas simples.
  * *Modelo:* `segmento_cliente(nombre, criterio)` + `tercero.segmentoId`.
* **RF-CRM-03 — Campañas / recordatorios.** Ganchos para campañas y recordatorios **reutilizando el módulo WhatsApp existente** (RF-NOT-01) vía cola de envíos.
  * *Modelo:* `campana(canal, mensaje, segmento, programadaPara)` + `campana_envio(tercero, estado)`. Los envíos son **jobs**.

### 1.14 Promociones y apartados (PROM) — *ligero*

* **RF-PROM-01 — Descuentos por volumen.** Descuento automático al superar una cantidad.
* **RF-PROM-02 — Descuento por pronto pago.** Descuento por pago de contado/anticipado dentro de N días.
* **RF-PROM-03 — Promoción NxM (2x1, 3x2).** Lleva N, paga M.
  * *Modelo común (RF-PROM-01..03):* `promocion(tipo, cantidadMinima, cantidadPaga, porcentaje, diasProntoPago, vigencia)` + `promocion_producto(producto? | categoria?)`; enum `TipoPromocion (VOLUMEN | PRONTO_PAGO | NXM | DESCUENTO)`. La promoción se evalúa en el POS al armar la línea.
* **RF-PROM-04 — Apartados con anticipo (separe).** Separar un artículo (común en artículos grandes), **abonar** y completar el pago después.
  * *Modelo:* `apartado(tercero, bodega, total, abonado, saldo, venceEn, version)` + `apartado_linea(producto, cantidad, cantidad_base)` + `apartado_abono(monto, metodo)`; estados `ABIERTO → COMPLETADO | VENCIDO | ANULADO`.
  * **Decisión confirmada con el usuario:** el apartado **reserva stock desde el primer abono**, usando bloqueo optimista (`apartado.version`, coherente con RF-POS-08). Al completar el pago se convierte en `factura` (`apartado.facturaId`); si vence sin pagar, se libera la reserva.

---

## 2. REQUERIMIENTOS NO FUNCIONALES

### 2.1 UI/UX
- **Estética premium**, alejada de interfaces contables genéricas.
- **Responsividad:** escritorio/tablet para POS; **móvil nativo/PWA** para entregas logísticas.

### 2.2 Rendimiento
- Búsqueda POS **<250ms** (NFR duro, validar con pruebas de carga).
- Resto de consultas clave **<1s**.
- **Procesamiento en segundo plano** (cola **BullMQ + Redis**): recálculos de costo, alertas de vencimiento/reorden, envío de WhatsApp/PDF, transmisión DIAN.

### 2.3 Seguridad y control
- **RBAC estricto** (ej. cajeros no ven costos ni márgenes); descuentos por encima de un % requieren autorización.
- **Auditoría inmutable** (RF-AUD-01).
- **Autenticación JWT con refresco**; añadir **2FA**, rate limiting, lockout por intentos, gestión de secretos.
- Mitigación OWASP (inyección, XSS, CSRF), cifrado en tránsito (TLS) y de credenciales en reposo (bcrypt/argon2).

### 2.4 Observabilidad y continuidad (nuevo)
- Logging estructurado + tracing (Sentry / OpenTelemetry).
- **Backups** automáticos de BD fuera del servidor principal + procedimiento de restauración probado.
- Pruebas de carga (**k6**) para validar el NFR de 250ms.

---

## 3. MODELO DE DATOS — correcciones obligatorias

El modelo del doc 2 sirve como punto de partida pero **debe corregirse** en estos puntos (resumen de las contradicciones ya señaladas):

| Requerimiento | Modelo doc 2 (incorrecto) | Corrección |
|---|---|---|
| RF-INV-02 stock fraccional | `cantidad INTEGER` | `NUMERIC(18,4)` |
| RF-INV-03 kardex inmutable | `inventario.cantidad` mutable | tabla `movimiento_inventario` append-only; saldo derivado |
| RF-INV-01 multi-UDM | sin tablas de UDM | `unidad_medida`, `producto_udm` |
| RF-INV-05 traslados | inexistente | `traslado`, `traslado_linea` con estados |
| RF-INV-06 lotes | solo en prosa | tabla `lote` con `fecha_vencimiento` |
| RF-INV-04 kits | inexistente | `kit_componente` (auto-ref) |
| RF-CLI-01 listas de precio | `producto.precio_unitario` único | `lista_precio`, `precio_producto` |
| RF-CLI-02 crédito | no modelado | `limite_credito`, `saldo_cartera` en tercero |
| RF-POS-04 pagos múltiples | cobro de monto único | `pago_linea(metodo, monto, ref)` |
| RF-COM-02 costo promedio | sin costo | campo costo + capas/lógica de costeo |
| RF-FE-04 impuestos | sin impuestos | `impuesto`, impuesto por línea, base gravable |
| cliente/proveedor | tablas separadas | modelo **tercero** unificado |
| montos | `NUMERIC(10,2)` (topa ~100M COP) | `NUMERIC(18,2)` + redondeo COP |
| factura↔orden | 1:1 rígido | POS = factura directa; orden solo para encargo |

> **Single-tenant:** al ser una sola ferretería, **no** se agrega `tenant_id` ni RLS por tenant. La separación se mantiene a nivel de **bodega/sucursal**, no de inquilino.

### 3.1 Impacto de los módulos nuevos sobre el modelo existente

Las extensiones (TRIB, código de barras/báscula, toma física, mermas, devolución a proveedor, CONT, CRM, PROM) **no rompen** ningún patrón establecido; reutilizan kardex append-only, tercero unificado, outbox DIAN, `NUMERIC(18,4)/(18,2)` y bloqueo optimista. Cambios sobre tablas existentes (todos aditivos, sin borrar columnas):

| Tabla existente | Cambio | Motivo |
|---|---|---|
| `producto` | + `pesable`, `clasificacionIva`, `ivaImpuestoId`, `incAplica`, `incImpuestoId`; + relación `codigos_barras` | RF-TRIB-01/02, RF-POS-11, RF-INV-08 |
| `tercero` | + `regimen`, `autorretenedor`, `granContribuyente`, `actividadCiiu`, `segmentoId` | RF-TRIB-04 (retenciones), RF-CRM-02 |
| `impuesto` | + `codigoDian`; + relaciones IVA/INC de producto | XML UBL, RF-TRIB-01/02 |
| `factura` | + `retencionTotal`; + relaciones `retenciones`, `apartado` | RF-TRIB-04, RF-PROM-04 |
| `configuracion_empresa` | + parámetros báscula, adaptador contable, autorretención/municipio | RF-POS-11, RF-CONT-02, RF-TRIB |
| `documento_fiscal` | + `devolucionProveedorId` (nota débito) | RF-COM-06 |
| `bodega` / `orden_compra` / `categoria` / `unidad_medida` | relaciones inversas a las nuevas entidades | — |

- **Kardex:** toma física, mermas y devolución a proveedor **no agregan tipos de movimiento**; usan `AJUSTE_POSITIVO/NEGATIVO` y `DEVOLUCION_PROVEEDOR` (ya existían) con `refTipo` distintivo.
- **Reserva de stock:** el apartado reutiliza el mismo mecanismo de `version` de RF-POS-08; no introduce un patrón de reserva nuevo.
- **Outbox:** la integración contable (`evento_contable`) replica el patrón outbox ya usado para DIAN (`documento_fiscal`).
- **Migración:** aplicada como `..._extension_tributario_inventario_crm_promociones` (21 tablas nuevas, columnas aditivas); el `0_init` previo quedó baselined en `_prisma_migrations`.

---

## 4. ARQUITECTURA TÉCNICA

- **Backend:** NestJS (modular, DI, testeable).
- **ORM/BD:** Prisma + PostgreSQL (ACID, NUMERIC de alta precisión, JSON, índices para POS).
- **Frontend:** Next.js (POS web en modo kiosko; back-office de gestión; PWA móvil para logística).
- **Async:** **Redis + BullMQ** para todos los jobs (alertas, recálculos, DIAN, WhatsApp/PDF).
- **WhatsApp:** WhatsApp Business API (Meta Cloud API / Twilio / Gupshup) — definir proveedor.
- **Archivos:** almacenamiento externo (S3/GCS); en BD solo la URL.
- **Auth:** JWT (access + refresh) + 2FA.
- **Despliegue:** Docker + CI/CD (GitHub Actions), migraciones Prisma, entornos staging/prod, backups.
- **Monorepo** TypeScript (DTOs/tipos compartidos backend↔frontend).

---

## 5. RIESGOS Y DECISIONES PENDIENTES

1. **Versión del anexo técnico DIAN** y proveedor de facturación electrónica (directo vs. autorizado).
2. **¿La venta en espera / cotización reserva stock?** (recomendado: no, hasta confirmar pago). *Nota:* el **apartado** sí reserva desde el primer abono (RF-PROM-04, confirmado).
3. **Política de costeo:** ¿fletes y descuentos de compra entran al costo promedio?
4. **Redondeo COP** (a $50/$100) y manejo de decimales en moneda.
5. **Alcance de servicios técnicos:** ¿incluye alquiler de equipo / corte de llaves, o solo reparación?
6. **Política de contingencia DIAN** y comportamiento offline del POS.
7. **Parámetros tributarios a confirmar con el contador / anexo DIAN (RF-TRIB):** valor del **UVT** del año, **bases mínimas en UVT** de reteFuente/reteIVA/reteICA, **tarifas de ICA** por los 5 municipios y actividad CIIU, y **códigos de tarifa DIAN** (IVA/INC/retención) para el XML UBL. Todos parametrizables (no quemados); cargados como semilla provisional.
8. **Mecanismo fiscal de la devolución a proveedor (RF-COM-06):** nota débito propia vs. nota crédito del proveedor vs. ajuste al documento soporte.
9. **Formatos de información exógena y plantillas de certificados de retención (RF-TRIB-06/07):** dependen de la resolución anual vigente.

> **Fuera de alcance (decisión firme):** ecommerce B2C y portal B2B. Si en el futuro se reconsidera, la arquitectura del §4 lo soporta **sin reescritura**: sería otro frontend consumiendo la misma API, más un módulo de pagos (Wompi/PayU/PSE) e integración de envíos. El único cuidado es dejar las APIs de catálogo/precio/stock consumibles por un canal externo. No se construye nada de esto ahora.

---

## 6. ROADMAP SUGERIDO (por fases)

1. **Fase 1 — Núcleo operativo:** Inventario (multi-UDM, kardex inmutable, multi-bodega), Compras (costo promedio, CxP), POS básico + Facturación DIAN.
2. **Fase 2 — Finanzas y cartera:** Cajas (arqueo ciego, sangrías, turnos), Clientes/Cartera (listas de precio, crédito, aging), CxC/CxP completas, conciliación.
3. **Fase 3 — Seguridad y control:** RBAC fino, auditoría inmutable, 2FA, observabilidad, pruebas de carga.
4. **Fase 4 — Logística:** consolidación de carga, hojas de ruta móviles, liquidación de fletes.
5. **Fase 5 — Servicios técnicos y empleados:** órdenes de trabajo, garantías/RMA, asistencia.
6. **Fase 6 — Notificaciones y extras:** WhatsApp API, promociones, dashboards avanzados.

> Recomendación: aprobar cada fase antes de avanzar a la siguiente.
