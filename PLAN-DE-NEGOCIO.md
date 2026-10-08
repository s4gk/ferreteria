# Plan y modelos de negocio — ERP Ferretería

**Versión:** 1.0 · **Fecha:** 28 de julio de 2026
**Producto:** ERP/CRM/POS para ferreterías colombianas, multi-bodega, con facturación electrónica DIAN (vía Alegra), WhatsApp y funciones de IA.
**Arquitectura comercial de base:** **una instancia por cliente** (single-tenant), decisión ya fijada en el proyecto.

> Supuestos monetarios: TRM $3.206 COP/USD (28-jul-2026); se calcula con **$3.200** redondeado. Todos los precios en COP **sin IVA**, salvo indicación. IVA 19% aplica tanto a licencia como a suscripción.

---

## 1. Resumen ejecutivo

Se proponen **dos modelos de comercialización** del mismo producto:

| | **Modelo A — Licencia financiada** | **Modelo B — Suscripción (renta)** |
|---|---|---|
| Naturaleza | Licencia de uso **perpetua**, pagada en cuotas | Servicio gestionado mensual |
| Ingreso para ti | Alto y concentrado al inicio (caja) | Recurrente y predecible (valor de empresa) |
| Infra, WhatsApp, IA | **Los paga el cliente**, a su nombre | **Incluidos** en la mensualidad, con topes |
| Soporte y mantenimiento | Contrato aparte (AMS), obligatorio el 1er año | Incluido |
| Riesgo operativo | Del cliente (su servidor, sus credenciales) | Tuyo |
| Cliente ideal | Ferretería consolidada, con caja y área de sistemas o contratista de TI | Ferretería que quiere cero capex y cero administración |
| Punto de indiferencia | El Modelo A le sale más barato al cliente **a partir del mes ~34** | Más barato para el cliente los primeros ~3 años (y 45% más barato el año 1) |

**Recomendación:** vender el **Modelo B por defecto** y ofrecer el Modelo A solo cuando el cliente lo exija (política de capex, desconfianza a la nube, o exigencia de "quedarse con el sistema"). Motivo: el Modelo B multiplica el valor del negocio (ingreso recurrente), amortiza el costo de soporte que igual vas a pagar, y evita el escenario peor — un cliente que ya pagó todo y sigue llamando.

**Regla de oro para el Modelo A:** *nunca* vender licencia perpetua sin contrato de soporte (AMS) obligatorio el primer año. Sin eso, el cliente paga una vez y tú quedas con obligación indefinida de atenderlo.

---

## 2. Qué se está vendiendo (alcance del producto)

Base ya construida y verificada end-to-end:

- **Ventas y POS**: venta contado/crédito, turnos de caja con arqueo ciego, base de caja fijada por administración, cajero anclado a su caja/sede, cliente consumidor final / registrado / ocasional, código de barras y báscula (granel), cotizaciones, pedidos, apartados con reserva de stock, promociones (volumen / NxM / pronto pago), devoluciones y notas crédito.
- **Inventario**: kardex append-only con costo promedio ponderado y bloqueo optimista (anti-sobreventa), multi-bodega, traslados, multi-UDM, toma física, mermas, alertas de reorden, editor de producto.
- **Compras**: órdenes, recepciones parciales con prorrateo de flete al costo, CxP con aging y pagos, devolución a proveedor con nota débito.
- **Clientes y cartera**: cupo y bloqueo, CxC con aging, listas de precio por perfil (mayorista/contratista) aplicadas de forma autoritativa en el backend.
- **Facturación electrónica DIAN**: patrón puerto/adaptador, integración con **Alegra** como Proveedor Tecnológico; representación gráfica imprimible (tirilla 80mm y carta) con QR de verificación; envío por WhatsApp y correo.
- **Reportes**: ventas, margen real (costo snapshot por línea), top productos, cartera.
- **Seguridad y cumplimiento**: RBAC con permisos finos, RBAC de costos, 2FA TOTP, auditoría encadenada por hash con verificación de integridad, backups automáticos con round-trip verificado, secretos rotados, refresh token con rotación.

