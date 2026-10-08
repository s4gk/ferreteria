"""
E2E: administración de cajas (crear/editar/dar de baja) y apertura de turno
FUERA del POS.

Dos cosas que se prueban aquí y en ningún otro sitio:

1. La baja de una caja es LÓGICA. Borrar la fila dejaría sin dueño los turnos,
   arqueos y facturas que la referencian, así que `activa:false` la saca de la
   apertura pero conserva el historial y permite reactivarla.
2. Abrir y cerrar el turno no exige pasar por /pos: es el mismo par de
   endpoints, y el POS solo hace de gate. Si esto se rompe, la pantalla
   "Cajas › Apertura y cierre" deja de servir sin que ninguna otra prueba lo note.
"""
from decimal import Decimal

from api import Api, check, resumen

a = Api()

_, bodegas = a.get("/inventario/bodegas")
if len(bodegas) < 2:
    raise SystemExit("se necesitan al menos 2 sedes para probar el cambio de sede")
sede_a, sede_b = bodegas[0], bodegas[1]

print("1) Crear y editar")
# Idempotente: como las cajas no se borran (baja lógica), cada corrida
# reutiliza la caja de prueba que dejó la anterior en vez de acumularlas.
NOMBRES_QA = ("QA admin cajas", "QA editada")
_, todas = a.get("/cajas?incluirInactivas=1")
previa = next((c for c in todas if c["nombre"] in NOMBRES_QA), None)
if previa:
    cid = previa["id"]
    st, caja = a.patch(f"/cajas/{cid}", {"nombre": "QA admin cajas", "bodegaId": sede_a["id"],
                                         "fondoBase": 123000, "activa": True})
    check("reutiliza la caja de prueba anterior", st == 200 and caja["activa"], str(caja)[:160])
else:
    st, caja = a.post("/cajas", {"nombre": "QA admin cajas", "bodegaId": sede_a["id"], "fondoBase": 123000})
    check("crea la caja", st == 201, str(caja)[:160])
    cid = caja["id"]

st, upd = a.patch(f"/cajas/{cid}", {"nombre": "QA editada", "bodegaId": sede_b["id"], "fondoBase": 77000})
check("edita nombre", st == 200 and upd["nombre"] == "QA editada", str(upd)[:160])
check("la mueve de sede", upd["bodegaId"] == sede_b["id"], upd["bodegaId"])
check("cambia la base de efectivo", Decimal(upd["fondoBase"]) == 77000, upd["fondoBase"])

st, r = a.patch(f"/cajas/{cid}", {"bodegaId": "no-existe"})
check("rechaza una sede inexistente", st == 404, str(r)[:120])

print("\n2) Listado")
_, activas = a.get("/cajas")
mia = next((c for c in activas if c["id"] == cid), None)
check("el listado trae los cajeros asignados y el nº de turnos",
      mia is not None and "cajeros" in mia and "totalTurnos" in mia, str(mia)[:160])

print("\n3) Baja lógica (NO borrado)")
st, baja = a.patch(f"/cajas/{cid}", {"activa": False})
check("da de baja la caja", st == 200 and baja["activa"] is False, str(baja)[:160])

_, activas = a.get("/cajas")
check("desaparece de las cajas ofrecidas en la apertura",
      all(c["id"] != cid for c in activas))

_, todas = a.get("/cajas?incluirInactivas=1")
check("la fila sigue existiendo (el historial conserva su dueño)",
      any(c["id"] == cid for c in todas))

st, r = a.post("/cajas/turnos/abrir", {"cajaId": cid})
check("no se puede abrir turno en una caja dada de baja", st == 404, str(r)[:120])

st, react = a.patch(f"/cajas/{cid}", {"activa": True})
check("se puede reactivar", st == 200 and react["activa"] is True, str(react)[:120])

print("\n4) Guarda: cajeros asignados")
con_cajero = next((c for c in activas if c.get("cajeros")), None)
if con_cajero:
    st, r = a.patch(f"/cajas/{con_cajero['id']}", {"activa": False})
    quien = con_cajero["cajeros"][0]["nombre"]
    check("no se da de baja una caja con cajero asignado", st == 400, str(r)[:160])
    check("y el error dice de quién es la caja", quien in str(r), str(r)[:160])
else:
    print("  … ninguna caja tiene cajero asignado: guarda no probada")

print("\n5) Abrir y cerrar el turno SIN pasar por el POS")
st, turno = a.post("/cajas/turnos/abrir", {"cajaId": cid})
check("abre el turno", st == 201 and turno["estado"] == "ABIERTO", str(turno)[:160])
tur = turno["id"]
check("hereda la base fijada por administración (no la digita la cajera)",
      Decimal(turno["fondoInicial"]) == 77000, turno["fondoInicial"])

_, actual = a.get("/cajas/turno-actual")
check("la pantalla de cajas ve el turno abierto", actual and actual["id"] == tur)

st, ef = a.get(f"/cajas/turnos/{tur}/efectivo")
check("muestra el efectivo en vivo del cajón", st == 200 and Decimal(ef["disponible"]) == 77000,
      str(ef)[:160])

print("\n6) Guardas con el turno abierto")
st, r = a.patch(f"/cajas/{cid}", {"bodegaId": sede_a["id"]})
check("no la mueve de sede a mitad de turno", st == 400, str(r)[:160])
st, r = a.patch(f"/cajas/{cid}", {"activa": False})
check("no la da de baja con el turno abierto", st == 400, str(r)[:160])
# Lo que sí se puede: la base y el nombre no afectan al turno en curso.
st, r = a.patch(f"/cajas/{cid}", {"fondoBase": 90000})
check("la base sí se puede cambiar (aplica al próximo turno)", st == 200, str(r)[:120])
check("el turno en curso conserva SU fondo inicial",
      Decimal(a.get(f"/cajas/turnos/{tur}/efectivo")[1]["fondoInicial"]) == 77000)

st, cierre = a.post(f"/cajas/turnos/{tur}/cerrar", {"totalContado": 77000})
check("cierra con arqueo y sin diferencia",
      st == 201 and Decimal(cierre["resumen"]["diferencia"]) == 0, str(cierre)[:200])

print("\n7) La cajera opera su caja, pero no administra el parque de cajas")
m = Api(email="maria@ferreteria.local", password="maria1234")
st, _ = m.get("/cajas")
check("la cajera puede listar cajas (las necesita para abrir)", st == 200)
st, r = m.post("/cajas", {"nombre": "no debería", "bodegaId": sede_a["id"]})
check("la cajera NO puede crear cajas", st == 403, str(r)[:120])
st, r = m.patch(f"/cajas/{cid}", {"fondoBase": 1})
check("la cajera NO puede tocar la base de efectivo", st == 403, str(r)[:120])
st, r = m.patch(f"/cajas/{cid}", {"activa": False})
check("la cajera NO puede dar de baja una caja", st == 403, str(r)[:120])

# La caja de prueba se deja dada de baja: es exactamente el estado que el
# sistema ofrece para "eliminar" y no ensucia la apertura de la demo.
a.patch(f"/cajas/{cid}", {"activa": False})

raise SystemExit(resumen())
