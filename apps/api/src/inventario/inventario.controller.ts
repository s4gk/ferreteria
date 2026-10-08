import {
  Body, Controller, Delete, Get, Header, Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import {
  ActualizarProductoDto,
  AgregarCodigoBarrasDto,
  DefinirKitDto,
  AgregarUdmDto,
  AjusteMasivoPreciosDto,
  AjusteDto,
  ContarTomaDto,
  CrearMermaDto,
  CrearTomaDto,
  CrearBodegaDto,
  CrearCategoriaDto,
  CrearProductoDto,
  CrearUdmDto,
  ImportarProductosDto,
  ResolverPreciosDto,
  TrasladoDto,
} from './dto/inventario.dto';
import { InventarioService } from './inventario.service';
import { KardexService } from './kardex.service';

@ApiTags('inventario')
@ApiBearerAuth()
@Controller('inventario')
export class InventarioController {
  constructor(
    private readonly inventario: InventarioService,
    private readonly kardex: KardexService,
  ) {}

  /** ¿El usuario puede ver costos/márgenes? ADMIN o permiso `inventario.costo.leer`. */
  private verCosto(user: UsuarioActual): boolean {
    return user.roles.includes('ADMIN') || user.permisos.includes('inventario.costo.leer');
  }

  @Get('productos/buscar')
  @RequierePermisos('inventario.leer')
  buscar(
    @CurrentUser() user: UsuarioActual,
    @Query('q') q: string,
    @Query('limit') limit?: string,
    @Query('bodegaId') bodegaId?: string,
  ) {
    return this.inventario.buscarProductos(
      q ?? '',
      limit ? Number(limit) : 20,
      this.verCosto(user),
      bodegaId || undefined,
    );
  }

  /**
   * Ajuste masivo de precios. Exige además `inventario.costo.leer` porque es
   * una decisión comercial, no de bodega: el BODEGUERO puede crear productos
   * pero no reajustar la lista de precios.
   */
  @Post('precios/ajuste-masivo')
  @RequierePermisos('inventario.escribir', 'inventario.costo.leer')
  ajustePrecios(@Body() dto: AjusteMasivoPreciosDto) {
    return this.inventario.ajusteMasivoPrecios(dto);
  }

  /**
   * Cargue masivo del catálogo. Sin `confirmar` solo devuelve el informe de
   * validación: es la previa obligatoria antes de tocar la base.
   */
  @Post('productos/importar')
  @RequierePermisos('inventario.escribir')
  importar(@Body() dto: ImportarProductosDto, @CurrentUser() user: UsuarioActual) {
    return this.inventario.importarProductos(dto, user.id);
  }

  /** Saldo de varios productos en una bodega. Lo consulta el carrito del POS. */
  /**
   * Rejilla del mostrador (POS táctil). Sin `categoriaId` son los más vendidos.
   * Mismo permiso que la búsqueda: quien puede vender, puede ver el catálogo.
   */
  @Get('mostrador')
  @RequierePermisos('inventario.leer')
  mostrador(
    @CurrentUser() user: UsuarioActual,
    @Query('bodegaId') bodegaId?: string,
    @Query('categoriaId') categoriaId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.inventario.productosMostrador({
      bodegaId: bodegaId || undefined,
      categoriaId: categoriaId || undefined,
      limit: limit ? Number(limit) : 24,
      verCosto: this.verCosto(user),
    });
  }

  @Get('stock')
  @RequierePermisos('inventario.leer')
  stock(@Query('bodegaId') bodegaId: string, @Query('productoIds') productoIds?: string) {
    const ids = (productoIds ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return this.inventario.stockDe(bodegaId, ids);
  }

  /** Escaneo de código de barras / PLU de balanza → producto para el carrito. */
  @Get('productos/por-codigo')
  @RequierePermisos('inventario.leer')
  porCodigo(@CurrentUser() user: UsuarioActual, @Query('codigo') codigo: string) {
    return this.inventario.buscarPorCodigo(codigo ?? '', this.verCosto(user));
  }

  @Get('productos/:id/codigos')
  @RequierePermisos('inventario.leer')
  listarCodigos(@Param('id') id: string) {
    return this.inventario.listarCodigos(id);
  }

  @Post('productos/:id/codigos')
  @RequierePermisos('inventario.escribir')
  agregarCodigo(@Param('id') id: string, @Body() dto: AgregarCodigoBarrasDto) {
    return this.inventario.agregarCodigo(id, dto.codigo, dto.udmId);
  }

  @Delete('productos/:id/codigos/:codigoId')
  @RequierePermisos('inventario.escribir')
  eliminarCodigo(@Param('id') id: string, @Param('codigoId') codigoId: string) {
    return this.inventario.eliminarCodigo(id, codigoId);
  }

  /*
    Foto del producto.

    El archivo se tipa a mano y no con `Express.Multer.File` porque en este
    monorepo no están instalados los tipos de multer; lo que se usa de él son
    estos cuatro campos.
  */
  @Post('productos/:id/imagen')
  @RequierePermisos('inventario.escribir')
  @UseInterceptors(FileInterceptor('archivo'))
  subirImagen(
    @Param('id') id: string,
    @UploadedFile() archivo: { originalname?: string; mimetype?: string; size?: number; buffer: Buffer },
  ) {
    return this.inventario.guardarImagen(id, archivo);
  }

  /**
   * Sirve la foto. Exige sesión como cualquier otra ruta, así que el navegador
   * NO puede ponerla en un `<img src>` a secas: el front la pide con `fetch` y
   * la pinta desde un objeto en memoria (ver `ImagenProducto`).
   */
  @Get('productos/:id/imagen')
  @RequierePermisos('inventario.leer')
  // Un mes de caché: el nombre en disco cambia con cada reemplazo, así que una
  // foto nueva es otra URL y no hay que invalidar nada.
  @Header('Cache-Control', 'private, max-age=2592000')
  async imagen(@Param('id') id: string, @Res() res: Response) {
    const { bytes, tipo } = await this.inventario.leerImagen(id);
    res.type(tipo).send(bytes);
  }

  @Delete('productos/:id/imagen')
  @RequierePermisos('inventario.escribir')
  quitarImagen(@Param('id') id: string) {
    return this.inventario.quitarImagen(id);
  }

  @Get('productos/:id/kit')
  @RequierePermisos('inventario.leer')
  listarKit(@Param('id') id: string, @Query('bodegaId') bodegaId?: string) {
    return this.inventario.listarComponentesKit(id, bodegaId);
  }

  @Post('productos/:id/kit')
  @RequierePermisos('inventario.escribir')
  definirKit(@Param('id') id: string, @Body() dto: DefinirKitDto) {
    return this.inventario.definirKit(id, dto.componentes);
  }

  @Post('precios')
  @RequierePermisos('pos.vender')
  resolverPrecios(@Body() dto: ResolverPreciosDto) {
    return this.inventario.resolverPrecios(dto.listaId ?? null, dto.items);
  }

  @Get('productos')
  @RequierePermisos('inventario.leer')
  productos(
    @CurrentUser() user: UsuarioActual,
    @Query('incluirInactivos') incluirInactivos?: string,
  ) {
    return this.inventario.listarProductos(
      this.verCosto(user),
      incluirInactivos === '1' || incluirInactivos === 'true',
    );
  }

  @Get('bodegas')
  @RequierePermisos('inventario.leer')
  bodegas() {
    return this.inventario.listarBodegas();
  }

  @Post('bodegas')
  @RequierePermisos('inventario.escribir')
  crearBodega(@Body() dto: CrearBodegaDto) {
    return this.inventario.crearBodega(dto);
  }

  @Post('categorias')
  @RequierePermisos('inventario.escribir')
  crearCategoria(@Body() dto: CrearCategoriaDto) {
    return this.inventario.crearCategoria(dto);
  }

  @Post('udms')
  @RequierePermisos('inventario.escribir')
  crearUdm(@Body() dto: CrearUdmDto) {
    return this.inventario.crearUdm(dto);
  }

  @Get('traslados')
  @RequierePermisos('inventario.leer')
  traslados() {
    return this.inventario.listarTraslados();
  }

  @Post('traslados')
  @RequierePermisos('inventario.escribir')
  crearTraslado(@Body() dto: TrasladoDto, @CurrentUser() user: UsuarioActual) {
    return this.inventario.crearTraslado(dto, user.id);
  }

  @Get('existencias')
  @RequierePermisos('inventario.leer')
  existencias(@CurrentUser() user: UsuarioActual, @Query('bodegaId') bodegaId?: string) {
    return this.inventario.existencias(bodegaId, this.verCosto(user));
  }

  @Get('udms')
  @RequierePermisos('inventario.leer')
  udms() {
    return this.inventario.listarUdms();
  }

  /**
   * Categorías. Con `soloConActivos=1` devuelve solo las que tienen algo que
   * vender, ordenadas por surtido: es lo que consumen los chips del mostrador.
   */
  @Get('categorias')
  @RequierePermisos('inventario.leer')
  categorias(@Query('soloConActivos') soloConActivos?: string) {
    return this.inventario.listarCategorias(soloConActivos === '1' || soloConActivos === 'true');
  }

  @Get('alertas/reorden')
  @RequierePermisos('inventario.leer')
  alertasReorden() {
    return this.inventario.alertasReorden();
  }

  @Post('productos')
  @RequierePermisos('inventario.escribir')
  crear(@Body() dto: CrearProductoDto, @CurrentUser() user: UsuarioActual) {
    return this.inventario.crearProducto(dto, user.id);
  }

  @Patch('productos/:id')
  @RequierePermisos('inventario.escribir')
  actualizarProducto(@Param('id') id: string, @Body() dto: ActualizarProductoDto) {
    return this.inventario.actualizarProducto(id, dto);
  }

  @Post('productos/:id/udms')
  @RequierePermisos('inventario.escribir')
  agregarUdm(@Param('id') id: string, @Body() dto: AgregarUdmDto) {
    return this.inventario.agregarUdm(id, dto);
  }

  @Delete('productos/:id/udms/:udmId')
  @RequierePermisos('inventario.escribir')
  eliminarUdm(@Param('id') id: string, @Param('udmId') udmId: string) {
    return this.inventario.eliminarUdm(id, udmId);
  }

  @Post('ajustes')
  @RequierePermisos('inventario.escribir')
  ajustar(@Body() dto: AjusteDto, @CurrentUser() user: UsuarioActual) {
    return this.inventario.ajustar(dto, user.id);
  }

  @Get('productos/:id/kardex')
  @RequierePermisos('inventario.leer')
  kardexProducto(
    @CurrentUser() user: UsuarioActual,
    @Param('id') id: string,
    @Query('bodegaId') bodegaId?: string,
  ) {
    return this.inventario.kardexProducto(id, bodegaId, this.verCosto(user));
  }

  @Get('productos/:id/saldo')
  @RequierePermisos('inventario.leer')
  async saldo(@Param('id') id: string, @Query('bodegaId') bodegaId: string) {
    const saldo = await this.kardex.saldo(id, bodegaId);
    return { productoId: id, bodegaId, saldo: saldo.toString() };
  }

  // ── Toma física (RF-INV-09) ──

  @Get('tomas')
  @RequierePermisos('inventario.leer')
  tomas() {
    return this.inventario.listarTomas();
  }

  @Get('tomas/:id')
  @RequierePermisos('inventario.leer')
  toma(@Param('id') id: string) {
    return this.inventario.obtenerToma(id);
  }

  @Post('tomas')
  @RequierePermisos('inventario.escribir')
  crearToma(@Body() dto: CrearTomaDto, @CurrentUser() user: UsuarioActual) {
    return this.inventario.crearToma(dto, user.id);
  }

  @Patch('tomas/:id/contar')
  @RequierePermisos('inventario.escribir')
  contarToma(@Param('id') id: string, @Body() dto: ContarTomaDto) {
    return this.inventario.contarToma(id, dto.lineas);
  }

  @Post('tomas/:id/postear')
  @RequierePermisos('inventario.escribir')
  postearToma(@Param('id') id: string, @CurrentUser() user: UsuarioActual) {
    return this.inventario.postearToma(id, user.id);
  }

  // ── Mermas / averías (RF-INV-10) ──

  @Get('mermas')
  @RequierePermisos('inventario.leer')
  mermas(@CurrentUser() user: UsuarioActual) {
    return this.inventario.listarMermas(this.verCosto(user));
  }

  @Get('mermas/:id')
  @RequierePermisos('inventario.leer')
  merma(@CurrentUser() user: UsuarioActual, @Param('id') id: string) {
    return this.inventario.obtenerMerma(id, this.verCosto(user));
  }

  @Post('mermas')
  @RequierePermisos('inventario.escribir')
  crearMerma(@Body() dto: CrearMermaDto, @CurrentUser() user: UsuarioActual) {
    return this.inventario.crearMerma(dto, user.id, this.verCosto(user));
  }
}
