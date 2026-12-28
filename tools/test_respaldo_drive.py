"""python -m unittest discover -s tools -p "test_respaldo_drive.py" """
import datetime
import gzip
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import respaldo_drive as r  # noqa: E402

SQL = b"CREATE TABLE t (x);\n"


def escribe(datos=SQL):
    return lambda salida: salida.write_bytes(datos)


class RespaldoDrive(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.destino = Path(self.tmp.name) / "respaldos"

    def test_guarda_y_deja_las_ocho_mas_nuevas(self):
        self.destino.mkdir()
        (self.destino / "nota.txt").write_text("ajeno")
        for dia in range(1, 12):
            final = r.respaldar(self.destino, escribe(), datetime.datetime(2027, 1, dia, 8))
        copias = sorted(p.name for p in self.destino.glob("*.gz"))
        self.assertEqual(len(copias), 8)
        self.assertIn("20270104", copias[0])
        self.assertEqual(gzip.decompress(final.read_bytes()), SQL)
        self.assertTrue((self.destino / "nota.txt").exists())

    def test_sin_drive_falla_y_no_crea_la_ruta(self):
        lejos = Path(self.tmp.name) / "no" / "montada" / "respaldos"
        with self.assertRaises(RuntimeError):
            r.respaldar(lejos, escribe())
        self.assertFalse((Path(self.tmp.name) / "no").exists())

    def test_export_fallido_o_vacio_no_borra_nada(self):
        buena = r.respaldar(self.destino, escribe(), datetime.datetime(2027, 1, 1))

        def falla(salida):
            raise RuntimeError("sin red")

        for mal in (falla, escribe(b"")):
            with self.assertRaises(RuntimeError):
                r.respaldar(self.destino, mal, datetime.datetime(2027, 1, 8))
        self.assertEqual(list(self.destino.iterdir()), [buena])


    def test_preparar_deja_el_export_importable(self):
        # El orden que da D1: la fila que apunta a una tabla llega antes de que esa tabla exista.
        dump = ("PRAGMA defer_foreign_keys=TRUE;\n"
                "CREATE TABLE ventas (id text, pedido text references pedidos(id));\n"
                "INSERT INTO ventas VALUES('v','uno;\ndos;');\n"
                "CREATE TABLE pedidos (\n  id text primary key\n);\n"
                "INSERT INTO pedidos VALUES('uno;\ndos;');\n"
                "CREATE TRIGGER t AFTER INSERT ON ventas BEGIN\n  DELETE FROM pedidos;\nEND;\n")
        with self.assertRaises(sqlite3.OperationalError):
            self.cargar(dump)
        db = self.cargar(r.preparar(dump))
        self.assertEqual(db.execute("select count(*) from ventas join pedidos on pedidos.id = ventas.pedido").fetchone()[0], 1)

    def cargar(self, sql):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("pragma foreign_keys = on")
        db.executescript("BEGIN;\n" + sql + "COMMIT;")
        return db


if __name__ == "__main__":
    unittest.main()