**Esto es un diferenciador real frente a Siigo/World Office/Alegra POS**: ninguno de ellos maneja bien el kardex por bodega con costo promedio + báscula + apartados + promociones + arqueo ciego en un solo flujo pensado para ferretería. La venta no es "otro contable", es **"el operativo de la ferretería, y lo fiscal lo despachamos a Alegra"**.

### 2.1 Lo que falta para poder vender el Modelo B a escala

Estas son **inversiones de producto obligatorias** antes del cliente 3–5, no opcionales:

| Faltante | Por qué bloquea el Modelo B | Esfuerzo estimado |
|---|---|---|
| **Medición de consumo por cliente** (llamadas IA, mensajes WhatsApp, almacenamiento) | Sin esto no puedes facturar excedentes ni detectar un cliente que te está quemando el margen | 2–3 semanas |
| **Despliegue automatizado de instancia** (Docker Compose / Ansible + seed de producción parametrizado) | Hoy levantar un cliente es manual; a 10 clientes es inviable | 2 semanas |
| **Panel de operación multi-instancia** (salud, versiones, backups, alertas) | Operar 10 instancias a ciegas garantiza una caída sin detectar | 3 semanas |
| **Adaptador Alegra real** (`FE_ADAPTER=alegra`) | Hoy DIAN está en `mock`; sin esto no hay producción | 1–2 semanas |
| **Dominio + HTTPS real** (hoy es TLS self-signed sobre IP) | Un cliente pagando no acepta la advertencia de certificado | 2 días + acción del cliente |
| Forzar cambio de clave en primer login | Higiene mínima de entrega | 1 día |

El Modelo A tolera parte de esto (no necesitas medición ni panel multi-instancia si el cliente administra su servidor), lo cual lo hace **el modelo correcto para los primeros 1–2 clientes** mientras se construye lo anterior.

---

## 3. Estructura de costos reales (por cliente, por mes)

Esta es la base de todo el pricing. Números verificados a julio 2026.

### 3.1 Infraestructura

| Ítem | Especificación | USD/mes | COP/mes |
|---|---|---|---|
| VPS aplicación + BD | 4 vCPU / 8 GB RAM / 200 GB NVMe | ~20 | 64.000 |
| Backup off-site cifrado | 20 GB objeto + egreso (B2/S3) | ~2 | 6.500 |
| Dominio + TLS | dominio anual amortizado; Let's Encrypt gratis | ~1,5 | 5.000 |
| Monitoreo / Sentry / uptime | prorrateado entre clientes | ~3 | 10.000 |
| **Subtotal infraestructura** | | **~27** | **~86.000** |

Ferretería grande (5+ sedes, >150 tx/día): 8 vCPU / 16 GB → **~$150.000 COP/mes**.

### 3.2 WhatsApp (Meta Cloud API, tarifas Colombia)

Meta cobra **por mensaje** desde julio 2025 (se retiró el modelo por conversación). Tarifas Colombia:

| Categoría | USD/mensaje | COP/mensaje |
|---|---|---|
| Utility (envío de factura, confirmaciones) | 0,0008 | ~2,6 |
| Authentication | 0,0008 | ~2,6 |
| Marketing (campañas CRM) | 0,014 | ~45 |

**Uso típico ferretería (transaccional):** ~1.000 facturas/mes enviadas → **~2.600 COP/mes**. Es prácticamente gratis.
**Uso con campañas CRM:** 2.000 mensajes de marketing → **~90.000 COP/mes**. Aquí sí hay costo.

> ⚠️ **Cambio conocido: desde el 1 de octubre de 2026 los mensajes de servicio y los mensajes utility dentro de la ventana de 24 h dejan de ser gratuitos.** Presupuestar **15.000 COP/mes** por cliente transaccional (colchón 5×) y dejar cláusula contractual de reajuste de *pass-through* con 30 días de aviso.

Nota: se usa **Kapso** como proxy sobre la Cloud API de Meta (misma API key reutilizable de otros proyectos). Verificar si Kapso cobra fee de plataforma propio y sumarlo.

