-- CreateEnum
CREATE TYPE "TipoMovimiento" AS ENUM ('ENTRADA', 'SALIDA', 'AJUSTE_POSITIVO', 'AJUSTE_NEGATIVO', 'TRASLADO_SALIDA', 'TRASLADO_ENTRADA', 'DEVOLUCION_CLIENTE', 'DEVOLUCION_PROVEEDOR');

-- CreateEnum
CREATE TYPE "EstadoTraslado" AS ENUM ('BORRADOR', 'EN_TRANSITO', 'RECIBIDO', 'RECIBIDO_CON_DISCREPANCIA', 'ANULADO');

-- CreateEnum
CREATE TYPE "EstadoSerie" AS ENUM ('DISPONIBLE', 'VENDIDA', 'EN_GARANTIA', 'EN_RMA', 'DADA_DE_BAJA');

-- CreateEnum
CREATE TYPE "TipoDocumentoFiscal" AS ENUM ('FACTURA_VENTA', 'NOTA_CREDITO', 'NOTA_DEBITO', 'DOCUMENTO_SOPORTE');

-- CreateEnum
CREATE TYPE "EstadoDocumentoFiscal" AS ENUM ('BORRADOR', 'PENDIENTE_TRANSMISION', 'CONTINGENCIA', 'TRANSMITIDO', 'ACEPTADO', 'RECHAZADO', 'ANULADO');

-- CreateEnum
CREATE TYPE "EstadoFactura" AS ENUM ('PAGADA', 'CREDITO', 'PARCIAL', 'ANULADA');

-- CreateEnum
CREATE TYPE "MetodoPago" AS ENUM ('EFECTIVO', 'TRANSFERENCIA', 'DATAFONO', 'CREDITO', 'CHEQUE', 'OTRO');

-- CreateEnum
CREATE TYPE "EstadoCotizacion" AS ENUM ('VIGENTE', 'VENCIDA', 'CONVERTIDA', 'ANULADA');

-- CreateEnum
CREATE TYPE "EstadoPedido" AS ENUM ('ABIERTO', 'PARCIAL', 'COMPLETADO', 'ANULADO');

-- CreateEnum
CREATE TYPE "EstadoOrdenCompra" AS ENUM ('BORRADOR', 'EMITIDA', 'PARCIAL', 'RECIBIDA', 'ANULADA');

-- CreateEnum
CREATE TYPE "EstadoCxC" AS ENUM ('PENDIENTE', 'PARCIAL', 'PAGADA', 'VENCIDA', 'ANULADA');

-- CreateEnum
CREATE TYPE "EstadoCxP" AS ENUM ('PENDIENTE', 'PARCIAL', 'PAGADA', 'VENCIDA', 'ANULADA');

-- CreateEnum
CREATE TYPE "TipoImpuesto" AS ENUM ('IVA', 'INC', 'RETEFUENTE', 'RETEIVA', 'RETEICA');

-- CreateEnum
CREATE TYPE "EstadoTurnoCaja" AS ENUM ('ABIERTO', 'CERRADO');

-- CreateEnum
CREATE TYPE "EstadoRuta" AS ENUM ('PLANIFICADA', 'EN_RUTA', 'COMPLETADA', 'CANCELADA');

-- CreateEnum
CREATE TYPE "EstadoParada" AS ENUM ('PENDIENTE', 'ENTREGADO', 'FALLIDO');

-- CreateEnum
CREATE TYPE "EstadoOrdenServicio" AS ENUM ('RECIBIDA', 'EN_DIAGNOSTICO', 'EN_REPARACION', 'ESPERA_REPUESTO', 'TERMINADA', 'ENTREGADA', 'CERRADA', 'ANULADA');

-- CreateEnum
CREATE TYPE "EstadoGarantia" AS ENUM ('ABIERTA', 'EN_PROCESO', 'RESUELTA', 'RECHAZADA');

