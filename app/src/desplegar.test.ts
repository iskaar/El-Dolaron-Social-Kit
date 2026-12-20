// El script de despliegue (#1181) decide con estas funciones qué sale, qué migración corre y si algo quedó mal.
// Aquí no se llama a git, Wrangler ni a la red: eso se ensaya con `npm run desplegar -- <destino> --ensayo`.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore: script de Node sin tipos; las pruebas no entran al typecheck.
import { ASISTENTE, DESTINOS, sinCorreos, ciVerde, commitDeMensaje, elegirMigracion, evaluarHumo, leerArgumentos, mensajeDeDespliegue, migracionesPendientes, resumenPruebas, sqlSinComentarios, versionDeSalida } from "../desplegar.mjs";

const ARCHIVOS = ["migracion-107-apartado-whatsapp.sql", "migracion-108-cobros-point.sql", "migracion-108-cep-pagos-reportados.sql", "migracion-120-rastro.sql"];

test("argumentos: el destino es obligatorio y no hay uno por omisión", () => {
  assert.throws(() => leerArgumentos([]), /Falta el destino/);
  assert.throws(() => leerArgumentos(["--ensayo"]), /Falta el destino/);
  assert.throws(() => leerArgumentos(["staging"]), /Destino desconocido/);
  assert.throws(() => leerArgumentos(["sandbox", "prod"]), /Solo un destino/);
  assert.equal(leerArgumentos(["producción"]).destino, "prod");
  assert.equal(leerArgumentos(["--ayuda"]).ayuda, true);
});

test("argumentos: migraciones repetidas, con comas o con signo igual", () => {
  const o = leerArgumentos(["sandbox", "--migracion", "120,121", "--migracion=108-cobros-point", "--ensayo"]);
  assert.deepEqual(o.migraciones, ["120", "121", "108-cobros-point"]);
  assert.equal(o.ensayo, true);
  assert.equal(leerArgumentos(["prod", "--desde", "ec7f604"]).desde, "ec7f604");
  assert.throws(() => leerArgumentos(["prod", "--migracion"]), /necesita un valor/);
  assert.throws(() => leerArgumentos(["prod", "--migracion", "--ensayo"]), /necesita un valor/);
});

test("argumentos: lo que no aplica al destino se rechaza antes de tocar nada", () => {
  assert.throws(() => leerArgumentos(["sandbox", "--asistente"]), /solo aplica a prod/);
  assert.throws(() => leerArgumentos(["prod", "--sin-pruebas"]), /solo aplica a sandbox/);
  assert.throws(() => leerArgumentos(["prod", "--migracion", "120", "--migraciones-aplicadas"]), /no las dos/);
  assert.throws(() => leerArgumentos(["prod", "--forzar"]), /No conozco la opción/);
  assert.equal(leerArgumentos(["sandbox", "--sin-pruebas"]).pruebas, "no");
  assert.equal(leerArgumentos(["prod", "--pruebas-locales", "--asistente"]).pruebas, "local");
});

test("migración por número o por nombre; un número repetido no se adivina", () => {
  assert.equal(elegirMigracion("107", ARCHIVOS), "migracion-107-apartado-whatsapp.sql");
  assert.equal(elegirMigracion("0107", ARCHIVOS), "migracion-107-apartado-whatsapp.sql");
  assert.equal(elegirMigracion("108-cobros-point", ARCHIVOS), "migracion-108-cobros-point.sql");
  assert.equal(elegirMigracion("migracion-120-rastro.sql", ARCHIVOS), "migracion-120-rastro.sql");
  assert.throws(() => elegirMigracion("108", ARCHIVOS), /Hay 2 migraciones con el número 108.*--migracion 108-cobros-point/);
  assert.throws(() => elegirMigracion("999", ARCHIVOS), /No existe/);
  assert.throws(() => elegirMigracion("12", ARCHIVOS), /No existe/);
});

test("migraciones nuevas del commit que nadie pidió", () => {
  const agregados = ["migracion-120-rastro.sql", "app/migracion-121-llegada.sql", "src/otra.ts"];
  assert.deepEqual(migracionesPendientes(agregados, []), ["migracion-120-rastro.sql", "migracion-121-llegada.sql"]);
  assert.deepEqual(migracionesPendientes(agregados, ["migracion-120-rastro.sql"]), ["migracion-121-llegada.sql"]);
  assert.deepEqual(migracionesPendientes(agregados, ["migracion-121-llegada.sql", "migracion-120-rastro.sql"]), []);
  assert.deepEqual(migracionesPendientes([], ["migracion-120-rastro.sql"]), []);
});

test("el mensaje del despliegue lleva el commit y el siguiente despliegue lo lee", () => {
  const sha = "ec7f6041234567890abcdef1234567890abcdef1";
  const mensaje = mensajeDeDespliegue("main", sha, "Merge pull request #1162");
  assert.equal(mensaje, "main ec7f604: Merge pull request #1162");
  assert.equal(commitDeMensaje(mensaje), "ec7f604");
  assert.equal(commitDeMensaje(mensajeDeDespliegue("sandbox/1161-combo", sha, "x".repeat(300))), "ec7f604");
  assert.ok(mensajeDeDespliegue("main", sha, "x".repeat(300)).length <= 140);
  // Despliegues anteriores al script: sin mensaje, o con uno que no empieza por «rama commit:».
  assert.equal(commitDeMensaje(""), null);
  assert.equal(commitDeMensaje(undefined), null);
  assert.equal(commitDeMensaje("Auditoria #1161 final: arreglos (#1175)"), null);
  assert.equal(commitDeMensaje("sandbox: #1150 9e90f01 + mayoreo"), null);
});

