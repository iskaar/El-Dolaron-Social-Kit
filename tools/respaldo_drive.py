"""Copia semanal de la base de producción al Google Drive (Issue #1275).

Corre en la PC de gerencia con su propia sesión de Wrangler (`npx wrangler login`): exporta la base
directo de Cloudflare, sin depender de la copia que hace el Worker. El archivo lleva datos de clientes:
no compartir la carpeta, no subirlo a GitHub. Restaurar: docs/OPERACION-Y-ENTREGAS.md.

  python tools/respaldo_drive.py            (--aviso: además, ventana de Windows si falla)
  python tools/respaldo_drive.py --preparar COPIA.sql[.gz] SALIDA.sql     (antes de restaurar)
"""
import datetime
import gzip
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parent.parent / "app"
DESTINO = Path(r"G:\My Drive\Claude\El-Dolaron\respaldos")
COPIAS = 8
NOMBRE = re.compile(r"el-dolaron-d1-\d{8}-\d{6}\.sql\.gz")
LIMITE_SENTENCIA = 100_000  # D1 no importa sentencias más largas


def exportar(salida):
    wrangler = APP / "node_modules" / "wrangler" / "bin" / "wrangler.js"
    if not wrangler.is_file():
        raise RuntimeError(f"Falta Wrangler: corre `npm ci` en {APP}")
    r = subprocess.run(
        ["node", str(wrangler), "d1", "export", "DB", "--remote", "--skip-confirmation", "--output", str(salida)],
        cwd=APP, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900,
    )
    if r.returncode:
        raise RuntimeError("Wrangler no pudo exportar (¿sesión vencida? `npx wrangler login`):\n" + (r.stdout + r.stderr)[-800:])


def podar(carpeta, copias=COPIAS):
    """Borra solo copias propias; el nombre lleva la fecha, así que ordenar por nombre es ordenar por edad."""
    for vieja in sorted(p for p in carpeta.iterdir() if NOMBRE.fullmatch(p.name))[:-copias]:
        vieja.unlink()


def respaldar(destino=DESTINO, exportar=exportar, ahora=None):
    # Sin crear padres: si G: no está montada no se arma la ruta en otro disco.
    if not destino.parent.is_dir():
        raise RuntimeError(f"No existe {destino.parent}: ¿está abierto Google Drive (G:)?")
    destino.mkdir(exist_ok=True)
    final = destino / f"el-dolaron-d1-{(ahora or datetime.datetime.now()):%Y%m%d-%H%M%S}.sql.gz"
    parcial = final.with_name(final.name + ".parcial")
    # El export sin comprimir vive solo en una carpeta temporal que se borra al salir.
    with tempfile.TemporaryDirectory() as temporal:
        sql = Path(temporal) / "copia.sql"
        exportar(sql)
        datos = sql.read_bytes() if sql.is_file() else b""
        if b"CREATE TABLE" not in datos:
            raise RuntimeError("El export llegó vacío o incompleto")
        if any(len(renglon) > LIMITE_SENTENCIA for renglon in datos.split(b"\n")):
            print("Aviso: hay un renglón de más de 100 KB; D1 podría rechazarlo al restaurar (ver el runbook).")
        try:
            with gzip.open(parcial, "wb") as f:
                f.write(datos)
            os.replace(parcial, final)
        finally:
            parcial.unlink(missing_ok=True)
    podar(destino)
    return final


def preparar(sql):
    """El export de D1 no se importa tal cual: trae filas de una tabla antes de crear otra a la que apunta
    (`no such table: main.pedidos`). Se suben todos los CREATE TABLE al principio; lo demás queda igual."""
    tablas, resto, sentencia = [], [], ""
    for renglon in sql.split("\n"):
        sentencia += renglon + "\n"
        if renglon.rstrip().endswith(";") and sqlite3.complete_statement(sentencia):
            (tablas if sentencia.lstrip().upper().startswith("CREATE TABLE") else resto).append(sentencia)
            sentencia = ""
    pragmas = [s for s in resto if s.lstrip().upper().startswith("PRAGMA")]
    return "".join(pragmas + tablas + [s for s in resto if s not in pragmas]) + sentencia


def preparar_archivo(copia, salida):
    datos = Path(copia).read_bytes()
    if str(copia).endswith(".gz"):
        datos = gzip.decompress(datos)
    Path(salida).write_bytes(preparar(datos.decode("utf-8")).encode("utf-8"))


def main(argv):
    if argv[:1] == ["--preparar"]:
        preparar_archivo(argv[1], argv[2])
        print(f"Listo para importar: {argv[2]} (lleva datos de clientes: bórralo al terminar)")
        return 0
    try:
        final = respaldar()
    except Exception as error:  # cualquier falla debe verse
        mensaje = f"FALLÓ la copia de la base al Drive.\n{error}"
        print(mensaje, file=sys.stderr)
        if "--aviso" in argv:
            import ctypes

            ctypes.windll.user32.MessageBoxW(None, mensaje, "El Dolarón: respaldo", 0x30)
        return 1
    print(f"Copia guardada: {final}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