### 3.3 IA (Claude API)

Precios por millón de tokens (jul-2026):

| Modelo | Entrada | Salida | Uso recomendado en el ERP |
|---|---|---|---|
| Claude Haiku 4.5 | $1 | $5 | Clasificación de catálogo, resúmenes de cierre, alertas |
| Claude Sonnet 5 | $3 ($2 intro hasta 31-ago-2026) | $15 ($10 intro) | Asistente de consultas, extracción de facturas de proveedor |
| Claude Opus 5 | $5 | $25 | Solo casos complejos; no necesario en operación diaria |

Con *prompt caching* (lecturas a ~0,1× del precio de entrada) el costo real cae fuerte, porque el prompt de sistema + esquema del ERP es idéntico en cada consulta.

**Estimación por perfil de uso:**

| Perfil | Qué incluye | USD/mes | COP/mes |
|---|---|---|---|
| Bajo | Resúmenes diarios, clasificación de catálogo (Haiku) | ~5 | ~16.000 |
| Medio | + asistente de consultas (300/mes) + extracción de 100 facturas de proveedor (Sonnet) | ~17 | ~55.000 |
| Alto | + agente de WhatsApp atendiendo clientes, asistente para todos los cajeros | ~60 | ~190.000 |

**Diseño obligatorio:** enrutar por costo (Haiku para lo rutinario, Sonnet para lo que lo amerita), aplicar *prompt caching*, y **cortar por tope de consumo por cliente**. Sin tope, un cliente curioso puede triplicarte el costo del mes.

### 3.4 DIAN / contable (Alegra Colombia)

Planes de solo facturación (mensual):

| Plan | Precio/mes | Tope de ingresos |
|---|---|---|
| Emprendedor | $17.900 | hasta $10M/mes |
| Pyme | $49.900 | hasta $40M/mes |
| Pro | $99.900 | hasta $180M/mes |
| Plus | $179.900 | hasta $500M/mes |

Una ferretería mediana factura $150–400M/mes → plan **Pro o Plus** ($99.900–$179.900).

**Decisión recomendada (ambos modelos): la cuenta de Alegra queda a nombre del cliente y la paga el cliente.** Razones: (1) es su obligación fiscal y sus datos contables; (2) evita que quedes de intermediario en un tema tributario; (3) si el cliente se va, se lleva su historial fiscal sin fricción. Tú cobras la **integración**, no la reventa.

### 3.5 Soporte y mantenimiento (tu costo real)

Es el costo dominante — más que la infra y la IA juntas.

| Concepto | Régimen estable |
|---|---|
| Horas de soporte L1/L2 por cliente | 3 h/mes |
| Costo interno cargado por hora | $90.000 |
| **Subtotal soporte** | **$270.000/mes** |

Los primeros 3 meses de cada cliente son 3–4× esto (10–12 h/mes). Por eso la **implementación se cobra aparte y nunca se regala**.

### 3.6 COGS consolidado por cliente

| Componente | Modelo A (lo paga el cliente) | Modelo B (lo pagas tú) |
|---|---|---|
| Infraestructura | ~86.000 | 86.000 |
| WhatsApp transaccional | ~15.000 | 15.000 |
| IA (perfil medio) | ~55.000 | 55.000 |
| Alegra (Pro) | ~99.900 | *cliente* |
| Soporte (3 h) | vía AMS | 270.000 |
| **Costo mensual que asume el proveedor** | **~270.000** (solo AMS) | **~426.000** |
| **Costo mensual que asume el cliente** | **~256.000** + cuota + AMS | mensualidad + Alegra |

---

## 4. MODELO A — Licencia perpetua financiada en cuotas

### 4.1 Estructura

```
  Implementación (contado o 2 cuotas)
+ Licencia perpetua  →  30% anticipo + saldo a 12/18/24/36 cuotas
+ AMS año 1 obligatorio (18% anual sobre licencia, pago mensual)
+ Infraestructura, WhatsApp, IA y Alegra a cargo del cliente
```

### 4.2 Precios de licencia