test("la versión nueva sale de lo que imprime wrangler deploy", () => {
  const salida = "Uploaded el-dolaron (8.42 sec)\nDeployed el-dolaron triggers (1.20 sec)\n  escaner.viste.com.mx (custom domain)\nCurrent Version ID: 5feb17d3-9bfb-4129-bac8-b3054cb981b6\n";
  assert.equal(versionDeSalida(salida), "5feb17d3-9bfb-4129-bac8-b3054cb981b6");
  assert.equal(versionDeSalida("--dry-run: exiting now."), null);
  assert.equal(versionDeSalida(""), null);
});

test("la migración se manda sin renglones de comentario y con su SQL intacto", () => {
  const sql = "-- Encabezado\n--   npx wrangler d1 execute ...\ncreate table if not exists t (\n  a text, -- se queda\n  b integer\n);\n\n  -- otro\ncreate index i on t (a);\n";
  assert.equal(sqlSinComentarios(sql), "create table if not exists t (\n  a text, -- se queda\n  b integer\n);\n\ncreate index i on t (a);\n");
  assert.equal(sqlSinComentarios("-- solo\r\nselect 1;\r\n"), "select 1;\n");
});

test("resumen de node --test en sus dos formatos", () => {
  assert.equal(resumenPruebas("ℹ tests 3233\nℹ suites 0\nℹ pass 3233\nℹ fail 0\n"), "3233/3233");
  assert.equal(resumenPruebas("# tests 12\n# pass 10\n# fail 2\n"), "10/12");
  assert.equal(resumenPruebas("Error: no arrancó"), null);
});

test("humo: estado exacto y, detrás de Access, que redirija a Access", () => {
  const publico = { nombre: "catálogo público", url: "https://x/api/catalogo", estado: 200 };
  assert.equal(evaluarHumo(publico, { estado: 200, ubicacion: null }), null);
  assert.match(evaluarHumo(publico, { estado: 500, ubicacion: null }) ?? "", /esperaba 200, llegó 500/);
  assert.match(evaluarHumo(publico, { error: "ETIMEDOUT" }) ?? "", /sin respuesta \(ETIMEDOUT\)/);
  const equipo = DESTINOS.prod.humo.find((c: { ubicacion?: RegExp }) => c.ubicacion);
  assert.equal(evaluarHumo(equipo, { estado: 302, ubicacion: "https://yellow-term-7d99.cloudflareaccess.com/cdn-cgi/access/login/escaner.viste.com.mx" }), null);
  // Un 302 a otro lado no demuestra que Access siga puesto; un 200 significa que se abrió.
  assert.match(evaluarHumo(equipo, { estado: 302, ubicacion: "https://otro.example/" }) ?? "", /redirige a otro lado/);
  assert.match(evaluarHumo(equipo, { estado: 200, ubicacion: null }) ?? "", /esperaba 302, llegó 200/);
});

test("cada destino apunta a sus propios hosts y base", () => {
  assert.equal(DESTINOS.prod.config, null);
  assert.equal(DESTINOS.prod.d1, "el-dolaron");
  assert.equal(DESTINOS.sandbox.config, "wrangler.sandbox.jsonc");
  assert.equal(DESTINOS.sandbox.d1, "el-dolaron-sandbox");
  for (const c of DESTINOS.sandbox.humo) assert.match(c.url, /^https:\/\/sandbox\./);
  for (const c of DESTINOS.prod.humo) assert.doesNotMatch(c.url, /sandbox/);
  for (const c of ASISTENTE.humo) assert.match(c.url, /^https:\/\/whatsapp\.eldolaron\.com\//);
});

test("el CI cuenta si los checks de validación corrieron y terminaron bien; los demás no opinan", () => {
  const bien = [{ name: "validate-assets", status: "completed", conclusion: "success" }, { name: "app", status: "completed", conclusion: "success" }];
  assert.equal(ciVerde(bien), true);
  assert.equal(ciVerde([bien[0]]), false);
  assert.equal(ciVerde([bien[1]]), false);
  assert.equal(ciVerde([bien[0], { name: "app", status: "in_progress", conclusion: null }]), false);
  assert.equal(ciVerde([bien[0], { name: "app", status: "completed", conclusion: "failure" }]), false);
  assert.equal(ciVerde([bien[0], { name: "app", status: "completed", conclusion: "skipped" }]), false);
  // Push y pull_request dejan dos corridas con el mismo nombre: basta una mala.
  assert.equal(ciVerde([...bien, { name: "app", status: "completed", conclusion: "failure" }]), false);
  // Desde deploy-app.yml el propio despliegue es un check en curso del mismo commit; el del sitio puede haber fallado.
  assert.equal(ciVerde([...bien, { name: "desplegar (prod)", status: "in_progress", conclusion: null }, { name: "deploy", status: "completed", conclusion: "failure" }]), true);
  assert.equal(ciVerde([]), false);
  assert.equal(ciVerde(undefined), false);
});

test("lo que se imprime no lleva direcciones de correo", () => {
  assert.equal(sinCorreos("You are logged in with an API Token, associated with the email alguien.x+y@ejemplo.com.mx."), "You are logged in with an API Token, associated with the email ‹correo›.");
  assert.equal(sinCorreos("✓ App: el-dolaron 4933bc24 → 786bfc91 · humo 3/3"), "✓ App: el-dolaron 4933bc24 → 786bfc91 · humo 3/3");
  assert.equal(sinCorreos("npx wrangler@4 deploy"), "npx wrangler@4 deploy");
  assert.equal(sinCorreos(undefined), "");
});
