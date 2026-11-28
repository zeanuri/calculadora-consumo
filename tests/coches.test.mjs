// Pruebas de tools/coches.mjs (Open EV Data → datos/coches.json): la fuente de la batería y la carga aproximadas del cruce de tools/matriculaciones.mjs. Sin red.
// La lista de la ficha («Mi coche») y su búsqueda se prueban en tests/vehiculos.test.mjs y tests/matriculaciones.test.mjs.
//   node --test tests/coches.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, existsSync, statSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { writeFileSync } from "node:fs";
import { filaCoche, procesarCoches, textoCoches, informeCoches, comprobarDescarga, ATRIBUCION, POTENCIA_MIN_KW, MIN_COCHES } from "../tools/coches.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = join(aqui, "..");
const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));

// ------------------------------------------------------------------------------------------------ muestra de Open EV Data

const ev = (brand, model, variant, release_year, usable_battery_size, consumo, max_power, extra = {}) => ({
  id: `${brand}-${model}-${variant}-${release_year}`, brand, model, vehicle_type: "car", variant, release_year, usable_battery_size,
  energy_consumption: { average_consumption: consumo }, dc_charger: max_power === undefined ? undefined : { max_power }, ...extra,
});
const MUESTRA = {
  meta: { updated_at: "2025-04-12T15:03:50.025Z", overall_count: 99 },
  data: [
    ev("Tesla", "Model 3", "LR", 2021, 76, 16.1, 250),                                    // potencia real
    ev("Tesla", "Model 3", "LR", 2021, 76, 16.1, 250),                                    // duplicado exacto
    ev("Renault", "Zoe", "R110", 2019, 41, 16.4, 41),                                     // potencia = batería: relleno
    ev("Renault", "Zoe", "Q90", 2017, 41, 16.7, 11),                                      // menor de 20 kW
    ev("Renault", "Zoe", "R90", 2017, 41, 16.1, undefined),                               // sin potencia
    ev("Tesla", "Model 3", "LR", 2020, 74, 16.1, 20),                                     // 20 kW exactos: vale
    ev("Toyota", "Proace Verso M", "50 kWh", 2021, 46.3, 25, 100),
    ev("Toyota", "proace verso m", "50 kwh", 2021, 46.3, 25, 46.3),                       // todo en minúsculas y existe la de mayúsculas: se quita
    ev("Toyota", "verso l", "50kwh", 2021, 46.3, 25.7, 46.3),                             // en minúsculas sin equivalente: se queda tal cual
    ev("  Tesla ", "Model   Y", " Long Range  AWD ", 2024, 75, 14, 250),                  // espacios
    ev("Hyundai", "Ioniq 5", "", 2023, 77, 17.5, 233),                                    // sin versión
    ev("Toyota", "C-HR+", "Electric 250", 2025, 77, 17, 150),                             // lo cubre la lista propia
    ev("Toyota", "C-HR+", "Premiere", 2025, 77, 17.2, 150),
    ev("Seat", "Sin batería", "x", 2020, 0, 15, 50),                                      // sin batería: fuera
    { ...ev("Ducati", "Moto", "", 2022, 5, 5, 3), vehicle_type: "motorbike" },
    { ...ev("Citroën", "Ami", "", 2021, 5.5, 6, undefined), vehicle_type: "microcar" },
  ],
};
const PROPIOS = [{ marca: "Toyota", modelo: "C-HR+", version: "Electric 250", bateriaKwh: 72, consumo: 16.9, cargaMaxKw: 150, fuente: "EV Database", fecha: "2026-11-28" }];

