import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'permissions';
export const ANY_PERMISSION_KEY = 'permissions:any';

/**
 * Exige uno o más permisos para acceder a la ruta.
 * El PermissionsGuard valida que el usuario los tenga (todos).
 * Ej: @RequierePermisos('inventario.escribir')
 */
export const RequierePermisos = (...permisos: string[]) => SetMetadata(PERMISSIONS_KEY, permisos);

/**
 * Exige AL MENOS UNO de los permisos indicados. Para recursos que sirven a
 * varios roles por motivos distintos: p.ej. el maestro de terceros lo consulta
 * el cajero (para facturar), cartera (para cobrar) y compras (proveedores).
 * Ej: @RequiereAlgunPermiso('pos.vender', 'cartera.gestionar')
 */
export const RequiereAlgunPermiso = (...permisos: string[]) =>
  SetMetadata(ANY_PERMISSION_KEY, permisos);