| Edición | Alcance | Precio licencia |
|---|---|---|
| **Básica** | 1 sede, 1 caja, 5 usuarios. POS + inventario + clientes/cartera + DIAN + reportes | **$16.900.000** |
| **Estándar** | Hasta 3 sedes, 3 cajas, 15 usuarios. + Compras/CxP, promociones, apartados, listas de precio, toma física, mermas | **$26.900.000** |
| **Corporativa** | Hasta 6 sedes, 8 cajas, 40 usuarios. + Resolución DIAN por punto de venta, integraciones adicionales, reportes por sede | **$38.900.000** |

Sede adicional sobre el tope: **$4.500.000** (una sola vez). Todos los precios **+ IVA 19%**.

### 4.3 Implementación (obligatoria, se cobra aparte)

| Nivel | Incluye | Precio |
|---|---|---|
| Básica | Parametrización, seed de producción, carga de catálogo (hasta 500 SKU), capacitación 8 h, salida a producción | **$3.900.000** |
| Estándar | + migración de terceros, saldos de inventario y cartera; 3 sedes; capacitación 16 h; acompañamiento 2 semanas | **$6.900.000** |
| Corporativa | + migración desde sistema anterior, 6 sedes, capacitación 32 h, acompañamiento 1 mes | **$12.900.000** |

### 4.4 Tabla de financiación

Edición **Estándar** ($26.900.000). Anticipo 30% = **$8.070.000**. Saldo a financiar = **$18.830.000** a **1,8% mensual vencido** (≈ 23,9% E.A., por debajo del techo de usura).

| Plazo | Cuota mensual | Total pagado (anticipo + cuotas) | Sobrecosto financiero |
|---|---|---|---|
| 12 meses | **$1.758.600** | $29.173.200 | $2.273.200 |
| 18 meses | **$1.234.000** | $30.282.000 | $3.382.000 |
| 24 meses | **$973.100** | $31.424.400 | $4.524.400 |
| 36 meses | **$715.200** | $33.817.200 | $6.917.200 |

> El sobrecosto financiero es **ingreso tuyo**, no un costo. A 24 meses estás financiando $18,8M y recibiendo $4,5M adicionales por hacerlo. Si prefieres no cargar ese riesgo de cartera, la alternativa es remitir al cliente a un crédito bancario o de leasing tecnológico y cobrar de contado — pierdes los $4,5M pero eliminas el riesgo de mora.

Opción **sin intereses a 6 cuotas** como cierre comercial (equivale a un descuento de ~5%, úsalo para cerrar en lugar de bajar el precio de lista).

### 4.5 AMS — Soporte y mantenimiento anual

**Obligatorio el primer año, renovable.** Tarifa: **18% anual del valor de licencia**, facturado mensualmente.

| Edición | AMS anual | AMS mensual |
|---|---|---|
| Básica | $3.042.000 | $253.500 |
| Estándar | $4.842.000 | $403.500 |
| Corporativa | $7.002.000 | $583.500 |

**Incluye:** soporte 8×5, correctivos, **actualizaciones normativas DIAN**, actualizaciones menores de versión, hasta 4 h/mes de ajustes menores, monitoreo de la instancia.
**No incluye:** módulos nuevos, integraciones nuevas, migraciones, capacitación adicional, soporte a infraestructura del cliente más allá de la aplicación.

Si el cliente **no renueva el AMS**: conserva la licencia y el software funcionando, pero pierde actualizaciones y soporte. Reingreso al AMS después de un lapso: **recargo del 30%** sobre la anualidad (evita que entren solo cuando la DIAN cambia algo).

### 4.6 Requisitos de infraestructura del cliente (condición del SLA)

Como la infra es del cliente, los SLA **solo aplican** si el servidor cumple:

- Linux (Ubuntu 22.04+ o Debian 12+), 4 vCPU / 8 GB RAM / 200 GB SSD mínimo
- Acceso SSH permanente para el proveedor, con sudo
- PostgreSQL 15+, Redis, Node 20+ (o Docker) — se entrega instalado
- Dominio propio con certificado TLS válido
- Backups: el script se entrega configurado; **el cliente es responsable de custodiar copias fuera del servidor**
- UPS y conexión a internet con respaldo en cada sede que factura