test("filtro de la potencia: falta, igual a la batería (relleno) y menor de 20 kW son null; 20 kW vale", () => {
  assert.equal(POTENCIA_MIN_KW, 20);
  assert.equal(filaCoche(MUESTRA.data[0]).fila.cargaMaxKw, 250);
  const relleno = filaCoche(MUESTRA.data[2]);
  assert.equal(relleno.fila.cargaMaxKw, null);
  assert.match(relleno.sinCarga, /igual a la batería/);
  assert.equal(filaCoche(MUESTRA.data[3]).fila.cargaMaxKw, null);
  assert.match(filaCoche(MUESTRA.data[3]).sinCarga, /menor de 20/);
  assert.equal(filaCoche(MUESTRA.data[4]).fila.cargaMaxKw, null);
  assert.equal(filaCoche(MUESTRA.data[4]).sinCarga, "falta");
  assert.equal(filaCoche(MUESTRA.data[5]).fila.cargaMaxKw, 20);
  // solo vehicle_type = car; sin batería, fuera
  assert.equal(filaCoche(MUESTRA.data[14]).motivo, "no es un coche");
  assert.equal(filaCoche(MUESTRA.data[15]).motivo, "no es un coche");
  assert.equal(filaCoche(MUESTRA.data[13]).motivo, "sin batería útil");
  // los campos son los cortos del contrato
  assert.deepEqual(filaCoche(MUESTRA.data[0]).fila, { marca: "Tesla", modelo: "Model 3", version: "LR", anio: 2021, bateriaKwh: 76, consumo: 16.1, cargaMaxKw: 250 });
});

test("procesar: duplicados exactos, espacios, minúsculas con equivalente en mayúsculas, lista propia y recuento de lo descartado", () => {
  const r = procesarCoches(MUESTRA, { propios: PROPIOS });
  assert.equal(r.leidos, 16);
  assert.equal(r.descartes["no es un coche"], 2);
  assert.equal(r.descartes["sin batería útil"], 1);
  assert.equal(r.descartes["duplicado exacto"], 1);
  assert.equal(r.descartes["minúsculas con equivalente en mayúsculas"], 1);
  assert.equal(r.descartes["cubierto por la lista propia"], 1);
  const nombres = r.filas.map((f) => `${f.marca}|${f.modelo}|${f.version}|${f.anio}`);
  // el duplicado y la de minúsculas con pareja no están; la de minúsculas sin pareja, sí, tal como viene
  assert.equal(nombres.filter((n) => n === "Tesla|Model 3|LR|2021").length, 1);
  assert.ok(!nombres.includes("Toyota|proace verso m|50 kwh|2021"));
  assert.ok(nombres.includes("Toyota|Proace Verso M|50 kWh|2021"));
  assert.ok(nombres.includes("Toyota|verso l|50kwh|2021"));
  assert.equal(r.minusculasSinPareja, 1);
  // espacios normalizados
  assert.ok(nombres.includes("Tesla|Model Y|Long Range AWD|2024"));
  // la lista propia manda: el C-HR+ Electric 250 de Open EV Data no se copia; la otra versión sí
  assert.ok(!nombres.includes("Toyota|C-HR+|Electric 250|2025"));
  assert.ok(nombres.includes("Toyota|C-HR+|Premiere|2025"));
  // sin lista propia, se copia
  assert.ok(procesarCoches(MUESTRA).filas.some((f) => f.version === "Electric 250"));
  // cuántas quedan sin potencia real y por qué
  assert.deepEqual(r.sinCarga, { "igual a la batería (relleno)": 2, "menor de 20 kW": 1, falta: 1 });
  // orden: marca, modelo, versión, año
  assert.deepEqual(r.filas.map((f) => f.marca), [...r.filas.map((f) => f.marca)].sort((a, b) => a.localeCompare(b, "es")));
  assert.throws(() => procesarCoches({ nada: 1 }), /Open EV Data/);
});

test("informe y fichero: totales, versiones por año, sin potencia real y descartadas por motivo; coches.json es JSON, una fila por línea y con la atribución", () => {
  const r = procesarCoches(MUESTRA, { propios: PROPIOS });
  const meta = { url: "https://ejemplo.test/ev-data.json", publicado: MUESTRA.meta.updated_at, atribucion: ATRIBUCION };
  const informe = informeCoches({ r, meta, propios: PROPIOS, hoy: "2026-11-28" });
  for (const t of ["Informe de datos/coches.json · 2026-11-28", "Vehículos en la fuente: 16", `Versiones de coche guardadas: ${r.filas.length}`, "Versiones por año",
    "  2021: ", "  2024: 1", "Sin potencia real (cargaMaxKw = null): 4", "igual a la batería (relleno): 2", "menor de 20 kW: 1", "falta: 1",
    "no es un coche: 2", "duplicado exacto: 1", "minúsculas con equivalente en mayúsculas: 1", "cubierto por la lista propia: 1", ATRIBUCION, "node tools/coches.mjs"]) {
    assert.ok(informe.includes(t), t);
  }
  const texto = textoCoches({ fuente: "Open EV Data", atribucion: ATRIBUCION }, r.filas);
  const j = JSON.parse(texto);
  assert.equal(j.coches.length, r.filas.length);
  assert.equal(j.atribucion, ATRIBUCION);
  assert.equal(texto.split("\n").filter((l) => l.startsWith('  {"marca"')).length, r.filas.length);
  // descarga rota
  assert.equal(MIN_COCHES, 500);
  assert.equal(comprobarDescarga({ filas: r.filas }).length, 1);
  assert.equal(comprobarDescarga({ filas: new Array(1000), previo: 1000 }).length, 0);
  assert.equal(comprobarDescarga({ filas: new Array(850), previo: 1000 }).length, 1);
});

