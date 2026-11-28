// Pruebas de tools/matriculaciones.mjs (DGT, microdatos mensuales de matriculaciones → datos/vehiculos_es.json). Sin red y con datos sintéticos de ancho fijo
// hechos según el diseño de registro de la DGT (los anchos de abajo son los del documento «Interfaz de envío de datos (Matriculaciones)»), sin copiar datos reales.
//   node --test tests/matriculaciones.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, statSync } from "node:fs";
import { deflateRawSync, crc32 } from "node:zlib";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  ANCHOS, NOMBRES, POS, leerFila, entradasZip, flujoEntrada, lineas, mesesEntre, parseMes, urlMes, nombreZip, cacheDefecto, bajarMes, modeloBonito, marcaBonita, sinMarcaRepetida,
  redondeaAutonomia, nuevoAcumulador, acumular, finalizarGrupos, aplicarPropios, modeloAproximado, cruzarConOpenEv, cruzarGrupos, medirCocientes, filaPublica, textoVehiculos,
  idsRepetidos, comprobarLectura, MIN_MATRICULACIONES, ATRIBUCION, BANDA_COCIENTE, POTENCIA_MIN_KW, filtrarWltp, AUTONOMIA_MIN_WLTP_KM,
} from "../tools/matriculaciones.mjs";
import { idGrupo } from "../js/coches.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = join(aqui, "..");
const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));

// ------------------------------------------------------------------------------------------------ el diseño de registro, escrito aparte (anchos del documento de la DGT)

// campo → ancho, en el orden del documento (campos 1 a 55)
const DISENO = [
  ["fec_matricula", 8], ["clase", 1], ["fec_tramitacion", 8], ["marca", 30], ["modelo", 22], ["procedencia", 1], ["bastidor", 21], ["cod_tipo", 2], ["propulsion", 1], ["cilindrada", 5],
  ["cvf", 6], ["tara", 6], ["peso_max", 6], ["plazas", 3], ["precinto", 2], ["embargo", 2], ["transmisiones", 2], ["titulares", 2], ["localidad", 24], ["prov_veh", 2],
  ["prov_mat", 2], ["clave_tramite", 1], ["fec_tramite", 8], ["cp", 5], ["fec_prim", 8], ["nuevo_usado", 1], ["persona", 1], ["codigo_itv", 9], ["servicio", 3], ["ine", 5],
  ["municipio", 30], ["kw", 7], ["plazas_max", 3], ["co2", 5], ["renting", 1], ["tutela", 1], ["posesion", 1], ["baja_def", 1], ["baja_temp", 1], ["sustraccion", 1],
  ["baja_telematica", 11], ["tipo_itv", 25], ["variante_itv", 25], ["version_itv", 35], ["fabricante", 70], ["masa_om", 6], ["masa_max", 6], ["cat_homologacion", 4], ["carroceria", 4],
  ["plazas_pie", 3], ["euro", 8], ["consumo", 4], ["clasificacion", 4], ["cat_electrica", 4], ["autonomia", 6],
];
const COLA = " ".repeat(120); // el resto de campos (56 a 69) que no se usan

/** Una línea del fichero mensual con los campos dados (el resto, en blanco), a los anchos del documento. */
function fila(c) {
  const d = {
    fec_matricula: "01092026", clase: "0", marca: "TOYOTA", modelo: "TOYOTA C-HR", cod_tipo: "40", propulsion: "2", nuevo_usado: "N", kw: "167.00",
    variante_itv: "XEKM10(W)", version_itv: "XEKM10L-TWDMLW(1A)", consumo: "134", cat_electrica: "BEV", autonomia: "060600", ...c,
  };
  return DISENO.map(([n, w]) => String(d[n] ?? "").padEnd(w).slice(0, w)).join("") + COLA;
}

test("el diseño de registro: los anchos y las posiciones de la herramienta son los del documento de la DGT", () => {
  assert.deepEqual(NOMBRES, DISENO.map(([n]) => n));
  assert.deepEqual(ANCHOS, DISENO.map(([, w]) => w));
  let p = 0;
  for (const [n, w] of DISENO) { assert.deepEqual(POS[n], [p, p + w], n); p += w; }
  // posiciones que se pueden contar a mano: marca en 17, modelo en 47, kW (campo 32) en 270, categoría eléctrica (campo 54) en 531
  assert.equal(POS.marca[0], 17);
  assert.equal(POS.modelo[0], 47);
  assert.equal(POS.cat_electrica[0], DISENO.slice(0, 53).reduce((s, [, w]) => s + w, 0));
});

// ------------------------------------------------------------------------------------------------ lectura de una línea

test("leerFila: un turismo eléctrico de batería nuevo da año, marca, modelo, kW, consumo y autonomía (centésimas de km)", () => {
  const r = leerFila(fila({}));
  assert.deepEqual({ ...r, variante: undefined, version: undefined }, { anio: 2026, marca: "TOYOTA", modelo: "TOYOTA C-HR", kw: 167, consumo: 134, autonomia: 606, tipo: "", variante: undefined, version: undefined });
  assert.equal(r.variante, "XEKM10(W)");
  assert.equal(r.version, "XEKM10L-TWDMLW(1A)");
  assert.equal(leerFila(fila({ autonomia: "050100", fec_matricula: "15032024" })).autonomia, 501);
  assert.equal(leerFila(fila({ fec_matricula: "15032024" })).anio, 2024);
  assert.equal(leerFila(fila({ kw: "  35.90" })).kw, 35.9);
});

test("leerFila: el filtro es BEV + turismo (40) + nuevo; lo demás da su motivo", () => {
  for (const cat of ["PHEV", "REEV", "HEV", "FCEV", ""]) assert.equal(leerFila(fila({ cat_electrica: cat })).motivo, "no BEV", cat || "vacía");
  assert.equal(leerFila(fila({ propulsion: "0", cat_electrica: "" })).motivo, "no BEV");
  // COD_PROPULSION = 2 no basta: lo que decide es la categoría (un REEV también viene con 2)
  assert.equal(leerFila(fila({ propulsion: "2", cat_electrica: "REEV" })).motivo, "no BEV");
  for (const tipo of ["50", "20", "0G", "90", "92", "1D"]) assert.equal(leerFila(fila({ cod_tipo: tipo })).motivo, "no turismo", tipo);
  assert.equal(leerFila(fila({ nuevo_usado: "U" })).motivo, "usado");
  assert.equal(leerFila("demasiado corta").motivo, "corta");
});

test("leerFila: potencias de 0 o menores de 15 kW y sin potencia son motivos aparte; sin autonomía o sin consumo, null", () => {
  assert.equal(POTENCIA_MIN_KW, 15);
  assert.equal(leerFila(fila({ kw: "  0.00" })).motivo, "potencia anómala");
  assert.equal(leerFila(fila({ kw: " 14.90" })).motivo, "potencia anómala");
  assert.equal(leerFila(fila({ kw: " 15.00" })).kw, 15);
  assert.equal(leerFila(fila({ kw: "*******" })).motivo, "sin potencia");
  assert.equal(leerFila(fila({ autonomia: "000000" })).autonomia, null);
  assert.equal(leerFila(fila({ autonomia: "" })).autonomia, null);
  assert.equal(leerFila(fila({ consumo: "" })).consumo, null);
  assert.equal(leerFila(fila({ consumo: "0" })).consumo, null);
});