**Add-on recomendado: "Servidor gestionado" $390.000/mes** — tú provisionas y administras el VPS, backups y monitoreo, aunque la licencia sea perpetua. Esto te recupera el control operativo (y es el ingreso recurrente que salva el Modelo A). Ofrécelo siempre.

---

## 5. MODELO B — Suscripción mensual todo incluido

### 5.1 Estructura

```
  Puesta en marcha (una vez)
+ Mensualidad todo incluido: software + servidor + WhatsApp + IA + soporte + mantenimiento
+ Alegra a nombre y cargo del cliente
+ Permanencia mínima 12 meses
```

### 5.2 Planes

| | **Esencial** | **Profesional** | **Multisede** |
|---|---|---|---|
| **Mensualidad** | **$890.000** | **$1.490.000** | **$2.290.000** |
| Sedes / bodegas | 1 | 3 | 6 |
| Cajas (POS) | 1 | 3 | 8 |
| Usuarios | 5 | 15 | 40 |
| Facturas DIAN/mes | 1.500 | 5.000 | 15.000 |
| Consultas IA/mes | 500 | 2.000 | 6.000 |
| Mensajes WhatsApp/mes | 1.500 transaccionales | 4.000 (incl. 500 marketing) | 12.000 (incl. 2.000 marketing) |
| Módulos | POS, inventario, clientes/cartera, DIAN, reportes | + compras/CxP, promociones, apartados, listas de precio, toma física, mermas | + reportes por sede, resolución DIAN por punto de venta, integraciones |
| Soporte | 8×5, respuesta 4 h | 8×5, respuesta 2 h | 8×5 + guardia sábados, respuesta 1 h |
| Backups | Diario, retención 14 días | Diario, retención 30 días + off-site cifrado | Diario, retención 90 días + off-site cifrado |

Precios **+ IVA 19%**. Descuento **12% por pago anual anticipado**.

### 5.3 Puesta en marcha (una vez, no negociable)

| Plan | Precio |
|---|---|
| Esencial | **$3.900.000** |
| Profesional | **$6.900.000** |
| Multisede | **$12.900.000** |

### 5.4 Excedentes y adicionales

| Concepto | Precio |
|---|---|
| Sede/bodega adicional | $290.000/mes |
| Caja adicional | $120.000/mes |
| Usuario adicional | $45.000/mes |
| Consulta IA adicional | $180 c/u (bloques de 500 = $80.000) |
| WhatsApp transaccional adicional | costo Meta + 30% |
| WhatsApp marketing | $75 por mensaje |
| Hora de desarrollo a medida | $180.000/h |
| Capacitación adicional | $450.000 por jornada de 4 h |

### 5.5 Margen del Modelo B

Plan **Profesional** ($1.490.000):

| | COP/mes |
|---|---|
| Ingreso | 1.490.000 |
| (−) Infraestructura | (86.000) |
| (−) WhatsApp | (15.000) |
| (−) IA (perfil medio) | (55.000) |
| (−) Soporte 3 h | (270.000) |
| **Margen bruto** | **1.064.000 (71%)** |

**Punto de equilibrio del negocio:** con costos fijos de ~$6.000.000/mes (tu dedicación, herramientas, contador, comercial), el equilibrio se alcanza en **6 clientes Profesional**. Con 12 clientes, la utilidad operativa ronda **$6,8M/mes**.

---

## 6. Comparación para el cliente: ¿cuál le conviene?

Escenario: ferretería de 3 sedes. Modelo A Estándar a 18 cuotas vs Modelo B Profesional.

| Año | **Modelo A** acumulado | **Modelo B** acumulado |
|---|---|---|
| Año 1 | **$37,7M** *(impl. 6,9 + anticipo 8,07 + 12 cuotas 14,81 + AMS 4,84 + opex propio 3,07)* | **$26,0M** *(impl. 6,9 + 12 mens. 17,88 + Alegra 1,20)* |
| Año 2 | $53,0M *(6 cuotas restantes + AMS + opex)* | $45,1M |
| Año 3 | $60,9M | $64,1M |
| Año 4 | $68,8M | $83,2M |
| Año 5 | $76,8M | $102,3M |