-- CreateTable
CREATE TABLE "configuracion_empresa" (
    "id" TEXT NOT NULL,
    "razon_social" TEXT NOT NULL,
    "nit" TEXT NOT NULL,
    "dv" TEXT,
    "direccion" TEXT,
    "telefono" TEXT,
    "email" TEXT,
    "logo_url" TEXT,
    "redondeo_cop" INTEGER NOT NULL DEFAULT 50,
    "fe_adapter" TEXT NOT NULL DEFAULT 'mock',
    "fe_ambiente" TEXT NOT NULL DEFAULT 'habilitacion',
    "fe_pt_base_url" TEXT,
    "fe_pt_api_key_enc" TEXT,
    "certificado_url" TEXT,
    "fletes_al_costo" BOOLEAN NOT NULL DEFAULT true,
    "descuentos_al_costo" BOOLEAN NOT NULL DEFAULT true,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "configuracion_empresa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usuario" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "two_factor_secret" TEXT,
    "two_factor_activo" BOOLEAN NOT NULL DEFAULT false,
    "intentos_fallidos" INTEGER NOT NULL DEFAULT 0,
    "bloqueado_hasta" TIMESTAMP(3),
    "ultimo_login" TIMESTAMP(3),
    "empleado_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "usuario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_token" (
    "id" TEXT NOT NULL,
    "usuario_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expira_en" TIMESTAMP(3) NOT NULL,
    "revocado_en" TIMESTAMP(3),
    "reemplazado_por" TEXT,
    "ip" TEXT,
    "user_agent" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rol" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "descripcion" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rol_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permiso" (
    "id" TEXT NOT NULL,
    "clave" TEXT NOT NULL,
    "descripcion" TEXT,

    CONSTRAINT "permiso_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rol_permiso" (
    "rol_id" TEXT NOT NULL,
    "permiso_id" TEXT NOT NULL,

    CONSTRAINT "rol_permiso_pkey" PRIMARY KEY ("rol_id","permiso_id")
);

-- CreateTable
CREATE TABLE "usuario_rol" (
    "usuario_id" TEXT NOT NULL,
    "rol_id" TEXT NOT NULL,

    CONSTRAINT "usuario_rol_pkey" PRIMARY KEY ("usuario_id","rol_id")
);

-- CreateTable
CREATE TABLE "empleado" (
    "id" TEXT NOT NULL,
    "documento" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "cargo" TEXT,
    "telefono" TEXT,
    "email" TEXT,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "fecha_ingreso" TIMESTAMP(3),
    "fecha_retiro" TIMESTAMP(3),
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "empleado_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asistencia" (
    "id" TEXT NOT NULL,
    "empleado_id" TEXT NOT NULL,
    "entrada" TIMESTAMP(3) NOT NULL,
    "salida" TIMESTAMP(3),
    "nota" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asistencia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tercero" (
    "id" TEXT NOT NULL,
    "tipo_documento" TEXT NOT NULL,
    "documento" TEXT NOT NULL,
    "dv" TEXT,
    "nombre" TEXT NOT NULL,
    "es_cliente" BOOLEAN NOT NULL DEFAULT false,
    "es_proveedor" BOOLEAN NOT NULL DEFAULT false,
    "email" TEXT,
    "telefono" TEXT,
    "direccion" TEXT,
    "ciudad" TEXT,
    "responsable_iva" BOOLEAN NOT NULL DEFAULT false,
    "lista_precio_id" TEXT,
    "limite_credito" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "saldo_cartera" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "dias_mora" INTEGER NOT NULL DEFAULT 0,
    "bloqueado" BOOLEAN NOT NULL DEFAULT false,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tercero_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categoria" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "padre_id" TEXT,

    CONSTRAINT "categoria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unidad_medida" (
    "id" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,

    CONSTRAINT "unidad_medida_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "producto" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "codigo_barras" TEXT,
    "nombre" TEXT NOT NULL,
    "descripcion" TEXT,
    "categoria_id" TEXT,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "es_kit" BOOLEAN NOT NULL DEFAULT false,
    "maneja_lote" BOOLEAN NOT NULL DEFAULT false,
    "maneja_serie" BOOLEAN NOT NULL DEFAULT false,
    "costo_promedio" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "stock_minimo" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "producto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "producto_udm" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "factor" DECIMAL(18,6) NOT NULL,
    "es_base" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "producto_udm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kit_componente" (
    "id" TEXT NOT NULL,
    "producto_kit_id" TEXT NOT NULL,
    "producto_componente_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "kit_componente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bodega" (
    "id" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "direccion" TEXT,
    "ciudad" TEXT,
    "activa" BOOLEAN NOT NULL DEFAULT true,
    "es_principal" BOOLEAN NOT NULL DEFAULT false,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bodega_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lote" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "fecha_vencimiento" TIMESTAMP(3),
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "serie" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "numero_serie" TEXT NOT NULL,
    "estado" "EstadoSerie" NOT NULL DEFAULT 'DISPONIBLE',
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "serie_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "movimiento_inventario" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "lote_id" TEXT,
    "serie_id" TEXT,
    "tipo" "TipoMovimiento" NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "ref_tipo" TEXT,
    "ref_id" TEXT,
    "nota" TEXT,
    "usuario_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "movimiento_inventario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saldo_inventario" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "costo_promedio" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saldo_inventario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "traslado" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "bodega_origen_id" TEXT NOT NULL,
    "bodega_destino_id" TEXT NOT NULL,
    "estado" "EstadoTraslado" NOT NULL DEFAULT 'BORRADOR',
    "despachado_en" TIMESTAMP(3),
    "recibido_en" TIMESTAMP(3),
    "nota" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "traslado_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "traslado_linea" (
    "id" TEXT NOT NULL,
    "traslado_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "cantidad_enviada" DECIMAL(18,4) NOT NULL,
    "cantidad_recibida" DECIMAL(18,4),

    CONSTRAINT "traslado_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lista_precio" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "es_default" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "lista_precio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "precio_producto" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "lista_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "precio" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "precio_producto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "impuesto" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "tipo" "TipoImpuesto" NOT NULL,
    "tarifa" DECIMAL(7,4) NOT NULL,
    "es_retencion" BOOLEAN NOT NULL DEFAULT false,
    "activo" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "impuesto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "factura" (
    "id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "tercero_id" TEXT,
    "turno_caja_id" TEXT,
    "vendedor_id" TEXT,
    "estado" "EstadoFactura" NOT NULL DEFAULT 'PAGADA',
    "subtotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "descuento_total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "impuesto_total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "cotizacion_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "factura_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "factura_linea" (
    "id" TEXT NOT NULL,
    "factura_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "cantidad_base" DECIMAL(18,4) NOT NULL,
    "precio_unitario" DECIMAL(18,2) NOT NULL,
    "descuento" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "subtotal" DECIMAL(18,2) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL DEFAULT 0,

    CONSTRAINT "factura_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "factura_linea_impuesto" (
    "id" TEXT NOT NULL,
    "factura_linea_id" TEXT NOT NULL,
    "impuesto_id" TEXT NOT NULL,
    "base_gravable" DECIMAL(18,2) NOT NULL,
    "tarifa" DECIMAL(7,4) NOT NULL,
    "valor" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "factura_linea_impuesto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pago_linea" (
    "id" TEXT NOT NULL,
    "factura_id" TEXT NOT NULL,
    "metodo" "MetodoPago" NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "referencia" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pago_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cotizacion" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "tercero_id" TEXT,
    "estado" "EstadoCotizacion" NOT NULL DEFAULT 'VIGENTE',
    "valida_hasta" TIMESTAMP(3) NOT NULL,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cotizacion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cotizacion_linea" (
    "id" TEXT NOT NULL,
    "cotizacion_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "precio_unitario" DECIMAL(18,2) NOT NULL,
    "descuento" DECIMAL(18,2) NOT NULL DEFAULT 0,

    CONSTRAINT "cotizacion_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "venta_en_espera" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "vendedor_id" TEXT,
    "bodega_id" TEXT NOT NULL,
    "carrito" JSONB NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "venta_en_espera_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pedido" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "tercero_id" TEXT NOT NULL,
    "estado" "EstadoPedido" NOT NULL DEFAULT 'ABIERTO',
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pedido_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pedido_linea" (
    "id" TEXT NOT NULL,
    "pedido_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "cantidad_entregada" DECIMAL(18,4) NOT NULL DEFAULT 0,

    CONSTRAINT "pedido_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devolucion" (
    "id" TEXT NOT NULL,
    "factura_id" TEXT NOT NULL,
    "motivo" TEXT,
    "total" DECIMAL(18,2) NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devolucion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devolucion_linea" (
    "id" TEXT NOT NULL,
    "devolucion_id" TEXT NOT NULL,
    "factura_linea_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "valor" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "devolucion_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orden_compra" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "proveedor_id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "estado" "EstadoOrdenCompra" NOT NULL DEFAULT 'BORRADOR',
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orden_compra_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orden_compra_linea" (
    "id" TEXT NOT NULL,
    "orden_compra_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "cantidad_recibida" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "costo_unitario" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "orden_compra_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recepcion" (
    "id" TEXT NOT NULL,
    "orden_compra_id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "flete" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "descuento" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recepcion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recepcion_linea" (
    "id" TEXT NOT NULL,
    "recepcion_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "lote_id" TEXT,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "recepcion_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cuenta_por_cobrar" (
    "id" TEXT NOT NULL,
    "factura_id" TEXT NOT NULL,
    "tercero_id" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "saldo" DECIMAL(18,2) NOT NULL,
    "estado" "EstadoCxC" NOT NULL DEFAULT 'PENDIENTE',
    "fecha_vencimiento" TIMESTAMP(3) NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cuenta_por_cobrar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cuenta_por_pagar" (
    "id" TEXT NOT NULL,
    "orden_compra_id" TEXT,
    "tercero_id" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "saldo" DECIMAL(18,2) NOT NULL,
    "estado" "EstadoCxP" NOT NULL DEFAULT 'PENDIENTE',
    "fecha_vencimiento" TIMESTAMP(3) NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cuenta_por_pagar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recibo_caja" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "tercero_id" TEXT NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "metodo" "MetodoPago" NOT NULL,
    "referencia" TEXT,
    "turno_caja_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recibo_caja_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abono" (
    "id" TEXT NOT NULL,
    "recibo_caja_id" TEXT NOT NULL,
    "cxc_id" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "abono_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pago_proveedor" (
    "id" TEXT NOT NULL,
    "cxp_id" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "metodo" "MetodoPago" NOT NULL,
    "referencia" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pago_proveedor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "caja" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "activa" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "caja_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "turno_caja" (
    "id" TEXT NOT NULL,
    "caja_id" TEXT NOT NULL,
    "cajero_id" TEXT NOT NULL,
    "estado" "EstadoTurnoCaja" NOT NULL DEFAULT 'ABIERTO',
    "fondo_inicial" DECIMAL(18,2) NOT NULL,
    "total_contado" DECIMAL(18,2),
    "total_teorico" DECIMAL(18,2),
    "diferencia" DECIMAL(18,2),
    "abierto_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cerrado_en" TIMESTAMP(3),

    CONSTRAINT "turno_caja_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sangria" (
    "id" TEXT NOT NULL,
    "turno_caja_id" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "categoria" TEXT NOT NULL,
    "justificacion" TEXT NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sangria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "movimiento_bancario" (
    "id" TEXT NOT NULL,
    "fecha" TIMESTAMP(3) NOT NULL,
    "descripcion" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "referencia" TEXT,
    "conciliado" BOOLEAN NOT NULL DEFAULT false,
    "ref_tipo" TEXT,
    "ref_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "movimiento_bancario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehiculo" (
    "id" TEXT NOT NULL,
    "placa" TEXT NOT NULL,
    "descripcion" TEXT,
    "peso_maximo" DECIMAL(18,4) NOT NULL,
    "volumen_maximo" DECIMAL(18,4) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "vehiculo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ruta" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "vehiculo_id" TEXT NOT NULL,
    "conductor_id" TEXT,
    "estado" "EstadoRuta" NOT NULL DEFAULT 'PLANIFICADA',
    "fecha" TIMESTAMP(3) NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ruta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ruta_parada" (
    "id" TEXT NOT NULL,
    "ruta_id" TEXT NOT NULL,
    "orden" INTEGER NOT NULL,
    "direccion" TEXT NOT NULL,
    "factura_ref" TEXT,
    "estado" "EstadoParada" NOT NULL DEFAULT 'PENDIENTE',
    "entregado_en" TIMESTAMP(3),
    "evidencia_url" TEXT,

    CONSTRAINT "ruta_parada_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flete" (
    "id" TEXT NOT NULL,
    "ruta_id" TEXT NOT NULL,
    "concepto" TEXT NOT NULL,
    "valor" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "flete_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orden_servicio" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "tercero_id" TEXT NOT NULL,
    "tecnico_id" TEXT,
    "estado" "EstadoOrdenServicio" NOT NULL DEFAULT 'RECIBIDA',
    "diagnostico" TEXT,
    "factura_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orden_servicio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orden_servicio_material" (
    "id" TEXT NOT NULL,
    "orden_servicio_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "orden_servicio_material_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orden_servicio_mano_obra" (
    "id" TEXT NOT NULL,
    "orden_servicio_id" TEXT NOT NULL,
    "descripcion" TEXT NOT NULL,
    "horas" DECIMAL(18,2) NOT NULL,
    "valor_hora" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "orden_servicio_mano_obra_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "garantia_rma" (
    "id" TEXT NOT NULL,
    "orden_servicio_id" TEXT,
    "serie_id" TEXT,
    "estado" "EstadoGarantia" NOT NULL DEFAULT 'ABIERTA',
    "descripcion" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "garantia_rma_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resolucion_numeracion" (
    "id" TEXT NOT NULL,
    "prefijo" TEXT NOT NULL,
    "numero_inicial" INTEGER NOT NULL,
    "numero_final" INTEGER NOT NULL,
    "numero_actual" INTEGER NOT NULL,
    "vigente_desde" TIMESTAMP(3) NOT NULL,
    "vigente_hasta" TIMESTAMP(3) NOT NULL,
    "resolucion_dian" TEXT NOT NULL,
    "punto_venta" TEXT,
    "es_contingencia" BOOLEAN NOT NULL DEFAULT false,
    "activa" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "resolucion_numeracion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documento_fiscal" (
    "id" TEXT NOT NULL,
    "tipo" "TipoDocumentoFiscal" NOT NULL,
    "estado" "EstadoDocumentoFiscal" NOT NULL DEFAULT 'PENDIENTE_TRANSMISION',
    "resolucion_id" TEXT,
    "prefijo" TEXT,
    "numero" INTEGER,
    "cufe" TEXT,
    "xml_url" TEXT,
    "pdf_url" TEXT,
    "es_contingencia" BOOLEAN NOT NULL DEFAULT false,
    "factura_id" TEXT,
    "devolucion_id" TEXT,
    "proveedor_id" TEXT,
    "respuesta_dian" JSONB,
    "mensaje_error" TEXT,
    "transmitido_en" TIMESTAMP(3),
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "documento_fiscal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auditoria" (
    "id" TEXT NOT NULL,
    "usuario_id" TEXT,
    "accion" TEXT NOT NULL,
    "entidad" TEXT NOT NULL,
    "entidad_id" TEXT,
    "detalle" JSONB,
    "ip" TEXT,
    "hash_previo" TEXT,
    "hash" TEXT NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auditoria_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "usuario_email_key" ON "usuario"("email");

-- CreateIndex
CREATE UNIQUE INDEX "usuario_empleado_id_key" ON "usuario"("empleado_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_token_token_hash_key" ON "refresh_token"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_token_usuario_id_idx" ON "refresh_token"("usuario_id");

-- CreateIndex
CREATE UNIQUE INDEX "rol_nombre_key" ON "rol"("nombre");

-- CreateIndex
CREATE UNIQUE INDEX "permiso_clave_key" ON "permiso"("clave");

-- CreateIndex
CREATE UNIQUE INDEX "empleado_documento_key" ON "empleado"("documento");

-- CreateIndex
CREATE INDEX "asistencia_empleado_id_entrada_idx" ON "asistencia"("empleado_id", "entrada");

-- CreateIndex
CREATE INDEX "tercero_nombre_idx" ON "tercero"("nombre");

-- CreateIndex
CREATE UNIQUE INDEX "tercero_tipo_documento_documento_key" ON "tercero"("tipo_documento", "documento");

-- CreateIndex
CREATE UNIQUE INDEX "unidad_medida_codigo_key" ON "unidad_medida"("codigo");

-- CreateIndex
CREATE UNIQUE INDEX "producto_sku_key" ON "producto"("sku");

-- CreateIndex
CREATE INDEX "producto_nombre_idx" ON "producto"("nombre");

-- CreateIndex
CREATE INDEX "producto_codigo_barras_idx" ON "producto"("codigo_barras");

-- CreateIndex
CREATE UNIQUE INDEX "producto_udm_producto_id_udm_id_key" ON "producto_udm"("producto_id", "udm_id");

-- CreateIndex
CREATE UNIQUE INDEX "kit_componente_producto_kit_id_producto_componente_id_key" ON "kit_componente"("producto_kit_id", "producto_componente_id");

-- CreateIndex
CREATE UNIQUE INDEX "bodega_codigo_key" ON "bodega"("codigo");

-- CreateIndex
CREATE INDEX "lote_fecha_vencimiento_idx" ON "lote"("fecha_vencimiento");

-- CreateIndex
CREATE UNIQUE INDEX "lote_producto_id_codigo_key" ON "lote"("producto_id", "codigo");

-- CreateIndex
CREATE UNIQUE INDEX "serie_producto_id_numero_serie_key" ON "serie"("producto_id", "numero_serie");

-- CreateIndex
CREATE INDEX "movimiento_inventario_producto_id_bodega_id_idx" ON "movimiento_inventario"("producto_id", "bodega_id");

-- CreateIndex
CREATE INDEX "movimiento_inventario_ref_tipo_ref_id_idx" ON "movimiento_inventario"("ref_tipo", "ref_id");

-- CreateIndex
CREATE INDEX "movimiento_inventario_creado_en_idx" ON "movimiento_inventario"("creado_en");

-- CreateIndex
CREATE UNIQUE INDEX "saldo_inventario_producto_id_bodega_id_key" ON "saldo_inventario"("producto_id", "bodega_id");

-- CreateIndex
CREATE UNIQUE INDEX "traslado_numero_key" ON "traslado"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "lista_precio_nombre_key" ON "lista_precio"("nombre");

-- CreateIndex
CREATE UNIQUE INDEX "precio_producto_producto_id_lista_id_udm_id_key" ON "precio_producto"("producto_id", "lista_id", "udm_id");

-- CreateIndex
CREATE UNIQUE INDEX "factura_cotizacion_id_key" ON "factura"("cotizacion_id");

-- CreateIndex
CREATE INDEX "factura_creado_en_idx" ON "factura"("creado_en");

-- CreateIndex
CREATE UNIQUE INDEX "cotizacion_numero_key" ON "cotizacion"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "pedido_numero_key" ON "pedido"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "orden_compra_numero_key" ON "orden_compra"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "cuenta_por_cobrar_factura_id_key" ON "cuenta_por_cobrar"("factura_id");

-- CreateIndex
CREATE INDEX "cuenta_por_cobrar_tercero_id_estado_idx" ON "cuenta_por_cobrar"("tercero_id", "estado");

-- CreateIndex
CREATE INDEX "cuenta_por_pagar_tercero_id_estado_idx" ON "cuenta_por_pagar"("tercero_id", "estado");

-- CreateIndex
CREATE UNIQUE INDEX "recibo_caja_numero_key" ON "recibo_caja"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "vehiculo_placa_key" ON "vehiculo"("placa");

-- CreateIndex
CREATE UNIQUE INDEX "ruta_numero_key" ON "ruta"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "orden_servicio_numero_key" ON "orden_servicio"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "garantia_rma_orden_servicio_id_key" ON "garantia_rma"("orden_servicio_id");

-- CreateIndex
CREATE UNIQUE INDEX "documento_fiscal_cufe_key" ON "documento_fiscal"("cufe");

-- CreateIndex
CREATE UNIQUE INDEX "documento_fiscal_factura_id_key" ON "documento_fiscal"("factura_id");

-- CreateIndex
CREATE UNIQUE INDEX "documento_fiscal_devolucion_id_key" ON "documento_fiscal"("devolucion_id");

-- CreateIndex
CREATE INDEX "documento_fiscal_estado_idx" ON "documento_fiscal"("estado");

-- CreateIndex
CREATE INDEX "auditoria_entidad_entidad_id_idx" ON "auditoria"("entidad", "entidad_id");

-- CreateIndex
CREATE INDEX "auditoria_creado_en_idx" ON "auditoria"("creado_en");

-- AddForeignKey
ALTER TABLE "usuario" ADD CONSTRAINT "usuario_empleado_id_fkey" FOREIGN KEY ("empleado_id") REFERENCES "empleado"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_token" ADD CONSTRAINT "refresh_token_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rol_permiso" ADD CONSTRAINT "rol_permiso_rol_id_fkey" FOREIGN KEY ("rol_id") REFERENCES "rol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rol_permiso" ADD CONSTRAINT "rol_permiso_permiso_id_fkey" FOREIGN KEY ("permiso_id") REFERENCES "permiso"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usuario_rol" ADD CONSTRAINT "usuario_rol_usuario_id_fkey" FOREIGN KEY ("usuario_id") REFERENCES "usuario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usuario_rol" ADD CONSTRAINT "usuario_rol_rol_id_fkey" FOREIGN KEY ("rol_id") REFERENCES "rol"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asistencia" ADD CONSTRAINT "asistencia_empleado_id_fkey" FOREIGN KEY ("empleado_id") REFERENCES "empleado"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tercero" ADD CONSTRAINT "tercero_lista_precio_id_fkey" FOREIGN KEY ("lista_precio_id") REFERENCES "lista_precio"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categoria" ADD CONSTRAINT "categoria_padre_id_fkey" FOREIGN KEY ("padre_id") REFERENCES "categoria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "producto" ADD CONSTRAINT "producto_categoria_id_fkey" FOREIGN KEY ("categoria_id") REFERENCES "categoria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "producto_udm" ADD CONSTRAINT "producto_udm_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "producto_udm" ADD CONSTRAINT "producto_udm_udm_id_fkey" FOREIGN KEY ("udm_id") REFERENCES "unidad_medida"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_componente" ADD CONSTRAINT "kit_componente_producto_kit_id_fkey" FOREIGN KEY ("producto_kit_id") REFERENCES "producto"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_componente" ADD CONSTRAINT "kit_componente_producto_componente_id_fkey" FOREIGN KEY ("producto_componente_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lote" ADD CONSTRAINT "lote_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serie" ADD CONSTRAINT "serie_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "movimiento_inventario" ADD CONSTRAINT "movimiento_inventario_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "movimiento_inventario" ADD CONSTRAINT "movimiento_inventario_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "movimiento_inventario" ADD CONSTRAINT "movimiento_inventario_lote_id_fkey" FOREIGN KEY ("lote_id") REFERENCES "lote"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "movimiento_inventario" ADD CONSTRAINT "movimiento_inventario_serie_id_fkey" FOREIGN KEY ("serie_id") REFERENCES "serie"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saldo_inventario" ADD CONSTRAINT "saldo_inventario_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saldo_inventario" ADD CONSTRAINT "saldo_inventario_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traslado" ADD CONSTRAINT "traslado_bodega_origen_id_fkey" FOREIGN KEY ("bodega_origen_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traslado" ADD CONSTRAINT "traslado_bodega_destino_id_fkey" FOREIGN KEY ("bodega_destino_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traslado_linea" ADD CONSTRAINT "traslado_linea_traslado_id_fkey" FOREIGN KEY ("traslado_id") REFERENCES "traslado"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "traslado_linea" ADD CONSTRAINT "traslado_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "precio_producto" ADD CONSTRAINT "precio_producto_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "precio_producto" ADD CONSTRAINT "precio_producto_lista_id_fkey" FOREIGN KEY ("lista_id") REFERENCES "lista_precio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "precio_producto" ADD CONSTRAINT "precio_producto_udm_id_fkey" FOREIGN KEY ("udm_id") REFERENCES "unidad_medida"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura" ADD CONSTRAINT "factura_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura" ADD CONSTRAINT "factura_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura" ADD CONSTRAINT "factura_turno_caja_id_fkey" FOREIGN KEY ("turno_caja_id") REFERENCES "turno_caja"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura" ADD CONSTRAINT "factura_cotizacion_id_fkey" FOREIGN KEY ("cotizacion_id") REFERENCES "cotizacion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura_linea" ADD CONSTRAINT "factura_linea_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura_linea" ADD CONSTRAINT "factura_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura_linea_impuesto" ADD CONSTRAINT "factura_linea_impuesto_factura_linea_id_fkey" FOREIGN KEY ("factura_linea_id") REFERENCES "factura_linea"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura_linea_impuesto" ADD CONSTRAINT "factura_linea_impuesto_impuesto_id_fkey" FOREIGN KEY ("impuesto_id") REFERENCES "impuesto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pago_linea" ADD CONSTRAINT "pago_linea_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cotizacion" ADD CONSTRAINT "cotizacion_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cotizacion_linea" ADD CONSTRAINT "cotizacion_linea_cotizacion_id_fkey" FOREIGN KEY ("cotizacion_id") REFERENCES "cotizacion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cotizacion_linea" ADD CONSTRAINT "cotizacion_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pedido" ADD CONSTRAINT "pedido_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pedido_linea" ADD CONSTRAINT "pedido_linea_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedido"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pedido_linea" ADD CONSTRAINT "pedido_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion" ADD CONSTRAINT "devolucion_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion_linea" ADD CONSTRAINT "devolucion_linea_devolucion_id_fkey" FOREIGN KEY ("devolucion_id") REFERENCES "devolucion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_compra" ADD CONSTRAINT "orden_compra_proveedor_id_fkey" FOREIGN KEY ("proveedor_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_compra_linea" ADD CONSTRAINT "orden_compra_linea_orden_compra_id_fkey" FOREIGN KEY ("orden_compra_id") REFERENCES "orden_compra"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_compra_linea" ADD CONSTRAINT "orden_compra_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recepcion" ADD CONSTRAINT "recepcion_orden_compra_id_fkey" FOREIGN KEY ("orden_compra_id") REFERENCES "orden_compra"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recepcion_linea" ADD CONSTRAINT "recepcion_linea_recepcion_id_fkey" FOREIGN KEY ("recepcion_id") REFERENCES "recepcion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuenta_por_cobrar" ADD CONSTRAINT "cuenta_por_cobrar_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuenta_por_cobrar" ADD CONSTRAINT "cuenta_por_cobrar_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuenta_por_pagar" ADD CONSTRAINT "cuenta_por_pagar_orden_compra_id_fkey" FOREIGN KEY ("orden_compra_id") REFERENCES "orden_compra"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cuenta_por_pagar" ADD CONSTRAINT "cuenta_por_pagar_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recibo_caja" ADD CONSTRAINT "recibo_caja_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recibo_caja" ADD CONSTRAINT "recibo_caja_turno_caja_id_fkey" FOREIGN KEY ("turno_caja_id") REFERENCES "turno_caja"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abono" ADD CONSTRAINT "abono_recibo_caja_id_fkey" FOREIGN KEY ("recibo_caja_id") REFERENCES "recibo_caja"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abono" ADD CONSTRAINT "abono_cxc_id_fkey" FOREIGN KEY ("cxc_id") REFERENCES "cuenta_por_cobrar"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pago_proveedor" ADD CONSTRAINT "pago_proveedor_cxp_id_fkey" FOREIGN KEY ("cxp_id") REFERENCES "cuenta_por_pagar"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "caja" ADD CONSTRAINT "caja_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "turno_caja" ADD CONSTRAINT "turno_caja_caja_id_fkey" FOREIGN KEY ("caja_id") REFERENCES "caja"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "turno_caja" ADD CONSTRAINT "turno_caja_cajero_id_fkey" FOREIGN KEY ("cajero_id") REFERENCES "usuario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sangria" ADD CONSTRAINT "sangria_turno_caja_id_fkey" FOREIGN KEY ("turno_caja_id") REFERENCES "turno_caja"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ruta" ADD CONSTRAINT "ruta_vehiculo_id_fkey" FOREIGN KEY ("vehiculo_id") REFERENCES "vehiculo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ruta_parada" ADD CONSTRAINT "ruta_parada_ruta_id_fkey" FOREIGN KEY ("ruta_id") REFERENCES "ruta"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flete" ADD CONSTRAINT "flete_ruta_id_fkey" FOREIGN KEY ("ruta_id") REFERENCES "ruta"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_servicio" ADD CONSTRAINT "orden_servicio_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_servicio" ADD CONSTRAINT "orden_servicio_tecnico_id_fkey" FOREIGN KEY ("tecnico_id") REFERENCES "empleado"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_servicio_material" ADD CONSTRAINT "orden_servicio_material_orden_servicio_id_fkey" FOREIGN KEY ("orden_servicio_id") REFERENCES "orden_servicio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_servicio_material" ADD CONSTRAINT "orden_servicio_material_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orden_servicio_mano_obra" ADD CONSTRAINT "orden_servicio_mano_obra_orden_servicio_id_fkey" FOREIGN KEY ("orden_servicio_id") REFERENCES "orden_servicio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "garantia_rma" ADD CONSTRAINT "garantia_rma_orden_servicio_id_fkey" FOREIGN KEY ("orden_servicio_id") REFERENCES "orden_servicio"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "garantia_rma" ADD CONSTRAINT "garantia_rma_serie_id_fkey" FOREIGN KEY ("serie_id") REFERENCES "serie"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_resolucion_id_fkey" FOREIGN KEY ("resolucion_id") REFERENCES "resolucion_numeracion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_devolucion_id_fkey" FOREIGN KEY ("devolucion_id") REFERENCES "devolucion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_proveedor_id_fkey" FOREIGN KEY ("proveedor_id") REFERENCES "tercero"("id") ON DELETE SET NULL ON UPDATE CASCADE;