// ------------------------------------------------------------------------------------------------ zip y streaming

function crearZip(ruta, nombre, contenido, { metodo = 8 } = {}) {
  const datos = Buffer.from(contenido, "latin1");
  const comp = metodo === 8 ? deflateRawSync(datos) : datos;
  const n = Buffer.from(nombre, "latin1");
  const loc = Buffer.alloc(30);
  loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(metodo, 8); loc.writeUInt32LE(crc32(datos), 14);
  loc.writeUInt32LE(comp.length, 18); loc.writeUInt32LE(datos.length, 22); loc.writeUInt16LE(n.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(metodo, 10); cen.writeUInt32LE(crc32(datos), 16);
  cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(datos.length, 24); cen.writeUInt16LE(n.length, 28); cen.writeUInt32LE(0, 42);
  const cuerpo = Buffer.concat([loc, n, comp]);
  const dir = Buffer.concat([cen, n]);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(1, 8); fin.writeUInt16LE(1, 10); fin.writeUInt32LE(dir.length, 12); fin.writeUInt32LE(cuerpo.length, 16);
  writeFileSync(ruta, Buffer.concat([cuerpo, dir, fin]));
}
const tmp = () => mkdtempSync(join(tmpdir(), "matri-"));
const juntar = (filas, fin = "\r\n") => filas.join(fin) + fin;
const leerTodo = async (ruta) => { const e = entradasZip(ruta).find((x) => /\.txt$/.test(x.nombre)); const out = []; for await (const l of lineas(flujoEntrada(ruta, e))) out.push(l); return out; };

test("el zip: se lee el directorio central y las líneas salen (con CRLF, en latin1, partidas por trozos) con zlib, sin dependencias", async () => {
  const dir = tmp();
  const filas = [fila({ modelo: "CITROËN Ë-C3" }), fila({ modelo: "OTRO" }), fila({ modelo: "ÑU" })];
  const cabecera = "Vehículos matriculados. Letras de la serie de la última matrícula asignada: NTB";
  for (const metodo of [8, 0]) {
    const ruta = join(dir, `z${metodo}.zip`);
    crearZip(ruta, "export_mensual_mat_202609.txt", juntar([cabecera, ...filas]), { metodo });
    const e = entradasZip(ruta);
    assert.equal(e.length, 1);
    assert.equal(e[0].nombre, "export_mensual_mat_202609.txt");
    assert.equal(e[0].metodo, metodo);
    const l = await leerTodo(ruta);
    assert.equal(l.length, 4);
    assert.equal(l[0], cabecera);
    assert.deepEqual(l.slice(1), filas);
    assert.equal(leerFila(l[1]).modelo, "CITROËN Ë-C3", "latin1");
  }
  // un fichero que no es un zip
  writeFileSync(join(dir, "no.zip"), "esto no es un zip");
  assert.throws(() => entradasZip(join(dir, "no.zip")), /no es un zip/);
  // sin salto de línea al final
  crearZip(join(dir, "s.zip"), "a.txt", filas.join("\n"));
  assert.equal((await leerTodo(join(dir, "s.zip"))).length, 3);
});

test("meses: 2020-01 a 2026-11 son 83; la URL y el nombre son los de la DGT; la caché por defecto cuelga de LOCALAPPDATA y fuera del repo", () => {
  assert.equal(mesesEntre("2020-01", "2026-11").length, 83);
  assert.deepEqual(mesesEntre("2020-11", "2021-02"), [[2020, 11], [2020, 12], [2021, 1], [2021, 2]]);
  assert.deepEqual(parseMes("2022-05"), [2022, 5]);
  assert.throws(() => parseMes("2022-13"), /Mes no válido/);
  assert.throws(() => parseMes("22-05"), /Mes no válido/);
  assert.equal(nombreZip(2022, 5), "export_mensual_mat_202205.zip");
  assert.equal(urlMes(2026, 9), "https://www.dgt.es/microdatos/salida/2026/9/vehiculos/matriculaciones/export_mensual_mat_202609.zip");
  assert.equal(urlMes(2025, 10), "https://www.dgt.es/microdatos/salida/2025/10/vehiculos/matriculaciones/export_mensual_mat_202510.zip");
  assert.ok(cacheDefecto().includes("calculadora-consumo"));
  assert.ok(!cacheDefecto().startsWith(raiz), "la caché de zips no va en el repo");
});

test("bajarMes: 404 es «404» (no para nada), un zip válido se guarda con .tmp + renombrado, y lo que no es un zip o falla la red da error", async () => {
  const dir = tmp();
  const zip = join(dir, "origen.zip");
  crearZip(zip, "x.txt", fila({}));
  const bytes = readFileSync(zip);
  const resp = (status, cuerpo) => async () => new Response(cuerpo, { status });
  assert.equal(await bajarMes(2022, 5, dir, { fetchFn: resp(404, "no existe") }), "404");
  assert.ok(!existsSync(join(dir, nombreZip(2022, 5))));
  assert.equal(await bajarMes(2026, 9, dir, { fetchFn: resp(200, bytes) }), "ok");
  assert.ok(existsSync(join(dir, nombreZip(2026, 9))));
  assert.ok(!existsSync(join(dir, `${nombreZip(2026, 9)}.tmp`)));
  assert.match(await bajarMes(2026, 8, dir, { fetchFn: resp(200, "<html>no es un zip</html>") }), /^error: el fichero bajado no es un zip/);
  assert.ok(!existsSync(join(dir, nombreZip(2026, 8))) && !existsSync(join(dir, `${nombreZip(2026, 8)}.tmp`)));
  assert.match(await bajarMes(2026, 7, dir, { fetchFn: resp(500, "x") }), /^error: HTTP 500/);
  assert.match(await bajarMes(2026, 6, dir, { fetchFn: async () => { throw new Error("sin red"); } }), /^error: sin red/);
});

// ------------------------------------------------------------------------------------------------ limpieza del modelo

test("modelo y marca para mostrar: «MODEL Y» → «Model Y»; con cifras o puntos (BZ4X, EV3, ID.4), tal cual; lo que ya trae minúsculas, como viene", () => {
  assert.equal(modeloBonito("MODEL Y"), "Model Y");
  assert.equal(modeloBonito("  MODEL   3 "), "Model 3");
  assert.equal(modeloBonito("BZ4X"), "BZ4X");
  assert.equal(modeloBonito("EV3"), "EV3");
  assert.equal(modeloBonito("ID.4 PRO 210KW"), "ID.4 Pro 210KW");
  assert.equal(modeloBonito("IX1 EDRIVE20"), "IX1 EDRIVE20");
  assert.equal(modeloBonito("COOPER SE"), "Cooper SE");
  assert.equal(modeloBonito("DOLPHIN SURF"), "Dolphin Surf");
  assert.equal(modeloBonito("C-HR"), "C-HR");
  assert.equal(modeloBonito("TWINGO E-TECH ELECTRIC"), "Twingo E-Tech Electric");
  assert.equal(modeloBonito("KONA, KAUAI"), "Kona, Kauai");
  assert.equal(modeloBonito("N208 5P ALLURE ELÉCTRI"), "N208 5P Allure Eléctri");
  assert.equal(modeloBonito("Mii electric"), "Mii electric");
  assert.equal(marcaBonita("TOYOTA"), "Toyota");
  assert.equal(marcaBonita("KIA"), "Kia");
  assert.equal(marcaBonita("BMW"), "BMW");
  assert.equal(marcaBonita("MG"), "MG");
  assert.equal(marcaBonita("MERCEDES-BENZ"), "Mercedes-Benz");
  assert.equal(marcaBonita("ALFA ROMEO"), "Alfa Romeo");
});

test("la marca repetida al principio del modelo se quita («TOYOTA C-HR» → «C-HR»); si el modelo es solo la marca o no la repite, no", () => {
  assert.equal(sinMarcaRepetida("TOYOTA", "TOYOTA C-HR"), "C-HR");
  assert.equal(sinMarcaRepetida("BYD", "BYD DOLPHIN SURF"), "DOLPHIN SURF");
  assert.equal(sinMarcaRepetida("TOYOTA", "TOYOTA"), null);
  assert.equal(sinMarcaRepetida("TOYOTA", "PROACE CITY"), null);
  assert.equal(sinMarcaRepetida("MG", "MG4 ELECTRIC"), null, "MG4 no es «MG» + palabra");
  assert.equal(sinMarcaRepetida("TESLA", "MODEL 3"), null);
});

// ------------------------------------------------------------------------------------------------ agrupación

const rep = (n, c) => Array.from({ length: n }, () => fila(c));
function acumulado(filas) {
  const acc = nuevoAcumulador();
  for (const l of filas) acumular(acc, l);
  return acc;
}

test("agrupar: marca + modelo limpio + kW + autonomía a 5 km + consumo; los sufijos de revisión «(1A)»/«(1B)» y 606/607 km son el mismo grupo; el mínimo es 10", () => {
  assert.equal(MIN_MATRICULACIONES, 10);
  assert.equal(redondeaAutonomia(606), 605);
  assert.equal(redondeaAutonomia(607), 605);
  assert.equal(redondeaAutonomia(603), 605);
  assert.equal(redondeaAutonomia(502.4), 500);
  assert.equal(redondeaAutonomia(null), null);
  const acc = acumulado([
    ...rep(6, {}),                                                                    // 606 km, (1A)
    ...rep(4, { autonomia: "060700", version_itv: "XEKM10L-TWDMLW(1B)" }),           // 607 km, (1B): el mismo grupo
    ...rep(12, { variante_itv: "XEKM15(W)", version_itv: "XEKM15L-TWDHLW(1A)", consumo: "157", autonomia: "050100" }),
    ...rep(9, { modelo: "TOYOTA BZ4X", consumo: "139", autonomia: "057000" }),     // 9: no llega al mínimo
    ...rep(10, { fec_matricula: "10052025", marca: "TESLA", modelo: "MODEL Y", kw: " 220.00", consumo: "131", autonomia: "053500" }),
  ]);
  const fin = finalizarGrupos(acc);
  assert.equal(fin.totalGrupos, 4);
  assert.equal(fin.grupos.length, 3);
  assert.equal(fin.descartados, 1);
  assert.equal(fin.unidadesDescartadas, 9);
  const chr = fin.grupos.filter((g) => g.marca === "Toyota");
  assert.equal(chr.length, 2);
  assert.deepEqual(chr.map((g) => [g.modelo, g.kw, g.km, g.wh, g.n, g.anios]), [["C-HR", 167, 500, 157, 12, [2026]], ["C-HR", 167, 605, 134, 10, [2026]]]);
  const y = fin.grupos.find((g) => g.marca === "Tesla");
  assert.deepEqual([y.modelo, y.anios, y.n], ["Model Y", [2025], 10]);
  assert.equal(acc.prefijoMarca, 6 + 4 + 12 + 9);
  // la marca repetida del texto del modelo no cuenta como otro modelo: «TOYOTA C-HR» y «C-HR» son uno
  const mismo = finalizarGrupos(acumulado([...rep(5, {}), ...rep(5, { modelo: "C-HR" })]));
  assert.equal(mismo.grupos.length, 1);
  assert.equal(mismo.grupos[0].n, 10);
});

test("agrupar: dos consumos distintos (134 y 135 Wh/km) con los mismos kW y autonomía son dos grupos; años de matriculación en lista; sin autonomía o consumo, «x»", () => {
  const fin = finalizarGrupos(acumulado([
    ...rep(10, { fec_matricula: "01012023" }), ...rep(5, { fec_matricula: "01062025" }),
    ...rep(10, { consumo: "135", fec_matricula: "01062024" }),
    ...rep(10, { autonomia: "000000", consumo: "" }),
  ]));
  assert.equal(fin.grupos.length, 3);
  const por = Object.fromEntries(fin.grupos.map((g) => [`${g.km}|${g.wh}`, g]));
  assert.deepEqual(por["605|134"].anios, [2023, 2025]);
  assert.equal(por["605|134"].n, 15);
  assert.equal(por["605|135"].n, 10);
  assert.equal(por["null|null"].n, 10);
  const ids = fin.grupos.map((g) => idGrupo(g));
  assert.deepEqual(new Set(ids).size, 3);
  assert.ok(ids.includes("toyota-c-hr-167-x-x"));
  assert.deepEqual(idsRepetidos(fin.grupos), []);
  assert.deepEqual(idsRepetidos([fin.grupos[0], { ...fin.grupos[0] }]), [idGrupo(fin.grupos[0])]);
});

test("agrupar: «ID. BUZZ» e «ID.BUZZ» (y espacios de más) son el mismo modelo, así el id no se repite", () => {
  const fin = finalizarGrupos(acumulado([...rep(5, { marca: "VOLKSWAGEN", modelo: "ID. BUZZ PRO" }), ...rep(5, { marca: "VOLKSWAGEN", modelo: "ID.BUZZ  PRO" })]));
  assert.equal(fin.grupos.length, 1);
  assert.equal(fin.grupos[0].n, 10);
  assert.deepEqual(idsRepetidos(fin.grupos), []);
});

test("agrupar: usados, no turismos, no BEV, potencias anómalas y líneas cortas no entran en los grupos y se cuentan", () => {
  const acc = acumulado([
    ...rep(10, {}),
    ...rep(3, { nuevo_usado: "U" }), ...rep(4, { cod_tipo: "50" }), ...rep(5, { cat_electrica: "PHEV" }),
    ...rep(2, { kw: "  0.00" }), ...rep(1, { kw: " 10.00" }), ...rep(1, { kw: "*******" }), "corta",
  ]);
  assert.equal(acc.validos, 10);
  assert.equal(acc.filas, 10 + 3 + 4 + 5 + 2 + 1 + 1);
  assert.equal(acc.bev, 10 + 3 + 4 + 2 + 1 + 1);
  assert.equal(acc.turismos, 10 + 3 + 2 + 1 + 1);
  assert.equal(acc.nuevos, 10 + 2 + 1 + 1);
  assert.deepEqual(acc.descartes, { "sin potencia": 1, "potencia anómala": 3 });
  assert.equal(finalizarGrupos(acc).grupos.length, 1);
  assert.equal(acc.tipoItvLleno, 0);
});

// ------------------------------------------------------------------------------------------------ nombres propios

const PROPIOS = [
  { marca: "Toyota", modelo: "C-HR+", modeloDgt: "C-HR", kw: 167, autonomiaKm: 605, traccion: "4x2", version: "Electric 250 · 77 kWh · 4x2", bateriaKwh: 72, cargaMaxKw: 150, fuente: "Toyota España", fecha: "2026-11-28" },
  { marca: "Toyota", modelo: "C-HR+", modeloDgt: "C-HR", kw: 167, autonomiaKm: 500, traccion: "4x4", version: "Electric 350 AWD-i · 77 kWh · 4x4", bateriaKwh: 72, cargaMaxKw: 150, fuente: "Toyota España", fecha: "2026-11-28" },
];

test("acabados de la lista propia: pasan al grupo (sin repetidos ni vacíos) y a la fila pública; sin acabados, no hay campo", () => {
  const fin = finalizarGrupos(acumulado([...rep(10, {}), ...rep(10, { variante_itv: "XEKM15(W)", consumo: "157", autonomia: "050100" })]));
  aplicarPropios(fin.grupos, [{ ...PROPIOS[0], acabados: ["Advance", " Advance ", "", "Spirit"] }, PROPIOS[1]]);
  const e250 = fin.grupos.find((g) => g.km === 605), e350 = fin.grupos.find((g) => g.km === 500);
  assert.deepEqual(e250.acabados, ["Advance", "Spirit"]);
  assert.equal(e350.acabados, undefined);
  assert.deepEqual(filaPublica(e250).acabados, ["Advance", "Spirit"]);
  assert.ok(!("acabados" in filaPublica(e350)));
});

test("lista propia: se pega al grupo de la DGT (marca, modelo de la DGT, kW y autonomía), muestra «C-HR+» y manda con su nombre, batería, carga y tracción; una entrada sin grupo se avisa", () => {
  const fin = finalizarGrupos(acumulado([...rep(10, {}), ...rep(10, { variante_itv: "XEKM15(W)", consumo: "157", autonomia: "050100" }), ...rep(10, { modelo: "TOYOTA BZ4X", consumo: "139", autonomia: "057000" })]));
  const r = aplicarPropios(fin.grupos, [...PROPIOS, { marca: "Toyota", modelo: "Otro", kw: 100, autonomiaKm: 300, version: "x", bateriaKwh: 50 }]);
  assert.deepEqual(r.sinGrupo.map((p) => p.modelo), ["Otro"]);
  const chr = fin.grupos.filter((g) => g.modelo === "C-HR+");
  assert.equal(chr.length, 2);
  const e250 = chr.find((g) => g.km === 605);
  assert.deepEqual([e250.version, e250.bateriaKwh, e250.cargaMaxKw, e250.traccion, e250.origen, e250.fecha], ["Electric 250 · 77 kWh · 4x2", 72, 150, "4x2", "propio", "2026-11-28"]);
  assert.equal(chr.find((g) => g.km === 500).traccion, "4x4");
  assert.equal(idGrupo(e250), "toyota-c-hr-167-605-134", "el id sigue siendo el del grupo de la DGT");
  assert.ok(!fin.grupos.find((g) => g.modelo === "BZ4X").version, "el que no está en la lista propia, sin nombre comercial");
  // los datos reales traen las dos entradas del C-HR+ (el «Advance» y el «Spirit» solo en `acabados`, nunca en la versión) y las nueve de la regla 2 (sinWltpDgt)
  const todas = leer("datos/coches_propios.json").coches;
  assert.equal(todas.filter((p) => p.sinWltpDgt).length, 9);
  assert.ok(todas.filter((p) => p.sinWltpDgt).every((p) => /^https:\/\//.test(p.fuente) && p.fecha && p.nota && p.autonomiaKm > 0 && p.consumoWhKm > 0));
  const real = todas.filter((p) => !p.sinWltpDgt);
  assert.equal(real.length, 2);
  assert.deepEqual(real.map((p) => p.version), ["Electric 250 · 77 kWh · 4x2", "Electric 350 AWD-i · 77 kWh · 4x4"]);
  assert.ok(real.every((p) => p.fuente && p.fecha && p.modelo === "C-HR+" && p.modeloDgt === "C-HR" && !p.version.includes("Advance") && !p.version.includes("Spirit")));
  // acabados (lista cerrada con fuente y fecha): el Electric 250 4x2 solo Advance y el Electric 350 AWD-i 4x4 solo Spirit (Toyota España)
  assert.deepEqual(real.map((p) => [p.version.split(" · ")[0], p.acabados]).sort(), [["Electric 250", ["Advance"]], ["Electric 350 AWD-i", ["Spirit"]]]);
  assert.ok(real.every((p) => /https:\/\/prensa\.toyota\.es\/\S+/.test(p.acabadosFuente) && /https:\/\/www\.toyota\.es\/\S+/.test(p.acabadosFuente) && p.acabadosFecha));
  assert.ok(todas.filter((p) => p.sinWltpDgt).every((p) => !("acabados" in p)), "los coches de la regla 2 no tienen acabados: el campo no se ofrece");
});

// ------------------------------------------------------------------------------------------------ WLTP completa y corte de autonomía

const sinWltp = { autonomia: "000000", consumo: "" };
const ENTRADA_WLTP = { sinWltpDgt: true, marca: "Volkswagen", modeloDgt: "ID. BUZZ PRO LR 210 KW", modelo: "ID. Buzz Pro LR", kw: 210, autonomiaKm: 487, consumoWhKm: 195, traccion: "4x2", fuente: "https://fabricante.example/es/ficha", fecha: "2026-11-28" };

test("corte de autonomía: el mínimo es 250 km WLTP (decisión del usuario, 28-nov); 245 fuera, 250 dentro (248 km redondea a 250); sobre la autonomía del grupo", () => {
  assert.equal(AUTONOMIA_MIN_WLTP_KM, 250);
  const fin = finalizarGrupos(acumulado([
    ...rep(10, { modelo: "COCHE A", kw: " 100.00", autonomia: "024600" }),   // 245
    ...rep(10, { modelo: "COCHE B", kw: " 101.00", autonomia: "024800" }),   // 248 -> 250
    ...rep(10, { modelo: "COCHE C", kw: " 102.00", autonomia: "025000" }),   // 250
    ...rep(10, { modelo: "COCHE D", kw: " 103.00", autonomia: "063000" }),
  ]));
  const w = filtrarWltp(fin.grupos);
  assert.deepEqual(w.cortados.map((g) => [g.modelo, g.km]), [["Coche A", 245]]);
  assert.deepEqual(w.grupos.map((g) => [g.modelo, g.km]).sort(), [["Coche B", 250], ["Coche C", 250], ["Coche D", 630]]);
  assert.deepEqual([w.regla1.length, w.completados.length, w.sinDato.length], [0, 0, 0]);
  assert.equal(filtrarWltp(fin.grupos, [], { minKm: 300 }).cortados.length, 3, "el mínimo se puede cambiar");
});

test("WLTP completa, regla 1: un grupo sin km o sin Wh/km de un modelo que tiene otros grupos con WLTP se descarta (el usuario elige entre los que tienen datos)", () => {
  const fin = finalizarGrupos(acumulado([
    ...rep(10, { marca: "FORD", modelo: "EXPLORER", kw: " 125.00", autonomia: "045000", consumo: "180" }),
    ...rep(10, { marca: "FORD", modelo: "EXPLORER", kw: "  70.00", ...sinWltp }),                       // sin km ni consumo
    ...rep(10, { marca: "FORD", modelo: "EXPLORER", kw: "  89.00", autonomia: "050000", consumo: "" }), // km sin consumo
    ...rep(10, { marca: "FORD", modelo: "EXPLORER", kw: "  90.00", autonomia: "000000", consumo: "170" }), // consumo sin km
  ]));
  const w = filtrarWltp(fin.grupos);
  assert.deepEqual(w.grupos.map((g) => g.kw), [125]);
  assert.deepEqual(w.regla1.map((g) => g.kw).sort((a, b) => a - b), [70, 89, 90]);
  // la regla 1 mira los grupos con WLTP completa ANTES del corte: un modelo cuyo unico grupo completo cae por el corte sigue contando
  const f2 = finalizarGrupos(acumulado([...rep(10, { modelo: "CHICO", kw: " 40.00", autonomia: "012000", consumo: "150" }), ...rep(10, { modelo: "CHICO", kw: " 41.00", ...sinWltp })]));
  const w2 = filtrarWltp(f2.grupos);
  assert.deepEqual([w2.grupos.length, w2.cortados.length, w2.regla1.length, w2.sinDato.length], [0, 1, 1, 0]);
});

test("WLTP completa, regla 2: un grupo sin WLTP de un modelo sin ningun grupo con WLTP se completa con la entrada del fabricante (km y Wh/km, fuente y fecha) o se descarta", () => {
  const fin = finalizarGrupos(acumulado([
    ...rep(10, { marca: "VOLKSWAGEN", modelo: "ID. BUZZ PRO LR 210 KW", kw: " 210.00", ...sinWltp }),
    ...rep(12, { marca: "PORSCHE", modelo: "CAYENNE", kw: " 300.00", ...sinWltp }),                 // sin entrada: sin dato oficial
    ...rep(11, { marca: "MARCA", modelo: "CORTO", kw: "  90.00", ...sinWltp }),                    // con entrada, pero de 200 km: cae por el corte
  ]));
  const propios = [
    ENTRADA_WLTP,
    { sinWltpDgt: true, marca: "Marca", modeloDgt: "CORTO", kw: 90, autonomiaKm: 200, consumoWhKm: 150, fuente: "https://fabricante.example/corto", fecha: "2026-11-28" },
    { sinWltpDgt: true, marca: "Nadie", modeloDgt: "NADA", kw: 50, autonomiaKm: 400, consumoWhKm: 150, fuente: "https://x", fecha: "2026-11-28" },
  ];
  const w = filtrarWltp(fin.grupos, propios);
  assert.equal(w.completados.length, 2);
  const buzz = w.grupos.find((g) => g.marca === "Volkswagen");
  assert.deepEqual([buzz.modelo, buzz.km, buzz.wh, buzz.traccion, buzz.fuenteWltp, buzz.kw], ["ID. Buzz Pro LR", 485, 195, "4x2", "https://fabricante.example/es/ficha", 210]);
  assert.deepEqual(w.sinDato.map((g) => g.marca), ["Porsche"]);
  assert.deepEqual(w.cortados.map((g) => [g.marca, g.km, g.wh]), [["Marca", 200, 150]]);
  assert.deepEqual(w.sinGrupo.map((p) => p.marca), ["Nadie"], "una entrada sin grupo se avisa");
  // sin fuente o sin fecha no vale: el grupo se descarta
  const w2 = filtrarWltp(finalizarGrupos(acumulado(rep(10, { marca: "VOLKSWAGEN", modelo: "ID. BUZZ PRO LR 210 KW", kw: " 210.00", ...sinWltp }))).grupos, [{ ...ENTRADA_WLTP, fuente: "" }]);
  assert.deepEqual([w2.grupos.length, w2.sinDato.length, w2.completados.length], [0, 1, 0]);
  // las entradas de WLTP no se confunden con los nombres comerciales: aplicarPropios las salta
  const g2 = finalizarGrupos(acumulado(rep(10, { marca: "VOLKSWAGEN", modelo: "ID. BUZZ PRO LR 210 KW", kw: " 210.00", autonomia: "048500", consumo: "195" }))).grupos;
  assert.deepEqual(aplicarPropios(g2, [ENTRADA_WLTP]).sinGrupo, []);
  assert.equal(g2[0].origen, undefined);
});

test("la herramienta: ningun grupo sin autonomia o sin consumo en la lista final; el informe cuenta regla 1, regla 2, sin dato oficial y el corte; una entrada de WLTP aplicada sale con su fuente", () => {
  const c = cache({
    202608: juntar([
      ...rep(12, {}),                                                                                                    // C-HR 606 km: dentro
      ...rep(10, { marca: "FORD", modelo: "EXPLORER", kw: " 125.00", autonomia: "045000", consumo: "180" }),
      ...rep(10, { marca: "FORD", modelo: "EXPLORER", kw: "  70.00", ...sinWltp }),                                     // regla 1
      ...rep(10, { marca: "VOLKSWAGEN", modelo: "ID. BUZZ PRO LR 210 KW", kw: " 210.00", ...sinWltp }),                 // regla 2: completado
      ...rep(10, { marca: "PORSCHE", modelo: "CAYENNE", kw: " 300.00", ...sinWltp }),                                   // sin dato oficial
      ...rep(10, { marca: "DACIA", modelo: "SPRING", kw: "  33.00", autonomia: "022000", consumo: "130" }),             // corte de 250
    ]),
  });
  const datos = tmp();
  writeFileSync(join(datos, "coches_propios.json"), JSON.stringify({ coches: [PROPIOS[0], ENTRADA_WLTP] }));
  writeFileSync(join(datos, "coches.json"), JSON.stringify({ coches: OEV }));
  const r = correr("--cache", c, "--datos", datos, "--desde", "2026-08", "--hasta", "2026-08", "--sin-red", "--forzar");
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(readFileSync(join(datos, "vehiculos_es.json"), "utf8"));
  assert.deepEqual(j.vehiculos.map((v) => `${v.marca} ${v.modelo}`).sort(), ["Ford Explorer", "Toyota C-HR+", "Volkswagen ID. Buzz Pro LR"]);
  assert.ok(j.vehiculos.every((v) => v.km >= AUTONOMIA_MIN_WLTP_KM && v.wh > 0), "todos con km y wh, y de al menos 250 km");
  assert.equal(j.vehiculos.find((v) => v.marca === "Volkswagen").fuenteWltp, ENTRADA_WLTP.fuente);
  assert.equal(j.autonomiaMinimaKm, 250);
  const informe = readFileSync(join(datos, "vehiculos_es_informe.txt"), "utf8");
  for (const t of ["Regla 1, descartados porque su modelo tiene otros grupos con WLTP: 1 grupos", "Regla 2, completados a mano con datos oficiales del fabricante (coches_propios.json, «sinWltpDgt»): 1 grupos",
    "Descartados por falta de dato oficial (modelo sin WLTP en la DGT y sin cifra oficial identificable): 1 grupos", "Quita 1 grupos", "Dacia Spring", "Porsche Cayenne", "https://fabricante.example/es/ficha"]) {
    assert.ok(informe.includes(t), t);
  }
  assert.ok(!informe.includes("SIN GRUPO"), "la entrada de WLTP tiene su grupo");
});

// ------------------------------------------------------------------------------------------------ cruce con Open EV Data

const OEV = [
  { marca: "Tesla", modelo: "Model 3", version: "Long Range Dual Motor", anio: 2023, bateriaKwh: 75, consumo: 14.9, cargaMaxKw: 250 },
  { marca: "Tesla", modelo: "Model 3", version: "RWD", anio: 2021, bateriaKwh: 57.5, consumo: 15.1, cargaMaxKw: 170 },
  { marca: "Kia", modelo: "EV6", version: "Long Range 2WD", anio: 2021, bateriaKwh: 77.4, consumo: 18.5, cargaMaxKw: 250 },
  { marca: "Kia", modelo: "EV6", version: "Long Range AWD", anio: 2021, bateriaKwh: 77.4, consumo: 19.5, cargaMaxKw: 250 },
  { marca: "Hyundai", modelo: "IONIQ 5", version: "Long Range 2WD", anio: 2021, bateriaKwh: 74, consumo: 18.5, cargaMaxKw: 233 },
  { marca: "Hyundai", modelo: "IONIQ 5", version: "Standard Range 2WD", anio: 2021, bateriaKwh: 54, consumo: 18.3, cargaMaxKw: 175 },
  { marca: "Volkswagen", modelo: "ID.4", version: "Pro", anio: 2021, bateriaKwh: 77, consumo: 18.5, cargaMaxKw: null },
  { marca: "Mercedes", modelo: "EQA", version: "250+", anio: 2023, bateriaKwh: 70.5, consumo: 16.7, cargaMaxKw: 100 },
];
const grupo = (marca, modelo, wh, anios = [2024]) => ({ marca, modelo, _marcaN: marca.toLowerCase(), _modeloN: modelo.toLowerCase(), kw: 150, km: 500, wh, anios, n: 50 });

test("modeloAproximado: todas las palabras del más corto están en el otro", () => {
  assert.equal(modeloAproximado("ID.4 PRO 210KW", "ID.4"), true);
  assert.equal(modeloAproximado("Model 3", "MODEL 3 Long Range"), true);
  assert.equal(modeloAproximado("ATTO 3 EVO", "Atto 3"), true);
  assert.equal(modeloAproximado("EV3", "EV6"), false);
  assert.equal(modeloAproximado("Model 3", "Model Y"), false);
  assert.equal(modeloAproximado("", "Model Y"), false);
});

test("cruce con Open EV Data: una sola batería entre los candidatos rellena; varias (Model 3: 57,5 o 75) es ambigua y queda sin dato; sin candidatos, ninguna", () => {
  assert.deepEqual(BANDA_COCIENTE, [0.9, 1.4]);
  const unica = cruzarConOpenEv(grupo("Hyundai", "IONIQ 5 Long Range", 144), OEV.slice(4, 5));
  assert.deepEqual([unica.estado, unica.bateriaKwh, unica.cargaMaxKw, unica.traccion], ["unica", 74, 233, "4x2"]);
  // el Model 3 tiene dos baterías: ambigua, ni batería ni carga ni tracción
  const amb = cruzarConOpenEv(grupo("Tesla", "Model 3", 130), OEV);
  assert.deepEqual([amb.estado, amb.bateriaKwh, amb.cargaMaxKw, amb.traccion], ["ambigua", null, null, null]);
  assert.equal(amb.candidatos, 2);
  assert.equal(cruzarConOpenEv(grupo("Marca", "Inventada", 130), OEV).estado, "ninguna");
  // la batería promedia candidatos que coinciden (±0,5); la carga solo si todos la dan y coinciden
  const kia = cruzarConOpenEv(grupo("Kia", "EV6", 150), OEV);
  assert.deepEqual([kia.estado, kia.bateriaKwh, kia.cargaMaxKw, kia.traccion], ["unica", 77.4, 250, null], "una dice 2WD y otra AWD: sin tracción");
  const vw = cruzarConOpenEv(grupo("Volkswagen", "ID.4 PRO 210KW", 160), OEV);
  assert.deepEqual([vw.estado, vw.bateriaKwh, vw.cargaMaxKw, vw.traccion], ["unica", 77, null, null], "sin carga en Open EV: queda null");
  // el consumo fuera de banda (Open EV × 10 ÷ WLTP) descarta al candidato; el año de Open EV no puede ser posterior al último de matriculación
  assert.equal(cruzarConOpenEv(grupo("Hyundai", "IONIQ 5", 100), OEV.slice(4, 5)).estado, "ninguna", "185 / 100 = 1,85: incoherente");
  assert.equal(cruzarConOpenEv(grupo("Hyundai", "IONIQ 5", 144, [2019, 2020]), OEV.slice(4, 5)).estado, "ninguna", "Open EV de 2021 y matriculado hasta 2020");
  // alias de marca: Mercedes-Benz ~ Mercedes
  assert.equal(cruzarConOpenEv({ ...grupo("Mercedes-Benz", "EQA 250+", 160), _marcaN: "mercedes-benz" }, OEV).estado, "unica");
});

test("la tracción de Open EV solo se toma si TODOS los candidatos la dicen y coinciden; nunca se adivina", () => {
  const dos = [
    { marca: "Polestar", modelo: "2", version: "Long Range Dual Motor", anio: 2021, bateriaKwh: 78, consumo: 17, cargaMaxKw: 205 },
    { marca: "Polestar", modelo: "2", version: "Long Range AWD", anio: 2022, bateriaKwh: 78, consumo: 17, cargaMaxKw: 205 },
  ];
  assert.equal(cruzarConOpenEv(grupo("Polestar", "2", 150), dos).traccion, "4x4");
  assert.equal(cruzarConOpenEv(grupo("Polestar", "2", 150), [dos[0], { ...dos[1], version: "Long Range Single Motor" }]).traccion, null, "uno no la dice");
  assert.equal(cruzarConOpenEv(grupo("Polestar", "2", 150), [dos[0], { ...dos[1], version: "Long Range RWD" }]).traccion, null, "se contradicen");
  assert.equal(cruzarConOpenEv(grupo("Polestar", "2", 150), [{ ...dos[0], version: "RWD" }]).traccion, "4x2");
});

test("cruzarGrupos: rellena batería, carga y tracción (origen openev) solo en los que no tienen nombre propio y cuenta única, ambigua y ninguna", () => {
  const fin = finalizarGrupos(acumulado([...rep(10, {}), ...rep(10, { marca: "HYUNDAI", modelo: "IONIQ 5", variante_itv: "X", consumo: "144", kw: " 168.00", autonomia: "050000", fec_matricula: "01012024" }),
    ...rep(10, { marca: "TESLA", modelo: "MODEL 3", consumo: "130", kw: " 208.00" }), ...rep(10, { marca: "XXX", modelo: "RARO", consumo: "130", kw: "  90.00" })]));
  aplicarPropios(fin.grupos, PROPIOS);
  const oev = OEV.filter((c) => c.version !== "Standard Range 2WD"); // el Ioniq 5 queda con una sola batería
  const r = cruzarGrupos(fin.grupos, oev);
  assert.deepEqual([r.propios, r.unica, r.ambigua, r.ninguna, r.conBateria, r.conCarga], [1, 1, 1, 1, 1, 1]);
  const io = fin.grupos.find((g) => g.marca === "Hyundai");
  assert.deepEqual([io.bateriaKwh, io.cargaMaxKw, io.origen, io.traccion, io._tracOrigen], [74, 233, "openev", "4x2", "openev"]);
  const chr = fin.grupos.find((g) => g.modelo === "C-HR+");
  assert.deepEqual([chr.bateriaKwh, chr.origen, chr._tracOrigen], [72, "propio", "propio"]);
  assert.equal(fin.grupos.find((g) => g.marca === "Tesla").bateriaKwh, undefined);
  assert.equal(fin.grupos.find((g) => g.marca === "Xxx").bateriaKwh, undefined);
  // la tracción que dice el propio texto del modelo de la DGT va antes que la de Open EV
  const bmw = finalizarGrupos(acumulado(rep(10, { marca: "BMW", modelo: "IX3 50 XDRIVE" })));
  assert.equal(bmw.grupos[0].traccion, "4x4");
  assert.equal(bmw.grupos[0]._tracOrigen, "dgt");
  const med = medirCocientes(fin.grupos.filter((g) => g.origen !== "propio"), oev);
  assert.ok(med.n >= 1 && med.mediana > 1);
});

// ------------------------------------------------------------------------------------------------ salida

test("la fila pública usa claves cortas, no lleva id ni los códigos de homologación (salvo --tipos) y solo trae los campos que tiene", () => {
  const fin = finalizarGrupos(acumulado(rep(10, {})));
  aplicarPropios(fin.grupos, PROPIOS);
  const f = filaPublica(fin.grupos[0]);
  assert.deepEqual(Object.keys(f), ["marca", "modelo", "kw", "km", "wh", "anios", "n", "traccion", "version", "bateriaKwh", "cargaMaxKw", "origen", "fecha"]);
  assert.equal(f.version, "Electric 250 · 77 kWh · 4x2");
  assert.ok(!("id" in f) && !("tipos" in f) && !("_tipos" in f));
  assert.deepEqual(filaPublica(fin.grupos[0], { tipos: true }).tipos, ["XEKM10 / XEKM10L-TWDMLW"]);
  const sin = finalizarGrupos(acumulado(rep(10, { marca: "SEAT", modelo: "MII" })));
  assert.deepEqual(Object.keys(filaPublica(sin.grupos[0])), ["marca", "modelo", "kw", "km", "wh", "anios", "n"]);
  const texto = textoVehiculos({ atribucion: ATRIBUCION }, fin.grupos);
  assert.equal(JSON.parse(texto).vehiculos.length, 1);
  assert.equal(texto.split("\n").filter((l) => l.startsWith('  {"marca"')).length, 1, "una fila por línea");
  assert.deepEqual(comprobarLectura({ gruposFinales: 500, mesesLeidos: 80, mesesEsperados: 82 }), []);
  assert.equal(comprobarLectura({ gruposFinales: 10, mesesLeidos: 80, mesesEsperados: 82 }).length, 1);
  assert.equal(comprobarLectura({ gruposFinales: 500, mesesLeidos: 50, mesesEsperados: 82 }).length, 1);
});

// ------------------------------------------------------------------------------------------------ la herramienta de punta a punta

function cache(meses) {
  const dir = tmp();
  for (const [ym, contenido] of Object.entries(meses)) crearZip(join(dir, `export_mensual_mat_${ym}.zip`), `export_mensual_mat_${ym}.txt`, contenido);
  return dir;
}
const correr = (...a) => spawnSync(process.execPath, [join(raiz, "tools", "matriculaciones.mjs"), ...a], { encoding: "utf8" });

test("la herramienta: --ayuda; con una caché de zips sintéticos y --sin-red escribe vehiculos_es.json y el informe; los meses que faltan van al informe y no paran", () => {
  const ayuda = correr("--ayuda").stdout;
  for (const x of ["--cache", "--datos", "--sin-red", "--refrescar", "--forzar", "BEV", "10 matriculaciones", ATRIBUCION]) assert.ok(ayuda.includes(x), x);
  const c = cache({
    202608: juntar([...rep(8, {}), ...rep(12, { variante_itv: "XEKM15(W)", consumo: "157", autonomia: "050100", fec_matricula: "03082026" }), ...rep(3, { nuevo_usado: "U" })]),
    202610: juntar(rep(5, {})),   // 2026-09 no está en la caché
  });
  const datos = tmp();
  writeFileSync(join(datos, "coches_propios.json"), JSON.stringify({ coches: PROPIOS }));
  writeFileSync(join(datos, "coches.json"), JSON.stringify({ coches: OEV }));
  // sin --forzar: 2 meses leídos de 3 esperados y 13 + 5 grupos de menos de 300: se niega a escribir
  const sin = correr("--cache", c, "--datos", datos, "--desde", "2026-08", "--hasta", "2026-10", "--sin-red");
  assert.equal(sin.status, 1);
  assert.match(sin.stderr, /Lectura sospechosa/);
  assert.ok(!existsSync(join(datos, "vehiculos_es.json")));
  const con = correr("--cache", c, "--datos", datos, "--desde", "2026-08", "--hasta", "2026-10", "--sin-red", "--forzar");
  assert.equal(con.status, 0, con.stderr);
  const j = JSON.parse(readFileSync(join(datos, "vehiculos_es.json"), "utf8"));
  assert.equal(j.atribucion, ATRIBUCION);
  assert.equal(j.datosHasta, "2026-10");
  assert.deepEqual(j.mesesSinDatos, ["2026-09"]);
  assert.equal(j.vehiculos.length, 2);
  const e350 = j.vehiculos.find((v) => v.km === 500);
  assert.deepEqual([e350.modelo, e350.n, e350.version, e350.traccion, e350.wh, e350.anios], ["C-HR+", 12, "Electric 350 AWD-i · 77 kWh · 4x4", "4x4", 157, [2026]]);
  const e250 = j.vehiculos.find((v) => v.km === 605);
  assert.equal(e250.n, 13, "8 de agosto y 5 de octubre; los 3 usados no cuentan");
  const informe = readFileSync(join(datos, "vehiculos_es_informe.txt"), "utf8");
  for (const t of ["Meses leídos: 2 de 3 esperados", "Faltan en la DGT (404): 2026-09", "Matriculaciones válidas: 25", "Nombres comerciales propios", "Entradas aplicadas: 2", "Tracción", "Grupos con tracción: 2 de 2", "Cruce con Open EV Data", "TIPO_ITV viene relleno en 0"]) {
    assert.ok(informe.includes(t), t);
  }
  assert.ok(!existsSync(join(datos, "vehiculos_es.json.tmp")));
  // los 3 usados salen en el filtro
  assert.ok(informe.includes("de ellos, turismos: 28; nuevos: 25"));
});

test("la herramienta: una entrada de la lista propia sin grupo es un error (nuestro coche tiene que estar); --forzar la deja pasar", () => {
  const c = cache({ 202609: juntar(rep(12, { marca: "SEAT", modelo: "MII" })) });
  const datos = tmp();
  writeFileSync(join(datos, "coches_propios.json"), JSON.stringify({ coches: PROPIOS }));
  const sin = correr("--cache", c, "--datos", datos, "--desde", "2026-09", "--hasta", "2026-09", "--sin-red");
  assert.equal(sin.status, 1);
  assert.match(sin.stderr, /sin grupo: Toyota C-HR\+ 167 kW 605 km/);
  const con = correr("--cache", c, "--datos", datos, "--desde", "2026-09", "--hasta", "2026-09", "--sin-red", "--forzar");
  assert.equal(con.status, 0);
  assert.match(readFileSync(join(datos, "vehiculos_es_informe.txt"), "utf8"), /SIN GRUPO: Toyota C-HR\+ 167 kW 605 km/);
  assert.equal(correr("--no-existe").status, 1);
  assert.equal(correr("--desde", "2020-13").status, 1);
});

// ------------------------------------------------------------------------------------------------ los datos reales

test("datos/vehiculos_es.json real: de menos de 300 KB, con la atribución y la fecha de los datos, sin ids repetidos, con el C-HR+ y sin «Advance»", () => {
  const ruta = join(raiz, "datos", "vehiculos_es.json");
  assert.ok(statSync(ruta).size < 300 * 1024, `${statSync(ruta).size} bytes`);
  const j = leer("datos/vehiculos_es.json");
  assert.equal(j.atribucion, "Vehículos matriculados: DGT (microdatos de matriculaciones)");
  assert.match(j.datosHasta, /^20\d\d-\d\d$/);
  assert.equal(j.desde, "2020-01");
  assert.ok(j.licencia.includes("datos.gob.es") && /citación de la fuente/.test(j.licencia));
  assert.ok(j.vehiculos.length > 900, "tras juntar las versiones casi iguales quedan unos 1.000 grupos");
  assert.deepEqual(idsRepetidos(j.vehiculos), []);
  for (const v of j.vehiculos) {
    assert.ok(v.marca && v.modelo && v.kw >= POTENCIA_MIN_KW && v.n >= MIN_MATRICULACIONES && Array.isArray(v.anios) && v.anios.length, JSON.stringify(v));
    assert.ok(v.anios.every((a) => a >= 2020 && a <= 2026) && v.anios.every((a, i, t) => i === 0 || a > t[i - 1]));
    assert.ok(v.traccion === undefined || ["4x2", "4x4"].includes(v.traccion));
    assert.ok(!("id" in v) && !("tipos" in v));
    if (v.origen === "propio") assert.ok(v.version && v.fecha);
    if (v.origen === "openev") assert.ok(v.bateriaKwh > 0);
  }
  const chr = j.vehiculos.filter((v) => v.marca === "Toyota" && v.modelo === "C-HR+");
  assert.deepEqual(chr.map((v) => [v.kw, v.km, v.wh, v.traccion, v.bateriaKwh, v.cargaMaxKw, v.origen]).sort(), [[167, 500, 157, "4x4", 72, 150, "propio"], [167, 605, 134, "4x2", 72, 150, "propio"]]);
  // acabados: solo los dos del C-HR+, cada uno con el suyo; ningún otro coche los lleva
  assert.deepEqual(chr.map((v) => [v.km, v.acabados]).sort(), [[500, ["Spirit"]], [605, ["Advance"]]]);
  assert.deepEqual(j.vehiculos.filter((v) => v.acabados).map((v) => `${v.marca} ${v.modelo}`), ["Toyota C-HR+", "Toyota C-HR+"]);
  assert.ok(!chr.some((v) => (v.version ?? "").includes("Advance")), "el acabado no va en la versión");
  // WLTP completa y corte de autonomía (decisión del usuario, 28-nov-2026): ningún vehículo sin km o sin wh, y todos de al menos 250 km
  assert.equal(j.autonomiaMinimaKm, 250);
  const sin = j.vehiculos.filter((v) => !(v.km > 0) || !(v.wh > 0));
  assert.deepEqual(sin.map((v) => `${v.marca} ${v.modelo}`), [], "ningún vehículo sin km y wh");
  assert.ok(j.vehiculos.every((v) => v.km >= AUTONOMIA_MIN_WLTP_KM), "ninguno por debajo de 250 km");
  // los completados a mano (regla 2) llevan la URL del fabricante: hoy son nueve, con su cifra oficial
  const completados = j.vehiculos.filter((v) => v.fuenteWltp);
  assert.ok(completados.every((v) => /^https:\/\//.test(v.fuenteWltp)));
  assert.deepEqual(completados.map((v) => `${v.marca} ${v.modelo} ${v.kw}`).sort(), [
    "Denza Z9GT 850", "Mercedes-Benz EQS 500 4MATIC 135", "Mitsubishi Eclipse Cross EV 87 kWh Kaiteki+ 160", "Porsche Cayenne Electric 300", "Porsche Cayenne S Electric 490",
    "Porsche Cayenne Turbo Electric 760", "Volkswagen ID. Buzz 4MOTION (batalla larga) 250", "Volkswagen ID. Buzz GTX 4MOTION (batalla larga) 250", "Volkswagen ID. Buzz Pro (batalla larga) 210"]);
  const buzzPro = completados.find((v) => /Pro \(batalla larga\)/.test(v.modelo));
  assert.deepEqual([buzzPro.km, buzzPro.wh], [455, 210]); // 453 km oficiales redondeados a 5 km; 21,0 kWh/100 km
  assert.ok(!j.vehiculos.some((v) => v.marca === "Dacia" && v.modelo === "Spring"), "el Dacia Spring (220 a 230 km) ya no está");
  // el informe y el JSON dicen lo mismo
  const informe = readFileSync(join(raiz, "datos", "vehiculos_es_informe.txt"), "utf8");
  assert.ok(informe.includes(`datos hasta ${j.datosHasta}`));
  assert.ok(informe.includes("Faltan en la DGT (404): 2022-05, 2025-10"));
  assert.deepEqual(j.mesesSinDatos, ["2022-05", "2025-10"]);
});