> Nota Modelo A: opex propio = infra $86k + WhatsApp $15k + IA $55k + Alegra $100k ≈ **$256.000/mes**. A partir del mes 19 desaparece la cuota y el desembolso mensual cae a $659.500 (AMS + opex).

**Punto de cruce: mes ~34** (a mitad del tercer año). Lectura comercial honesta:

- **"Si su horizonte es de 3 años o más y tiene la caja disponible hoy, el Modelo A le sale mejor."** Es cierto — dilo tú antes de que lo calcule él; genera confianza y te da el argumento para exigir el AMS.
- El Modelo A **cuesta 45% más que el B durante el primer año** ($37,7M vs $26,0M). Ese es el argumento decisivo con una ferretería que cuida el flujo de caja, y es la razón por la que el Modelo B cierra más rápido pese a "no quedarse con nada".
- **"Si quiere cero capex, cero administración, salida flexible y que yo asuma el riesgo del servidor, es el Modelo B."**
- Lo que el Modelo B compra y el A no: que la caída del servidor un sábado a mediodía sea **tu** problema, no el suyo.

### 6.1 Modelo C (híbrido) — el que probablemente cierre más ventas

Para el cliente que quiere "quedarse con el sistema" pero no quiere administrar nada:

```
Licencia perpetua con descuento del 35%  →  Estándar a $17.500.000 (30% anticipo + 18 cuotas)
+ Suscripción de plataforma $690.000/mes  (servidor gestionado + WhatsApp + IA + soporte + actualizaciones)
```

Le das la sensación de propiedad, tú conservas el ingreso recurrente y el control operativo. **Este debería ser tu oferta de cierre cuando el cliente resiste el SaaS puro.**

---

## 7. SLA y niveles de servicio

| Severidad | Definición | Respuesta | Solución o *workaround* |
|---|---|---|---|
| **Crítica** | No se puede facturar ni vender en ninguna sede | 1 h hábil | 4 h hábiles |
| **Alta** | Un módulo clave caído o una sede sin operar | 4 h hábiles | 1 día hábil |
| **Media** | Función secundaria con falla; hay alternativa | 1 día hábil | 3 días hábiles |
| **Baja** | Cosmético, consulta, mejora | 2 días hábiles | Siguiente versión |

- Horario base: lunes a viernes 8:00–18:00. **Extensión 7×12: +35%** sobre la mensualidad/AMS.
- Disponibilidad comprometida: **99,5% mensual** (excluye ventanas de mantenimiento avisadas con 48 h y fallas de conectividad del cliente).
- Compensación por incumplimiento: 5% de la mensualidad por cada 0,5% bajo el compromiso, tope 25%. En el Modelo A, sobre el AMS mensual.
- **Modo contingencia DIAN** ya implementado: si el PT falla, la venta no se cae. Documéntalo como característica de venta, no como detalle técnico.

---

## 8. Puntos contractuales críticos