test("la herramienta: --ayuda, y con --fichero y --datos escribe coches.json y el informe (con --forzar, porque la muestra es pequeña)", () => {
  const ayuda = execFileSync(process.execPath, [join(raiz, "tools", "coches.mjs"), "--ayuda"], { encoding: "utf8" });
  for (const x of ["--fichero", "--datos", "--forzar", "datos/coches.json", "coches_propios.json", "Open EV Data"]) assert.ok(ayuda.includes(x), x);
  const dir = mkdtempSync(join(tmpdir(), "coches-"));
  const fichero = join(dir, "ev-data.json");
  writeFileSync(fichero, JSON.stringify(MUESTRA));
  writeFileSync(join(dir, "coches_propios.json"), JSON.stringify({ coches: PROPIOS }));
  const sin = spawnSync(process.execPath, [join(raiz, "tools", "coches.mjs"), "--fichero", fichero, "--datos", dir], { encoding: "utf8" });
  assert.equal(sin.status, 1, "una muestra pequeña parece una descarga rota");
  assert.ok(!existsSync(join(dir, "coches.json")), "no escribe nada");
  const con = spawnSync(process.execPath, [join(raiz, "tools", "coches.mjs"), "--fichero", fichero, "--datos", dir, "--forzar"], { encoding: "utf8" });
  assert.equal(con.status, 0, con.stderr);
  const j = JSON.parse(readFileSync(join(dir, "coches.json"), "utf8"));
  assert.equal(j.coches.length, procesarCoches(MUESTRA, { propios: PROPIOS }).filas.length);
  assert.ok(readFileSync(join(dir, "coches_informe.txt"), "utf8").includes("Versiones por año"));
  assert.ok(readFileSync(join(dir, "coches_propios.json"), "utf8").includes("C-HR+"), "no toca la lista propia");
  assert.equal(spawnSync(process.execPath, [join(raiz, "tools", "coches.mjs"), "--no-existe"], { encoding: "utf8" }).status, 1);
});

test("datos/coches.json real: campos cortos, sin potencias de relleno ni menores de 20 kW, atribución, ordenado y de menos de 300 KB", () => {
  const ruta = join(raiz, "datos", "coches.json");
  assert.ok(statSync(ruta).size < 300 * 1024, `${statSync(ruta).size} bytes`);
  const j = leer("datos/coches.json");
  assert.equal(j.atribucion, ATRIBUCION);
  assert.equal(ATRIBUCION, "Open EV Data (https://github.com/KilowattApp/open-ev-data)");
  assert.ok(j.coches.length > 1000);
  for (const c of j.coches) {
    assert.deepEqual(Object.keys(c), ["marca", "modelo", "version", "anio", "bateriaKwh", "consumo", "cargaMaxKw"]);
    assert.ok(c.bateriaKwh > 0 && c.consumo > 0 && c.marca && c.modelo);
    if (c.cargaMaxKw !== null) assert.ok(c.cargaMaxKw >= 20 && c.cargaMaxKw !== c.bateriaKwh, `${c.marca} ${c.modelo}`);
  }
  assert.ok(j.coches.some((c) => c.cargaMaxKw === null), "hay versiones sin potencia real");
  const informe = readFileSync(join(raiz, "datos", "coches_informe.txt"), "utf8");
  assert.ok(informe.includes(`Versiones de coche guardadas: ${new Intl.NumberFormat("es-ES").format(j.coches.length)}`));
});
