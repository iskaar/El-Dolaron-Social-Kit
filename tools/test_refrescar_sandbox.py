"""Pruebas de refrescar_sandbox.py (#1161) sin tocar nada remoto: arma el esquema de app/ en SQLite en memoria.

    python3 tools/test_refrescar_sandbox.py
"""

from __future__ import annotations

import re
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import refrescar_sandbox as r  # noqa: E402


def base() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    archivos = ["schema.sql", *sorted(p.name for p in r.APP.iterdir() if re.match(r"migracion-\d+", p.name))]
    for nombre in archivos:
        db.executescript((r.APP / nombre).read_text(encoding="utf-8"))
    return db


class RefrescarSandbox(unittest.TestCase):
    def test_no_copia_credenciales_ni_contactos(self) -> None:
        tablas = [f[0] for f in base().execute("select name from sqlite_master where type = 'table'")]
        copiar = r.tablas_a_copiar(tablas)
        for privada in ("push_suscripciones", "intentos_aprobacion", "sesiones_cajero", "clientes", "contactos_wa",
                        "contactos_wa_grupo", "interesados", "chat_mensajes", "pedidos_whatsapp", "pruebas_alta"):
            self.assertIn(privada, tablas)
            self.assertNotIn(privada, copiar)
        self.assertIn("productos", copiar)
        self.assertFalse([t for t in copiar if t.startswith(r.INTERNAS)])
        # Cada tabla que se limpia existe y se copia: si se renombra, esta prueba avisa.
        for tabla in r.LIMPIEZA:
            self.assertIn(tabla, copiar)

    def test_limpieza_borra_pins_y_telefonos(self) -> None:
        db = base()
        db.execute("insert into usuarios (correo, nombre, roles, activo, creado_en, actualizado_en, pin_hash, pin_sal, pin_fallos, telefono) "
                   "values ('a@x', 'A', 'cajero', 1, '', '', 'h', 's', 2, '5512345678')")
        db.execute("insert into empleados (id, nombre, periodo, pago_dia, dias, pin_hash, pin_fallos, creado_en) "
                   "values ('e1', 'E', 'quincenal', 100, '[]', 's:h', 3, '')")
        db.execute("insert into pedidos (id, folio, cliente, telefono, entrega, vendedora, estado, vence_en, anticipo, forma_pago, saldo, saldo_vence_en, creado_en, actualizado_en) "
                   "values ('p1', 1, 'Nombre Real', '5512345678', 'tienda', 'v', 'apartado', '', 0, 'efectivo', 0, '', '', '')")
        tablas = [f[0] for f in db.execute("select name from sqlite_master where type = 'table'")]
        db.executescript(r.sql_limpieza(r.tablas_a_copiar(tablas)))
        self.assertEqual(db.execute("select count(*) from usuarios where pin_hash <> '' or pin_sal <> '' or telefono <> ''").fetchone()[0], 0)
        self.assertEqual(db.execute("select count(*) from empleados where pin_hash <> '' or pin_fallos <> 0").fetchone()[0], 0)
        self.assertEqual(db.execute("select cliente, telefono from pedidos").fetchone(), ("Cliente de prueba", "0000000000"))


if __name__ == "__main__":
    unittest.main()