1. **Licencia, no venta de código.** En el Modelo A se otorga licencia de uso **perpetua, no exclusiva, intransferible**, para una razón social y las sedes pactadas. El código fuente, la arquitectura y la propiedad intelectual **no se transfieren**. Prohibida la reventa, sublicencia o ingeniería inversa.
2. **Escrow de código** (solo si el cliente lo exige y paga): depósito ante tercero, liberable únicamente por cese de operaciones o incumplimiento grave sostenido del proveedor. Cobra el costo del escrow al cliente.
3. **Suspensión por mora.** Pactar expresamente: mora >30 días → suspensión del servicio y del soporte, previo aviso escrito de 5 días. Mora >60 días → terminación y aceleración del saldo. Interés moratorio a la tasa máxima legal. *(Esta cláusula debe quedar por escrito y firmada; sin pacto expreso, suspender puede constituir incumplimiento tuyo.)*
4. **Reserva de dominio sobre la licencia:** la licencia perpetua se perfecciona con el pago **total**; hasta entonces es una licencia temporal revocable.
5. **Propiedad de los datos: del cliente, siempre.** Compromiso de entrega de dump completo de PostgreSQL en formato estándar dentro de los 10 días hábiles siguientes a cualquier terminación. Esto elimina la objeción "quedo secuestrado" y **casi no te cuesta nada**.
6. **Pass-through de terceros:** los precios de Meta, Anthropic, el proveedor de VPS y Alegra son de terceros. Cláusula de reajuste con 30 días de aviso si suben más del 10%. *(Relevante ya: octubre 2026, cambio de tarifas de Meta.)*
7. **Actualizaciones normativas DIAN incluidas** en AMS y suscripción — dilo explícitamente. Es la principal fuente de trabajo no facturable y el cliente lo valora mucho.
8. **Límite de responsabilidad:** tope igual a lo pagado en los últimos 12 meses. Exclusión de lucro cesante. Innegociable.
9. **Datos personales (Ley 1581 de 2012):** el cliente es Responsable, tú eres Encargado del tratamiento. Anexo de tratamiento de datos obligatorio, sobre todo porque se manejan datos de clientes finales por WhatsApp.
10. **Indexación anual:** las mensualidades y el AMS se ajustan cada 1 de enero por **IPC + 2 puntos**. Déjalo en el contrato desde el día uno; renegociarlo después es mucho más difícil.
11. **Impuestos:** licencia y suscripción de software están gravadas con **IVA 19%**. Aplican retención en la fuente y ReteICA municipal según el municipio y la calidad tributaria de las partes. **Confirmar tarifas exactas con el contador antes de emitir la primera factura** — no las asumas.

---

## 9. Riesgos y mitigación

| # | Riesgo | Impacto | Mitigación |
|---|---|---|---|
| 1 | **Cliente en Modelo A con servidor mal administrado.** Se cae, no hay backup, te llaman a ti. | Alto | Requisitos mínimos certificados como condición del SLA + empujar el add-on "servidor gestionado" ($390k/mes) en toda venta A |
| 2 | **Costo de soporte descontrolado.** Cliente que llama por todo. | Alto | Tope de 4 h/mes de ajustes en AMS/suscripción; excedente a $180.000/h. Medirlo desde el primer día |
| 3 | **Alza de precios de Meta (oct-2026)** | Medio | Cláusula de reajuste; topes de mensajes por plan; márgenes ya con colchón 5× |
| 4 | **Consumo de IA desbordado** por un cliente | Medio | Topes duros por cliente con corte automático + medición por instancia (ver §2.1) + enrutamiento a Haiku |
| 5 | **Concentración de clientes** (1 cliente = 60% del ingreso) | Alto | No aceptar >40% del ingreso de un solo cliente después del año 1; meta de 6 clientes en 18 meses |
| 6 | **Bus factor = 1.** Todo el conocimiento en una persona. | Muy alto | Documentar despliegue y *runbooks*; escrow; contratar apoyo al llegar a 5 clientes |
| 7 | **Cambio normativo DIAN mayor** | Medio | Está absorbido por la integración con Alegra — es justamente el motivo de esa decisión de arquitectura. Argumento de venta |
| 8 | **Costo marginal de operar N instancias single-tenant** | Medio | Automatizar despliegue antes del cliente 5 (§2.1). El single-tenant es correcto comercialmente pero exige automatización |
| 9 | **Competencia de precio de Alegra POS / Siigo** ($100–300k/mes) | Medio | No competir por precio. El posicionamiento es "el operativo de la ferretería", no "el software contable". Ellos son complementarios, no sustitutos — de hecho tú **usas** Alegra |

---

## 10. Plan comercial a 12 meses

### Fase 0 — Preparación (mes 1–2)
- Construir el adaptador Alegra real y salir de `FE_ADAPTER=mock`.
- Dominio + HTTPS real (reemplazar el TLS self-signed sobre IP).
- Forzar cambio de clave en primer login; limpiar datos demo.
- Armar carpeta comercial: propuesta, contrato, anexo de datos personales, tabla de amortización.

