"""Copia produccion al sandbox (Issue #83). Produccion solo se LEE.

    python tools/refrescar_sandbox.py

Borra todo lo del sandbox y lo reemplaza con el esquema completo de produccion
y los datos de sus tablas, MENOS socios y Dolarones (datos personales) y las sesiones
y tokens (de cajero y de Mercado Libre): nada de eso sale de produccion. Las ventas
copiadas quedan sin socio y los premios de apertura, sin dueno. Tampoco salen los PINs,
los telefonos del personal, las suscripciones push ni el contacto de los clientes (#1161):
en el sandbox gerencia vuelve a asignar PIN en Cuentas.

Prueba sin tocar nada remoto: python3 tools/test_refrescar_sandbox.py

Las fotos (R2) no se copian: en el sandbox las piezas viejas salen sin foto.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
ORIGEN = "el-dolaron"
DESTINO = "el-dolaron-sandbox"
CONFIG_DESTINO = "wrangler.sandbox.jsonc"
# Nunca se copian: datos personales de clientes y credenciales (sesiones de cajero,
# tokens cifrados y estado OAuth de Mercado Libre). Las internas de D1/SQLite tampoco.
PRIVADAS = {"clientes", "dolarones_lotes", "dolarones_movimientos", "codigos_cliente",
            "vinculos_portal", "primera_llegada", "vales_dolarones", "vales_movimientos", "referidos",
            "sesiones_cajero", "ml_cuenta", "ml_oauth_estados",
            # #1161: suscripciones push (llaves de los celulares de la tienda), intentos de PIN, altas de prueba con token,
            # y datos de clientes que no hacen falta para probar (WhatsApp, interesados, chat interno).
            "push_suscripciones", "intentos_aprobacion", "pruebas_alta", "piloto_socios",
            "contactos_wa", "contactos_wa_grupo", "pedidos_whatsapp", "bienvenidas_whatsapp",
            "interesados", "chat_mensajes"}
# #1161: tablas que se copian, pero sin PINs ni telefonos del personal ni datos de contacto de clientes.
# Un hash de PIN de 6 digitos se revierte fuera de linea: copiarlo es casi copiar el PIN.
LIMPIEZA = {
    "usuarios": "update usuarios set pin_hash = '', pin_sal = '', pin_fallos = 0, pin_bloqueo = '', telefono = '';",
    "empleados": "update empleados set pin_hash = '', pin_fallos = 0, pin_bloqueo = '';",
    "pedidos": "update pedidos set cliente = 'Cliente de prueba', telefono = '0000000000';",
    "pagos_en_linea": "update pagos_en_linea set correo = 'sandbox@example.invalid', direccion = '';",
    "camara_remota": "update camara_remota set telefono = '';",
}
# Se copian sin las columnas que apuntan a clientes excluidos (FOREIGN KEY): ver sql_premios.
PREMIOS = "premios_apertura"
INTERNAS = ("sqlite_", "_cf_", "d1_")


def wrangler(*args: str) -> str:
    npx = shutil.which("npx") or "npx"
    resultado = subprocess.run([npx, "wrangler", *args], cwd=APP, capture_output=True, text=True, encoding="utf-8")
    if resultado.returncode != 0:
        sys.exit(f"wrangler {' '.join(args)} fallo:\n{resultado.stdout}\n{resultado.stderr}")
    return resultado.stdout


def consultar(base: str, sql: str, *config: str) -> list[dict]:
    salida = wrangler("d1", "execute", base, "--remote", "--json", "--command", sql, *config)
    return json.loads(salida)[0]["results"]


def sql_premios(filas: list[dict]) -> str:
    """El cupo y su importe, sin cliente_id ni lote_id: esos clientes no existen en el sandbox."""
    return "".join(f'INSERT INTO "{PREMIOS}" (canal, orden, importe) VALUES '
                   f"('{f['canal']}', {int(f['orden'])}, {int(f['importe'])});\n" for f in filas)


def tablas_a_copiar(tablas: list[str]) -> list[str]:
    """Las tablas de produccion cuyos datos se copian tal cual (luego pasan por sql_limpieza)."""
    return [t for t in tablas if not t.startswith(INTERNAS) and t not in PRIVADAS and t != PREMIOS]


def sql_limpieza(tablas: list[str]) -> str:
    """Lo que se borra de las tablas copiadas (#1161), solo de las que existen."""
    return "".join(f"{sql}\n" for tabla, sql in LIMPIEZA.items() if tabla in tablas)


def main() -> None:
    assert DESTINO != ORIGEN, "el destino nunca puede ser produccion"
    config = ("--config", CONFIG_DESTINO)

    tablas = [f["name"] for f in consultar(ORIGEN, "select name from sqlite_master where type = 'table'")
              if not f["name"].startswith(INTERNAS)]
    copiar = tablas_a_copiar(tablas)

    with tempfile.TemporaryDirectory() as tmp:
        esquema = Path(tmp) / "esquema.sql"
        datos = Path(tmp) / "datos.sql"
        borrar = Path(tmp) / "borrar.sql"

        print("Leyendo produccion...")
        wrangler("d1", "export", ORIGEN, "--remote", "--no-data", "--output", str(esquema))
        tablas_args = [a for t in copiar for a in ("--table", t)]
        wrangler("d1", "export", ORIGEN, "--remote", "--no-schema", *tablas_args, "--output", str(datos))
        if PREMIOS in tablas:
            premios = consultar(ORIGEN, f"select canal, orden, importe from {PREMIOS} order by canal, orden")
            with datos.open("a", encoding="utf-8") as f:
                f.write(sql_premios(premios))

        print("Vaciando el sandbox...")
        objetos = consultar(DESTINO, "select type, name from sqlite_master where type in ('table', 'trigger')", *config)
        sentencias = ["PRAGMA defer_foreign_keys = TRUE;"]
        sentencias += [f'DROP TRIGGER IF EXISTS "{o["name"]}";' for o in objetos if o["type"] == "trigger"]
        sentencias += [f'DROP TABLE IF EXISTS "{o["name"]}";' for o in objetos
                       if o["type"] == "table" and not o["name"].startswith(INTERNAS)]
        borrar.write_text("\n".join(sentencias) + "\n", encoding="utf-8")
        if len(sentencias) > 1:
            wrangler("d1", "execute", DESTINO, "--remote", "--file", str(borrar), *config)

        print("Cargando esquema y datos...")
        wrangler("d1", "execute", DESTINO, "--remote", "--file", str(esquema), *config)
        if datos.stat().st_size > 0:
            wrangler("d1", "execute", DESTINO, "--remote", "--file", str(datos), *config)
        # Sin socios en el sandbox, ninguna venta apunta a uno.
        wrangler("d1", "execute", DESTINO, "--remote", "--command", "update ventas set cliente_id = null", *config)
        # Sin PINs, telefonos del personal ni contacto de clientes (#1161).
        limpieza = Path(tmp) / "limpieza.sql"
        limpieza.write_text(sql_limpieza(copiar), encoding="utf-8")
        if limpieza.stat().st_size > 0:
            wrangler("d1", "execute", DESTINO, "--remote", "--file", str(limpieza), *config)

    # Un solo renglon: D1 limita cuantos SELECT se pueden unir con UNION.
    conteo = "select " + ", ".join(f'(select count(*) from "{t}") as "{t}"' for t in tablas)
    for tabla, n in consultar(DESTINO, conteo, *config)[0].items():
        print(f"  {tabla:<24} {n}")
    print("Listo. Sandbox: https://sandbox.viste.com.mx")


if __name__ == "__main__":
    main()
