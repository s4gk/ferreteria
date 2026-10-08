#!/usr/bin/env python3
"""
Carga los terceros de demostración —clientes y proveedores— por el MISMO
endpoint que usa la pantalla (`POST /gestion/terceros`). No hay atajo por SQL:
si esto funciona, el alta manual del cliente también.

Por qué existe: la demo traía 6 clientes y 4 proveedores. Con eso, la cartera,
el CRM y las órdenes de compra no tienen nada que enseñar, y las ventas a
crédito recaen siempre sobre los mismos nombres.

Quiénes son: el reparto imita el mostrador de una ferretería del Casanare —
manda la persona natural que compra de contado, pesan los contratistas y las
constructoras a crédito, y aparecen las entidades públicas del municipio, que
son las que compran por orden y pagan a 45 días.

    python3 scripts/demo/cargar-terceros.py [--simular]
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "e2e"))
from api import Api  # noqa: E402

SIMULAR = "--simular" in sys.argv


def dv(nit: str) -> str:
    """Dígito de verificación del NIT (algoritmo de la DIAN)."""
    pesos = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71]
    suma = sum(int(d) * pesos[i] for i, d in enumerate(reversed(nit)))
    resto = suma % 11
    return str(resto if resto < 2 else 11 - resto)


# (documento, nombre, ciudad, telefono, limite_credito)
# Sin límite de crédito = compra de contado, que es la mayoría del mostrador.
CLIENTES_PERSONA = [
    ("1118547203", "Carlos Andrés Rodríguez", "Yopal", "3112458796", 0),
    ("1118203945", "Diana Marcela Torres", "Yopal", "3204587412", 0),
    ("74385621", "José Ignacio Barrera", "Yopal", "3145896321", 800000),
    ("1116789045", "Luz Adriana Camargo", "Villanueva", "3117845236", 0),
    ("9654123", "Pedro Nel Sanabria", "Monterrey", "3208741296", 1200000),
    ("1118456702", "Yuly Paola Mendoza", "Aguazul", "3125478963", 0),
    ("74521896", "Hernán Darío Ochoa", "Yopal", "3156987412", 2000000),
    ("1120458796", "Sandra Milena Rojas", "Yopal", "3187452963", 0),
    ("17654321", "Álvaro Enrique Pineda", "Villanueva", "3102547896", 1500000),
    ("1118965204", "Nelson Ricardo Gutiérrez", "Yopal", "3214569874", 0),
    ("52478963", "Marta Lucía Vargas", "Yopal", "3145782014", 0),
    ("1116548792", "Jhon Fredy Álvarez", "Aguazul", "3178945621", 900000),
    ("74125896", "Wilson Alberto Cárdenas", "Monterrey", "3125896471", 0),
    ("1119654782", "Angie Katherine Suárez", "Yopal", "3209874561", 0),
    ("79854123", "Óscar Javier Melo", "Yopal", "3156482079", 2500000),
    ("1118745203", "Leidy Johana Parra", "Villanueva", "3187456201", 0),
    ("9874521", "Ramiro Antonio Cely", "Tauramena", "3145209874", 1000000),
    ("1120987456", "Cristian Camilo Bohórquez", "Yopal", "3112036549", 0),
    ("40125478", "Gloria Esperanza Niño", "Yopal", "3205478961", 0),
    ("74963258", "Fabio Nelson Quintero", "Aguazul", "3178520149", 1800000),
    ("1118032547", "Laura Daniela Estupiñán", "Yopal", "3125410258", 0),
    ("17896541", "Gustavo Adolfo Lozano", "Monterrey", "3145896207", 1300000),
    ("1116987450", "Edwin Mauricio Salinas", "Villanueva", "3209874125", 0),
    ("52963014", "Claudia Patricia Reyes", "Yopal", "3187452089", 0),
    ("74258963", "Álex Mauricio Bermúdez", "Yopal", "3112589647", 1600000),
    ("1119874520", "Tatiana Andrea Forero", "Paz de Ariporo", "3204789521", 0),
    ("9632587", "Luis Eduardo Piraján", "Yopal", "3145203698", 2200000),
    ("1118654203", "Michael Steven Chaparro", "Aguazul", "3178965201", 0),
    ("40789652", "Rosa Elena Ávila", "Yopal", "3125478036", 0),
    ("74036985", "Jairo Alonso Maldonado", "Monterrey", "3209658741", 1400000),
    ("1120365478", "Karen Yulieth Beltrán", "Yopal", "3187459630", 0),
    ("79632587", "Miguel Ángel Prieto", "Yopal", "3112478596", 0),
    ("1116230587", "Deisy Carolina Moreno", "Villanueva", "3145896320", 0),
    ("74589630", "Néstor Fabián Guerrero", "Maní", "3204125879", 1100000),
    ("1118203658", "Julián Esteban Corredor", "Yopal", "3178520963", 0),
    ("52014789", "Amanda Rocío Espinosa", "Yopal", "3125896032", 0),
    ("74630258", "Orlando de Jesús Tovar", "Aguazul", "3209874503", 1900000),
    ("1119632058", "Paola Andrea Rincón", "Yopal", "3187452014", 0),
    ("17203658", "Efraín Alberto Chacón", "Tauramena", "3112589603", 1700000),
    ("1118965032", "Brayan Alexis Duarte", "Villanueva", "3145203658", 0),
]

# (nit, razón social, ciudad, telefono, limite_credito)
CLIENTES_EMPRESA = [
    ("901458796", "Constructora Sabana del Llano SAS", "Yopal", "6098745632", 15000000),
    ("900874521", "Ingeniería y Obras del Oriente SAS", "Yopal", "6098412563", 12000000),
    ("901203658", "Casanare Construcciones Ltda", "Aguazul", "6098965214", 9000000),
    ("900632587", "Urbanizadora El Cimarrón SAS", "Villanueva", "6098203654", 8000000),
    ("901874520", "Petroservicios del Llano SAS", "Yopal", "6098745120", 20000000),
    ("900369852", "Montajes Industriales Araguaney SAS", "Yopal", "6098963254", 11000000),
    ("901036985", "Vías y Puentes del Casanare SAS", "Monterrey", "6098521470", 14000000),
    ("900745896", "Agropecuaria La Niata SAS", "Maní", "6098036985", 6000000),
    ("901658741", "Hotelera Los Manglares Ltda", "Yopal", "6098412036", 5000000),
    ("900147852", "Colegio Campestre San Marcos", "Yopal", "6098963201", 4000000),
    ("892300145", "Alcaldía de Villanueva", "Villanueva", "6098745203", 25000000),
    ("892300287", "Alcaldía de Monterrey", "Monterrey", "6098203987", 18000000),
    ("899999063", "E.S.E. Hospital de Yopal", "Yopal", "6098654120", 10000000),
    ("901520369", "Transportes y Grúas del Llano SAS", "Aguazul", "6098147025", 7000000),
    ("900258147", "Avícola El Palmar Ltda", "Tauramena", "6098369852", 5500000),
    ("901963025", "Estación de Servicio La Cabaña SAS", "Yopal", "6098258963", 3000000),
    ("900412578", "Mantenimientos Eléctricos Yopal SAS", "Yopal", "6098741025", 8500000),
    ("901745203", "Condominio Portal del Llano PH", "Yopal", "6098036214", 4500000),
]

# (nit, razón social, ciudad, telefono)
PROVEEDORES = [
    ("890900608", "Argos Concretos y Cementos SA", "Bogotá", "6013077000"),
    ("860002964", "Corona Industrial SAS", "Bogotá", "6014055000"),
    ("890300346", "Sika Colombia SA", "Bogotá", "6018786333"),
    ("860005224", "Pinturas Pintuco SA", "Medellín", "6044482000"),
    ("890903407", "Cementos Tequendama SAS", "Bogotá", "6014236500"),
    ("860007538", "Centelsa Cables de Colombia SA", "Cali", "6026912000"),
    ("890301884", "Gerfor Tubosistemas SA", "Bogotá", "6013649000"),
    ("800058607", "Distribuidora Tramontina Andina SAS", "Bogotá", "6012365478"),
    ("900125478", "Importadora Herramientas del Norte SAS", "Bucaramanga", "6076325410"),
    ("860512336", "Ferretería Industrial Colombiana SA", "Bogotá", "6012587410"),
    ("901203547", "Distribuciones Eléctricas del Llano SAS", "Yopal", "6098741236"),
    ("800147963", "Seguridad y Dotaciones Andinas SAS", "Medellín", "6043698521"),
    ("900874120", "Aceros y Mallas del Oriente SAS", "Villavicencio", "6086325470"),
    ("890205147", "Adhesivos y Químicos Nacionales SA", "Bogotá", "6014789630"),
]


def main():
    api = Api()
    st, existentes = api.get("/gestion/terceros")
    if st >= 400:
        raise SystemExit(f"No se pudieron leer los terceros: {existentes}")
    ya = {t["documento"] for t in (existentes or [])}

    pendientes = []
    for doc, nombre, ciudad, tel, cupo in CLIENTES_PERSONA:
        pendientes.append({
            "tipoDocumento": "CC", "documento": doc, "nombre": nombre,
            "esCliente": True, "ciudad": ciudad, "telefono": tel,
            "responsableIva": False, "limiteCredito": cupo,
        })
    for nit, nombre, ciudad, tel, cupo in CLIENTES_EMPRESA:
        pendientes.append({
            "tipoDocumento": "NIT", "documento": nit, "dv": dv(nit), "nombre": nombre,
            "esCliente": True, "ciudad": ciudad, "telefono": tel,
            "responsableIva": True, "limiteCredito": cupo,
        })
    for nit, nombre, ciudad, tel in PROVEEDORES:
        pendientes.append({
            "tipoDocumento": "NIT", "documento": nit, "dv": dv(nit), "nombre": nombre,
            "esProveedor": True, "ciudad": ciudad, "telefono": tel,
            "responsableIva": True,
        })

    nuevos = [t for t in pendientes if t["documento"] not in ya]
    print(f"{len(pendientes)} terceros en el archivo · {len(nuevos)} por crear "
          f"· {len(pendientes) - len(nuevos)} ya existían")
    if SIMULAR:
        print("simulación (nada se aplicó)")
        return

    creados, fallos = 0, []
    for t in nuevos:
        st, r = api.post("/gestion/terceros", t)
        if st >= 400:
            fallos.append((t["documento"], t["nombre"], st, r))
        else:
            creados += 1

    print(f"✔ {creados} terceros creados")
    for doc, nombre, st, r in fallos:
        print(f"  ✘ {doc} {nombre} ({st}): {r}")


if __name__ == "__main__":
    main()