### Fase 1 — Cliente ancla (mes 2–4)
- **1 cliente piloto en Modelo A** (o Modelo C) con descuento de referencia del 25% a cambio de: caso de éxito documentado, referencias verificables y derecho a mostrar la implementación.
- Zona natural: Casanare (Yopal, Villanueva, Monterrey, Aguazul) — donde ya está el modelo de sedes del sistema.
- Meta: producción real facturando a DIAN antes del mes 4.

### Fase 2 — Industrialización (mes 4–7)
- Construir medición de consumo, despliegue automatizado y panel multi-instancia (§2.1).
- A partir de aquí ya se puede vender Modelo B con confianza.
- Meta: 3 clientes activos.

### Fase 3 — Escala (mes 7–12)
- Vender Modelo B / C por defecto; Modelo A solo bajo pedido.
- Programa de referidos: **10% de la primera anualidad** o 1 mes gratis por cliente referido.
- Alianza con contadores y con distribuidores de POS/hardware de la zona (comisión 12%).
- Meta: **6 clientes activos** (punto de equilibrio) al mes 12.

### Proyección de ingresos (escenario base)

| Mes | Clientes | Ingreso recurrente/mes | Ingreso único (impl. + anticipos) |
|---|---|---|---|
| 4 | 1 | $0,7M | $15,0M |
| 7 | 3 | $3,3M | $13,8M |
| 12 | 6 | $7,4M | $20,7M |
| 18 | 10 | $12,9M | $27,6M |
| 24 | 14 | $18,4M | $27,6M |

Ingreso recurrente anualizado al mes 24: **~$220M COP**. Valor de empresa a un múltiplo conservador de 2,5× ARR: **~$550M COP**. *Esa es la razón real para preferir el Modelo B.*

---

## 11. Anexo — Guion de cotización (Modelo B, Profesional)

```
ERP FERRETERÍA — Plan Profesional
────────────────────────────────────────────────────────────
Puesta en marcha (pago único)                    $ 6.900.000
  · Parametrización y seed de producción
  · Migración de catálogo, terceros, saldos de inventario y cartera
  · Configuración de 3 sedes y 3 cajas
  · Integración DIAN vía Alegra + resolución de numeración
  · Capacitación 16 horas + acompañamiento 2 semanas

Suscripción mensual                              $ 1.490.000/mes
  · Software completo, actualizaciones incluidas
  · Servidor dedicado, backups diarios off-site cifrados
  · 5.000 facturas electrónicas DIAN/mes
  · 4.000 mensajes WhatsApp/mes
  · 2.000 consultas de IA/mes
  · Soporte 8×5, respuesta 2 horas, SLA 99,5%
  · Actualizaciones normativas DIAN incluidas

No incluido: plan Alegra (a nombre del cliente, desde $99.900/mes)
Permanencia: 12 meses · Pago anual anticipado: −12%
Precios sin IVA (19%) · Ajuste anual: IPC + 2 puntos
────────────────────────────────────────────────────────────
Año 1: $ 24.780.000 + IVA
```

---

## Fuentes

- [WhatsApp Business API — tarifas por país 2026](https://whautomate.com/whatsapp-business-api-pricing)
- [WhatsApp Business API pricing 2026 — costos y facturación](https://www.uptail.ai/blog/whatsapp-business-api-pricing-2026-what-it-costs-and-how-billing-works)
- [Alegra Colombia — precios de facturación electrónica](https://www.alegra.com/colombia/facturacion-electronica/precios/)
- [Alegra — planes de solo facturación](https://ayuda.alegra.com/colombia/planes-de-solo-facturacion)
- [TRM Colombia — 28 de julio de 2026](https://www.dolarhoy.co/trm-hoy/)
- Precios de la API de Claude: tabla vigente a junio 2026 (Opus 5 $5/$25, Sonnet 5 $3/$15, Haiku 4.5 $1/$5 por millón de tokens).
