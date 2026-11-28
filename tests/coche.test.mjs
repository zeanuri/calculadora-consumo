// Pruebas de «Mi coche» (la ficha del coche, 28-nov): js/coche.js, su efecto en el motor, el veredicto, la curva de carga y el correo,
// los flags de la línea de órdenes. Sin red.
//   node --test tests/coche.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PREFIJO } from "../js/contrato.js";
import { parametros, tramosSinteticos, simular, meteoFija, masa } from "../js/motor.js";
import { calcularViaje, normalizarEntrada, planificarViaje } from "../js/calculo.js";
import { evaluarTrayecto } from "../js/veredicto.js";
import { minutosCarga, potenciaCarga, puntosCurva } from "../js/carga.js";
import { instanteMadrid } from "../js/meteo.js";
import {
  CLAVE_COCHE, MARCA_DEFECTO, MODELO_DEFECTO, VERSION_DEFECTO, ANIO_DEFECTO, ID_DEFECTO, TEXTO_MAX, anioValido, nombreCoche, limpiarTexto, LIMITES, CARGA_MAX_CURVA_KW, cocheDefecto, leerCoche, validarCoche, guardadoDeCoche, hayFicha,
  aplicarCoche, escalarCurva,
} from "../js/coche.js";
import { guardadoDeFormulario, leerGuardado } from "../js/formulario.js";
import { correoCargador, lineaCoche, textoCoche, NB, numeroCorto } from "../js/vista.js";
import { ACABADO_MAX, acabadoValido } from "../js/coche.js";
import { leerArgumentos, cocheDeArgumentos, entradaDeArgumentos } from "../cli/calcular.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = join(aqui, "..");
const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));
const P = parametros(leer("datos/vehiculo.json"));
const CURVA = leer("datos/curva_carga.json");
const sn = (s) => s.replaceAll(NB, " ");
const cerca = (a, b, tol = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} ≠ ${b} (±${tol})`);

const AHORA = Date.UTC(2026, 10, 27, 12, 0);
const SALIDA = instanteMadrid("2026-11-28T08:00");
const A = { lat: 43.2627, lon: -2.9349, nombre: "Bilbao" };
const B = { lat: 40.4169, lon: -3.7035, nombre: "Madrid" };

// ------------------------------------------------------------------------------------------------ la ficha

test("la ficha por defecto es el Toyota C-HR+ Electric 250 de 2026: 72 kWh (bateria_util de vehiculo.json), consumo 1, carga hasta 150 kW", () => {
  assert.deepEqual(cocheDefecto(P), {
    marca: "Toyota", modelo: "C-HR+", version: "Electric 250 · 77 kWh · 4x2", anio: 2026, id: "toyota-c-hr-167-605-134", nombre: "Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026", bateriaKwh: 72, factor: 1, cargaMaxKw: 150,
  });
  assert.equal(ANIO_DEFECTO, 2026);
  assert.equal(ID_DEFECTO, "toyota-c-hr-167-605-134");
  assert.equal(cocheDefecto(P).bateriaKwh, P.bateria_util);
  assert.equal(MARCA_DEFECTO, "Toyota");
  assert.equal(MODELO_DEFECTO, "C-HR+");
  assert.equal(VERSION_DEFECTO, "Electric 250 · 77 kWh · 4x2");
  assert.ok(!JSON.stringify(cocheDefecto(P)).includes("Advance"), "el acabado no va en la versión");
  // los 150 kW con los que se escala son el máximo de la curva de datos/curva_carga.json
  assert.equal(Math.max(...CURVA.puntos.map(([, kw]) => kw)), CARGA_MAX_CURVA_KW);
  // guardarla tal cual (la primera vez, sin tocar nada) es una ficha válida; pero la de por defecto, sin guardar, no es una ficha guardada
  assert.equal(hayFicha(guardadoDeCoche(cocheDefecto(P))), true);
  assert.equal(hayFicha(null), false);
  assert.deepEqual(validarCoche({ marca: "Toyota", modelo: "C-HR+", version: VERSION_DEFECTO, anio: 2026, id: ID_DEFECTO, bateriaKwh: 72, factor: 1, cargaMaxKw: 150 }).coche, cocheDefecto(P));
});

test("la clave de localStorage lleva el prefijo de la app", () => {
  assert.equal(CLAVE_COCHE, "calcConsumo:coche:v1");
  assert.ok(CLAVE_COCHE.startsWith(PREFIJO));
});

test("el nombre que se muestra es «Marca Modelo Versión Año» (el año, si lo hay y vale)", () => {
  assert.equal(nombreCoche({ marca: "Toyota", modelo: "C-HR+", version: "Electric 250 · 77 kWh · 4x2", anio: 2026 }), "Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026");
  assert.equal(nombreCoche({ marca: "Toyota", modelo: "C-HR+", version: "Electric 250" }), "Toyota C-HR+ Electric 250");
  assert.equal(nombreCoche({ marca: "Toyota", modelo: "C-HR+", version: "Electric 250", anio: 1850 }), "Toyota C-HR+ Electric 250", "un año fuera de rango no sale");
  assert.equal(anioValido(2026), 2026);
  for (const malo of [1999, 2101, 2026.5, "2026", null, NaN]) assert.equal(anioValido(malo), null, String(malo));
  assert.equal(nombreCoche({ marca: " Toyota ", modelo: "C-HR+", version: "" }), "Toyota C-HR+");
  assert.equal(nombreCoche({ marca: "Renault", modelo: "5\n E-Tech", version: "Iconic  Five" }), "Renault 5 E-Tech Iconic Five");
});

const FICHA = { marca: "Toyota", modelo: "C-HR+", version: "Electric 250 · 77 kWh · 4x2", bateriaKwh: 56, factor: 1.1, cargaMaxKw: 100 };

test("guardar y leer la ficha: ida y vuelta exacta; se guardan marca, modelo y versión (el nombre se deriva)", () => {
  const c = leerCoche(FICHA, P);
  assert.equal(c.nombre, "Toyota C-HR+ Electric 250 · 77 kWh · 4x2");
  assert.deepEqual([c.anio, c.id], [null, null], "sin año ni id es un coche a mano");
  const g = JSON.parse(JSON.stringify(guardadoDeCoche(c)));
  assert.deepEqual(g, { v: 2, ...FICHA });
  assert.ok(!("nombre" in g) && !("anio" in g) && !("id" in g));
  assert.equal(hayFicha(g), true);
  assert.deepEqual(leerCoche(g, P), c);
  // elegido de la lista: se guardan también el año y el id del grupo
  const dl = cocheDefecto(P);
  const gl = JSON.parse(JSON.stringify(guardadoDeCoche(dl)));
  assert.deepEqual(gl, { v: 2, marca: "Toyota", modelo: "C-HR+", version: "Electric 250 · 77 kWh · 4x2", anio: 2026, id: "toyota-c-hr-167-605-134", bateriaKwh: 72, factor: 1, cargaMaxKw: 150 });
  assert.deepEqual(leerCoche(gl, P), dl);
  // un año o un id que no valen se leen como si no estuvieran
  assert.deepEqual([leerCoche({ ...gl, anio: 1850, id: "Con Espacios" }, P).anio, leerCoche({ ...gl, anio: 1850, id: "Con Espacios" }, P).id], [null, null]);
});

test("lectura tolerante: lo que falta o no vale se sustituye por el de por defecto, dato a dato", () => {
  const d = cocheDefecto(P);
  assert.deepEqual(leerCoche(null, P), d);
  assert.deepEqual(leerCoche("roto", P), d);
  assert.deepEqual(leerCoche([1, 2], P), d);
  assert.deepEqual(leerCoche({}, P), d);
  // un dato inválido no arrastra a los demás (la ficha sin año ni id es un coche a mano)
  assert.deepEqual(leerCoche({ ...FICHA, factor: 9, cargaMaxKw: "mucho" }, P), { ...d, anio: null, id: null, nombre: nombreCoche(d).replace(" 2026", ""), bateriaKwh: 56 });
  for (const malo of [14.9, 200.1, NaN, Infinity, -5, "56", null]) assert.equal(leerCoche({ bateriaKwh: malo }, P).bateriaKwh, 72, String(malo));
  for (const malo of [0.49, 2.01, 0, "1,1"]) assert.equal(leerCoche({ factor: malo }, P).factor, 1, String(malo));
  for (const malo of [19.9, 400.1, 0, NaN]) assert.equal(leerCoche({ cargaMaxKw: malo }, P).cargaMaxKw, 150, String(malo));
  // los límites valen
  assert.deepEqual(leerCoche({ ...FICHA, bateriaKwh: 15, factor: 0.5, cargaMaxKw: 20 }, P), { ...leerCoche(FICHA, P), bateriaKwh: 15, factor: 0.5, cargaMaxKw: 20 });
  assert.deepEqual(leerCoche({ ...FICHA, bateriaKwh: 200, factor: 2, cargaMaxKw: 400 }, P), { ...leerCoche(FICHA, P), bateriaKwh: 200, factor: 2, cargaMaxKw: 400 });
  // marca, modelo y versión vacíos, no texto o demasiado largos: los del C-HR+ Electric 250 (con su año y su id); limpios, en una línea
  const sucia = leerCoche({ marca: "   ", modelo: 7, version: "x".repeat(TEXTO_MAX + 1) }, P);
  assert.deepEqual([sucia.marca, sucia.modelo, sucia.version, sucia.nombre, sucia.anio, sucia.id], ["Toyota", "C-HR+", "Electric 250 · 77 kWh · 4x2", "Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026", 2026, "toyota-c-hr-167-605-134"]);
  assert.equal(leerCoche({ marca: "Mi\n  marca" }, P).marca, "Mi marca");
  assert.equal(leerCoche({ marca: "Mi marca" }, P).id, null, "con parte de la identidad es un coche a mano: sin el id del C-HR+");
  assert.equal(leerCoche({ version: "x".repeat(TEXTO_MAX) }, P).version.length, TEXTO_MAX);
  assert.equal(limpiarTexto(undefined), "");
});

test("hayFicha: solo cuenta como guardada una con Marca, Modelo y Versión válidos; una de antes (solo `nombre`) no", () => {
  assert.equal(hayFicha(null), false);
  assert.equal(hayFicha(undefined), false);
  assert.equal(hayFicha("x"), false);
  assert.equal(hayFicha([]), false);
  assert.equal(hayFicha({}), false);
  assert.equal(hayFicha(FICHA), true);
  // la ficha de la primera versión, con solo `nombre`, vuelve a pedirse
  const vieja = { v: 1, nombre: "Toyota C-HR+", bateriaKwh: 56, factor: 1.1, cargaMaxKw: 100 };
  assert.equal(hayFicha(vieja), false);
  // y sale con lo que valga: los números se conservan, la identidad es la del C-HR+ Electric 250
  assert.deepEqual(leerCoche(vieja, P), { ...cocheDefecto(P), bateriaKwh: 56, factor: 1.1, cargaMaxKw: 100 });
  // falta uno de los tres, o uno vacío o largo
  for (const k of ["marca", "modelo", "version"]) {
    assert.equal(hayFicha({ ...FICHA, [k]: undefined }), false, `sin ${k}`);
    assert.equal(hayFicha({ ...FICHA, [k]: "  " }), false, `${k} vacío`);
    assert.equal(hayFicha({ ...FICHA, [k]: "x".repeat(TEXTO_MAX + 1) }), false, `${k} largo`);
    assert.equal(hayFicha({ ...FICHA, [k]: "x".repeat(TEXTO_MAX) }), true, `${k} de ${TEXTO_MAX}`);
  }
});

test("validar lo que escribe el usuario: Marca, Modelo y Versión obligatorios; los números fuera de rango son un error, no un valor sustituido", () => {
  const ok = { marca: " Toyota ", modelo: "C-HR+", version: " Electric 250  ", bateriaKwh: 56, factor: 1.1, cargaMaxKw: 100 };
  const v = validarCoche(ok);
  assert.deepEqual(v.errores, []);
  assert.deepEqual(v.coche, { marca: "Toyota", modelo: "C-HR+", version: "Electric 250", anio: null, id: null, nombre: "Toyota C-HR+ Electric 250", bateriaKwh: 56, factor: 1.1, cargaMaxKw: 100 });
  // el año es opcional; si se da, tiene que ser un año entre 2000 y 2100
  assert.equal(validarCoche({ ...ok, anio: 2024 }).coche.nombre, "Toyota C-HR+ Electric 250 2024");
  assert.deepEqual(validarCoche({ ...ok, anio: 1850 }).errores, [{ campo: "anio", texto: "Año: pon un año entre 2000 y 2100, o déjalo vacío." }]);
  assert.deepEqual(validarCoche({ ...ok, anio: Number.NaN }).errores.map((e) => e.campo), ["anio"]);
  // los tres son obligatorios, con su texto
  const sin = validarCoche({ ...ok, marca: "", modelo: "   ", version: undefined });
  assert.equal(sin.coche, null);
  assert.deepEqual(sin.errores, [
    { campo: "marca", texto: "Marca: obligatoria." }, { campo: "modelo", texto: "Modelo: obligatorio." }, { campo: "version", texto: "Versión: obligatoria." },
  ]);
  assert.deepEqual(validarCoche({ ...ok, version: "" }).errores, [{ campo: "version", texto: "Versión: obligatoria." }]);
  // de 1 a 40 caracteres, ya recortados
  assert.deepEqual(validarCoche({ ...ok, marca: "x".repeat(TEXTO_MAX) }).errores, []);
  assert.deepEqual(validarCoche({ ...ok, modelo: "  " + "x".repeat(TEXTO_MAX) + "  " }).errores, []);
  assert.deepEqual(validarCoche({ ...ok, modelo: "x".repeat(TEXTO_MAX + 1) }).errores, [{ campo: "modelo", texto: "Modelo: como mucho 40 caracteres." }]);
  // límites inclusivos de los números
  for (const [clave, [min, max]] of Object.entries(LIMITES)) {
    assert.deepEqual(validarCoche({ ...ok, [clave]: min }).errores, [], `${clave} ${min}`);
    assert.deepEqual(validarCoche({ ...ok, [clave]: max }).errores, [], `${clave} ${max}`);
  }
  // fuera de rango, sin número, NaN (y juntos con la identidad: primero Marca, Modelo, Versión)
  const malo = validarCoche({ marca: "x", modelo: "y", version: "z", bateriaKwh: 14, factor: 2.5, cargaMaxKw: Number.NaN });
  assert.equal(malo.coche, null);
  assert.deepEqual(malo.errores.map((e) => e.campo), ["bateria", "factor", "carga"]);
  assert.match(malo.errores[0].texto, /Batería disponible: tiene que estar entre 15 y 200\./);
  assert.match(malo.errores[1].texto, /Factor de consumo: tiene que estar entre 0,5 y 2\./);
  assert.match(malo.errores[2].texto, /Potencia máxima de carga rápida: pon un número entre 20 y 400\./);
  assert.equal(validarCoche({ ...ok, bateriaKwh: null }).errores[0].campo, "bateria");
  assert.deepEqual(validarCoche({ marca: "", modelo: "y", version: "z", bateriaKwh: 14, factor: 1, cargaMaxKw: 150 }).errores.map((e) => e.campo), ["marca", "bateria"]);
});

test("el formulario guardado ya no restaura el factor: leerGuardado lo ignora si no es un campo", () => {
  const campos = ["bateria", "modo", "minimo"];
  const g = guardadoDeFormulario({ origen: null, destino: null, valores: { bateria: "90", modo: "normal", minimo: "", factor: "1,2" } });
  const r = leerGuardado(g, { campos, minFecha: "2026-11-28" });
  assert.equal(r.valores.factor, undefined);
  assert.equal(r.valores.bateria, "90");
  // y la página ya no lo lleva entre sus campos
  assert.ok(!/id="factor"/.test(readFileSync(join(raiz, "index.html"), "utf8")));
  assert.ok(!/"minimo", "factor"/.test(readFileSync(join(raiz, "js", "app.js"), "utf8")));
});

// ------------------------------------------------------------------------------------------------ efecto en el cálculo

test("aplicarCoche: con la batería por defecto es el mismo objeto; con otra, solo cambia bateria_util", () => {
  assert.equal(aplicarCoche(P, cocheDefecto(P)), P);
  const Q = aplicarCoche(P, { ...cocheDefecto(P), bateriaKwh: 50 });
  assert.equal(Q.bateria_util, 50);
  assert.equal(P.bateria_util, 72, "no toca el original");
  assert.deepEqual({ ...Q, bateria_util: 72 }, P);
});

// Trayecto llano de 250 km a 100 km/h con 10 °C: sale al 95 % (nunca recorta al 100 %), así el % gastado es proporcional a 1/batería
function viajeLlano(km = 250) {
  const tramos = tramosSinteticos(km, { clase: "autopista", v: 100 });
  return { tramos, P, velocidad: { modo: "personalizado", crucero: 100 }, meteo: meteoFija({ T: 10 }), salidaMs: SALIDA, soc0: 95, masaKg: masa(P) };
}

test("con batería 50 el mismo trayecto gasta más % (proporcional a 72/50) y el veredicto sale coherente", () => {
  const base = evaluarTrayecto(viajeLlano());
  const chica = evaluarTrayecto({ ...viajeLlano(), P: aplicarCoche(P, { ...cocheDefecto(P), bateriaKwh: 50 }) });
  // la energía en kWh es la misma; el % gastado, 72/50 veces mayor
  cerca(chica.central.kwh, base.central.kwh, 1e-9);
  cerca(95 - chica.central.socFin, (95 - base.central.socFin) * (72 / 50), 1e-9);
  cerca(95 - chica.adverso.socFin, (95 - base.adverso.socFin) * (72 / 50), 1e-9);
  assert.ok(chica.central.socFin < base.central.socFin);
  // con 72 kWh llega con margen; con 50 baja del 10 % en el camino: carga necesaria, y el hueco coincide con lo que falta
  assert.equal(base.veredicto, "sin_carga");
  assert.equal(chica.veredicto, "necesaria");
  cerca(chica.hueco, 10 - chica.central.socMin, 1e-9);
});

test("el factor de consumo de la ficha llega al motor: con 1 es exactamente el de antes; con 1,1 gasta un 10 % más en tracción", () => {
  const sim = (extra) => simular({ ...viajeLlano(), ...extra });
  assert.deepEqual(sim({ factorConsumo: 1 }).socNodo, sim({}).socNodo);
  cerca(sim({ factorConsumo: 1.1 }).kwh, sim({}).kwh * 1.1, 1e-9);
});

function falsas({ km = 250 } = {}) {
  const obtenerTrayecto = async (origen, destino) => ({
    tramos: tramosSinteticos(km, { clase: "autopista", v: 100 }).map((t, i, l) => ({ ...t, lat: 43 - (i / l.length) * 2.5, lon: -3 })),
    km, puntos: [[origen.lat, origen.lon], [destino.lat, destino.lon]], sinLimiteKm: 0, avisos: [],
  });
  const obtenerMeteo = async () => meteoFija({ T: 10 });
  return (Pcoche) => ({ P: Pcoche, obtenerTrayecto, obtenerMeteo, ahoraMs: AHORA, cache: null });
}
const entrada = (extra = {}) => ({ origen: A, destino: B, idaYVuelta: false, salidaMs: SALIDA, soc0: 95, modo: "normal", ocupantes: 0, equipajeKg: 50, minimo: 0, ...extra });

test("calcularViaje con la ficha: batería y factor cambian el resultado; la entrada lleva el nombre solo para el texto", async () => {
  const deps = falsas();
  const base = await calcularViaje(entrada(), deps(P));
  const chica = await calcularViaje(entrada({ factorConsumo: 1.1, coche: "  Mi   coche " }), deps(aplicarCoche(P, { ...cocheDefecto(P), bateriaKwh: 56 })));
  assert.equal(base.entrada.coche, null);
  assert.equal(chica.entrada.coche, "Mi coche");
  assert.equal(chica.entrada.factorConsumo, 1.1);
  const b = base.trayectos[0].evaluacion.central, c = chica.trayectos[0].evaluacion.central;
  cerca(c.kwh, b.kwh * 1.1, b.kwh * 1e-9);
  cerca(95 - c.socFin, ((95 - b.socFin) * 1.1 * 72) / 56, 1e-9);
  // la entrada normaliza el nombre
  assert.equal(normalizarEntrada({ ...entrada(), coche: 7 }, AHORA).coche, null);
  assert.equal(normalizarEntrada({ ...entrada(), coche: "   " }, AHORA).coche, null);
});

// ------------------------------------------------------------------------------------------------ la curva escalada

test("escalarCurva: con 150 kW (o sin dato) es la misma curva; con otra potencia escala los kW y deja los %", () => {
  assert.equal(escalarCurva(CURVA, 150), CURVA);
  assert.equal(escalarCurva(CURVA, undefined), CURVA);
  assert.equal(escalarCurva(CURVA, null), CURVA);
  const doble = escalarCurva(CURVA, 300);
  assert.deepEqual(doble.puntos.map(([p]) => p), CURVA.puntos.map(([p]) => p));
  doble.puntos.forEach(([, kw], i) => assert.equal(kw, CURVA.puntos[i][1] * 2));
  assert.equal(doble.coche, CURVA.coche, "el resto del objeto sigue");
  assert.equal(CURVA.puntos[3][1], 150, "no toca la original");
  // también acepta la lista [[%, kW]...]
  assert.deepEqual(escalarCurva([[0, 30], [100, 90]], 75), [[0, 15], [100, 45]]);
  assert.throws(() => escalarCurva(CURVA, 0), /positiva/);
});

test("con 300 kW, de 10 a 80 % sin tope en el cargador son la mitad de minutos que con 150; con 100 kW, más (×1,5)", () => {
  const bat = P.bateria_util;
  const m150 = minutosCarga({ curva: CURVA, bateria: bat, potenciaKw: null, desde: 10, hasta: 80 });
  cerca(m150, 34.1, 0.05, "10→80 % con la curva del C-HR+ (CONTRATO: 34,1 min)");
  const m300 = minutosCarga({ curva: escalarCurva(CURVA, 300), bateria: bat, potenciaKw: null, desde: 10, hasta: 80 });
  const m100 = minutosCarga({ curva: escalarCurva(CURVA, 100), bateria: bat, potenciaKw: null, desde: 10, hasta: 80 });
  cerca(m300, m150 / 2, m150 * 1e-12);
  cerca(m100, m150 * 1.5, m150 * 1e-12);
  assert.ok(m100 > m150 && m300 < m150);
});

test("después de escalar, el tope del cargador sigue mandando", () => {
  const bat = P.bateria_util;
  // un coche de 300 kW en un cargador de 50 kW tarda lo mismo que el de 150: manda el cargador (la curva no baja de 51 kW entre 10 y 80 %)
  const con = (kwCoche) => minutosCarga({ curva: escalarCurva(CURVA, kwCoche), bateria: bat, potenciaKw: 50, desde: 10, hasta: 80 });
  cerca(con(300), con(150), 1e-9);
  cerca(con(150), ((70 * bat) / 100 / 0.95 / 50) * 60, 1e-9);
  // un coche de 100 kW en un cargador de 350: manda el coche; en uno de 60 kW, el mínimo de los dos en cada punto
  const pts100 = puntosCurva(escalarCurva(CURVA, 100));
  assert.equal(potenciaCarga(pts100, 350, 15), 100);
  assert.equal(potenciaCarga(pts100, 60, 15), 60);
  cerca(potenciaCarga(pts100, 60, 80), Math.min(60, potenciaCarga(puntosCurva(CURVA), null, 80) * (100 / 150)), 1e-9);
  // un cargador de 150 kW frena a un coche de 400 kW
  assert.equal(potenciaCarga(puntosCurva(escalarCurva(CURVA, 400)), 150, 15), 150);
});

// Viaje de 250 km llano con cargadores de 150 kW cada 40 km, para comparar planes
function viajeConCargadores(P2) {
  const tramos = tramosSinteticos(250, { clase: "autopista", v: 100 }).map((t) => ({ ...t, lat: 43 - (t.km0 + t.L / 2000) / 111.195, lon: -3 }));
  const sinPrecios = { toyota_go: null, toyota_active: null, toyota_activeplus: null, zunder_app: null, tesla_app: null };
  const cargadores = [60, 100, 140, 180, 220].map((km) => ({
    id: `c${km}`, nombre: `Cargador ${km}`, operador: "Prueba", lat: 43 - km / 111.195, lon: -3, via: "x", potenciaKw: 350, tomasCc: 4, precios: { ...sinPrecios, toyota_go: 0.6 },
  }));
  const central = simular({ tramos, P: P2, velocidad: { modo: "normal" }, meteo: meteoFija({ T: 10 }), salidaMs: SALIDA, soc0: 60, masaKg: masa(P) });
  const viaje = { entrada: { minimo: 0 }, trayectos: [{ id: "ida", tramos, km: 250, evaluacion: { central } }] };
  return { viaje, cargadores };
}

test("con los valores por defecto el plan de carga es exactamente el de antes (la ficha del C-HR+ no cambia ninguna cifra)", () => {
  const { viaje, cargadores } = viajeConCargadores(P);
  const antes = planificarViaje(viaje, { cargadores, curva: CURVA, P }, { pago: "toyota_go" });
  assert.ok(antes.ida.paradas.length >= 1, "el caso lleva paradas");
  const coche = cocheDefecto(P);
  const ahora = planificarViaje(viaje, { cargadores, curva: CURVA, P: aplicarCoche(P, coche), cargaMaxKw: coche.cargaMaxKw }, { pago: "toyota_go" });
  assert.deepEqual(ahora, antes);
});

test("planificarViaje con 300 kW de carga máxima: se carga más rápido (la curva escalada); con 100 kW, más lento", () => {
  const { viaje, cargadores } = viajeConCargadores(P);
  const plan = (kw) => planificarViaje(viaje, { cargadores, curva: CURVA, P, cargaMaxKw: kw }, { pago: "toyota_go" }).ida;
  const normal = plan(150), rapido = plan(300), lento = plan(100);
  assert.ok(rapido.minutosCargar < normal.minutosCargar, `${rapido.minutosCargar} < ${normal.minutosCargar}`);
  assert.ok(lento.minutosCargar > normal.minutosCargar, `${lento.minutosCargar} > ${normal.minutosCargar}`);
});

test("planificarViaje con la batería de la ficha: el % con paradas se reconstruye con esa batería", () => {
  const coche = { ...cocheDefecto(P), bateriaKwh: 50 };
  const P50 = aplicarCoche(P, coche);
  const { viaje, cargadores } = viajeConCargadores(P50);
  const estado = planificarViaje(viaje, { cargadores, curva: CURVA, P: P50, cargaMaxKw: 150 }, { pago: "toyota_go" });
  const plan = estado.ida;
  assert.ok(plan.paradas.length >= 1);
  const p = plan.paradas[0];
  cerca(p.kwhBateria, ((p.salePct - p.llegaPct) * 50) / 100, 1e-9, "kWh con la batería de la ficha");
  cerca(p.minutosCarga, minutosCarga({ curva: CURVA, bateria: 50, potenciaKw: 350, desde: p.llegaPct, hasta: p.salePct }), 1e-9);
});

// ------------------------------------------------------------------------------------------------ textos y correo

test("la línea compacta y la del resultado", () => {
  assert.equal(sn(lineaCoche(cocheDefecto(P))), "Mi coche: Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026 · 72 kWh · consumo 1 · carga hasta 150 kW");
  assert.equal(sn(lineaCoche(leerCoche({ ...FICHA, marca: "Renault", modelo: "5", version: "Iconic", bateriaKwh: 56.5 }, P))), "Mi coche: Renault 5 Iconic · 56,5 kWh · consumo 1,1 · carga hasta 100 kW");
  assert.equal(textoCoche({ coche: "Toyota C-HR+ Electric 350", factorConsumo: 1.1 }), "Coche: Toyota C-HR+ Electric 350, consumo ×1,1.");
  assert.equal(textoCoche({ coche: null, factorConsumo: 0.9 }), "Coche: consumo ×0,9.");
  assert.equal(textoCoche({ coche: "Toyota C-HR+", factorConsumo: 1 }), null, "con factor 1 no sale nada");
  assert.equal(textoCoche({ coche: "X" }), null);
  assert.equal(numeroCorto(1), "1");
  assert.equal(numeroCorto(1234.5), "1234,5");
});

const desmontar = (url) => {
  const m = /^mailto:([^?]+)\?subject=([^&]*)&body=(.*)$/s.exec(url);
  assert.ok(m, url);
  return { para: m[1], asunto: decodeURIComponent(m[2]), cuerpo: decodeURIComponent(m[3]) };
};

test("«Contar cómo funciona este cargador» rellena el modelo con «Marca Modelo Versión Año» de la ficha y su carga máxima, y nada más del usuario", () => {
  const cargador = { id: "x", nombre: "Pardilla", operador: "Moeve", lat: 41.7, lon: -3.6, potenciaKw: 150, tomasCc: 1 };
  const con = desmontar(correoCargador({ cargador, precio: 0.6, pago: "toyota_go", fecha: "2026-11-28", coche: { ...cocheDefecto(P), factor: 1.3 } })).cuerpo;
  assert.ok(con.split("\n").includes("Potencia máxima que recibió tu coche (kW) y modelo de coche: Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026 (carga hasta 150 kW)"));
  // ni la batería ni el factor salen
  assert.ok(!con.includes("72 kWh") && !/1,3/.test(con));
  const otro = desmontar(correoCargador({ cargador, precio: 0.6, pago: "toyota_go", fecha: "2026-11-28", coche: { nombre: "Mi\ncoche & Cía", cargaMaxKw: 100.5 } }));
  assert.ok(otro.cuerpo.split("\n").includes("Potencia máxima que recibió tu coche (kW) y modelo de coche: Mi coche & Cía (carga hasta 100,5 kW)"));
  assert.ok(!/[ \n«»]/.test(correoCargador({ cargador, pago: "directo", coche: { nombre: "Mi coche", cargaMaxKw: 100 } })), "bien codificado");
  // sin ficha, la plantilla de siempre
  const sin = desmontar(correoCargador({ cargador, precio: 0.6, pago: "toyota_go", fecha: "2026-11-28" })).cuerpo;
  assert.ok(sin.split("\n").includes("Potencia máxima que recibió tu coche (kW) y modelo de coche:"));
  // la página lo pide con la ficha en uso
  // (tras «Continuar» sin elegir coche, el correo va sin coche: la plantilla de siempre)
  assert.match(readFileSync(join(raiz, "js", "app.js"), "utf8"), /correoCargador\(\{ cargador, precio, pago: [^}]*aprox, coche: sinCoche \? undefined : coche \}\)/);
});

// ------------------------------------------------------------------------------------------------ línea de órdenes

const args = (...a) => leerArgumentos(["--origen", "1,2", "--destino", "3,4", "--salida", "2027-01-01 08:00", ...a]);

test("CLI: --bateria, --carga-max, --marca, --modelo, --version y --coche se leen; sin ellos, el C-HR+ Electric 250; fuera de rango es un error", () => {
  assert.deepEqual(cocheDeArgumentos(args(), P), cocheDefecto(P));
  const a = args("--bateria", "56", "--factor", "1.1", "--carga-max", "100", "--coche", "Mi coche");
  assert.equal(a["carga-max"], "100");
  assert.deepEqual(cocheDeArgumentos(a, P), { ...cocheDefecto(P), anio: null, id: null, nombre: "Mi coche", bateriaKwh: 56, factor: 1.1, cargaMaxKw: 100 });
  assert.equal(cocheDeArgumentos(args("--bateria", "56,5"), P).bateriaKwh, 56.5);
  assert.throws(() => cocheDeArgumentos(args("--bateria", "10"), P), /--bateria: Batería disponible: tiene que estar entre 15 y 200/);
  assert.throws(() => cocheDeArgumentos(args("--factor", "3"), P), /--factor: Factor de consumo/);
  assert.throws(() => cocheDeArgumentos(args("--carga-max", "500"), P), /--carga-max: Potencia máxima de carga rápida/);
  assert.throws(() => cocheDeArgumentos(args("--bateria", "mucha"), P), /--bateria: «mucha» no es un número/);
  assert.throws(() => leerArgumentos(["--carga", "100"]), /Opción desconocida/);
  // identidad: --marca, --modelo y --version (de 1 a 30 caracteres) dan «Marca Modelo Versión»; la que falte de marca o modelo es la del C-HR+
  const b = cocheDeArgumentos(args("--marca", "Renault", "--modelo", "5", "--version", "Iconic"), P);
  assert.deepEqual([b.marca, b.modelo, b.version, b.nombre], ["Renault", "5", "Iconic", "Renault 5 Iconic"]);
  assert.equal(cocheDeArgumentos(args("--version", "Electric 350"), P).nombre, "Toyota C-HR+ Electric 350");
  assert.equal(cocheDeArgumentos(args("--marca", "Renault", "--coche", "Mi R5"), P).nombre, "Mi R5", "--coche, texto libre, manda");
  assert.throws(() => cocheDeArgumentos(args("--marca", "   "), P), /--marca: Marca: obligatoria\./);
  assert.throws(() => cocheDeArgumentos(args("--modelo", "x".repeat(41)), P), /--modelo: Modelo: como mucho 40 caracteres\./);
  assert.throws(() => cocheDeArgumentos(args("--version", ""), P), /--version: Versión: obligatoria\./);
  // el nombre llega a la entrada solo para el texto del resultado, no al cálculo
  assert.equal(entradaDeArgumentos(a).coche, "Mi coche");
  assert.equal(entradaDeArgumentos(args("--marca", "Renault", "--modelo", "5", "--version", "Iconic")).coche, "Renault 5 Iconic");
  assert.equal(entradaDeArgumentos(args()).coche, null);
  assert.equal(entradaDeArgumentos(a).factorConsumo, 1.1);
});

test("CLI: la ayuda explica los flags nuevos", () => {
  const ayuda = execFileSync(process.execPath, [join(raiz, "cli", "calcular.mjs"), "--ayuda"], { encoding: "utf8" });
  for (const x of ["--bateria N", "--carga-max N", "--marca", "--modelo", "--version", "--coche \"nombre\"", "--factor N", "1,1 = un 10 % más", "0,9 = un 10 % menos"]) assert.ok(ayuda.includes(x), x);
});

// ------------------------------------------------------------------------------------------------ la página

test("index.html: la ficha «Mi coche» con Marca, Modelo, Versión, Año y sus tres números, el botón «Guardar mi coche» y «Cambiar»; el factor ya no está en el formulario del viaje", () => {
  const html = readFileSync(join(raiz, "index.html"), "utf8");
  for (const id of ["coche-ficha", "coche-sel-marca", "coche-sel-modelo", "coche-sel-version", "coche-sel-anio", "coche-bateria", "coche-factor", "coche-carga", "coche-cambiar", "coche-linea", "coche-guardar"]) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.includes("Guardar mi coche"));
  assert.ok(html.includes("1 = gasta como un C-HR+; 1,1 = un 10 % más; 0,9 = un 10 % menos."));
  assert.ok(html.indexOf('id="mi-coche"') < html.indexOf('id="formulario"'), "la ficha va antes del formulario");
  assert.ok(!html.includes('id="factor"') && !html.includes('for="factor"') && !html.includes("ayuda-factor"));
  assert.ok(html.includes("tu coche"), "el pie dice que el coche se guarda solo en el navegador");
  assert.ok(html.indexOf('id="ayuda-coche-factor"') > 0);
  // orden de la ficha: arriba los selectores Marca, Modelo, Año y Versión (lista cerrada: ya no hay modo manual); debajo «Batería y consumo» con batería, carga rápida y factor
  assert.ok(!html.includes('id="coche-manual"') && !html.includes('id="coche-a-lista"') && !/<input id="coche-(marca|modelo|version|anio)"/.test(html), "sin modo manual");
  const orden = ["coche-sel-marca", "coche-sel-modelo", "coche-sel-anio", "coche-sel-version", "coche-acabado", "coche-no-esta", "Batería y consumo", "id=\"coche-bateria\"", "id=\"coche-carga\"", "id=\"coche-factor\"", "id=\"coche-ajuste\""].map((x) => html.indexOf(x));
  assert.ok(orden.every((n, i) => n > 0 && (i === 0 || n > orden[i - 1])), `orden ${orden}`);
  assert.ok(!html.includes('id="coche-nombre"') && !html.includes("Nombre del coche"));
  // la batería «Mi coche» no choca con «Batería al salir» (#bateria)
  assert.equal(html.split('id="bateria"').length, 2);
});

// ------------------------------------------------------------------------------------------------ acabado (opcional, de lista cerrada; solo para reconocer el coche)

test("acabado: se guarda en la ficha, sale en la línea después de la versión y no cambia el nombre, ni los números, ni los parámetros", () => {
  const base = cocheDefecto(P);
  const v = validarCoche({ marca: "Toyota", modelo: "C-HR+", version: VERSION_DEFECTO, anio: 2026, id: ID_DEFECTO, acabado: " Advance ", bateriaKwh: 72, factor: 1, cargaMaxKw: 150 });
  assert.deepEqual(v.errores, []);
  assert.equal(v.coche.acabado, "Advance");
  // todo lo demás es idéntico a la ficha sin acabado: nombre, números y parámetros del cálculo
  const { acabado, ...resto } = v.coche;
  assert.deepEqual(resto, base);
  assert.equal(v.coche.nombre, base.nombre, "el nombre (el de los cálculos y el del correo del cargador) no lleva el acabado");
  assert.equal(aplicarCoche(P, v.coche), aplicarCoche(P, base));
  // sin acabado, la ficha no tiene el campo y la línea es la de siempre
  assert.ok(!("acabado" in base) && !("acabado" in validarCoche({ marca: "Toyota", modelo: "C-HR+", version: VERSION_DEFECTO, anio: 2026, id: ID_DEFECTO, bateriaKwh: 72, factor: 1, cargaMaxKw: 150 }).coche));
  assert.equal(sn(lineaCoche(base)), "Mi coche: Toyota C-HR+ Electric 250 · 77 kWh · 4x2 2026 · 72 kWh · consumo 1 · carga hasta 150 kW");
  // con acabado: detrás de la versión, entre paréntesis, antes del año
  assert.equal(sn(lineaCoche(v.coche)), "Mi coche: Toyota C-HR+ Electric 250 · 77 kWh · 4x2 (Advance) 2026 · 72 kWh · consumo 1 · carga hasta 150 kW");
  // guardado y leído de vuelta
  const g = JSON.parse(JSON.stringify(guardadoDeCoche(v.coche)));
  assert.equal(g.acabado, "Advance");
  assert.deepEqual(leerCoche(g, P), v.coche);
  assert.ok(!("acabado" in guardadoDeCoche(base)));
  // un acabado roto o demasiado largo se lee como sin indicar
  assert.ok(!("acabado" in leerCoche({ ...g, acabado: "x".repeat(ACABADO_MAX + 1) }, P)));
  assert.ok(!("acabado" in leerCoche({ ...g, acabado: 7 }, P)));
  assert.equal(acabadoValido("  Spirit \n"), "Spirit");
  assert.equal(validarCoche({ marca: "A", modelo: "B", version: "C", acabado: "x".repeat(ACABADO_MAX + 1), bateriaKwh: 50, factor: 1, cargaMaxKw: 100 }).errores[0].campo, "acabado");
});

test("acabado: no va en el correo «Contar cómo funciona este cargador» (sigue solo el nombre del coche y su carga máxima)", () => {
  const cargador = { id: "x", nombre: "Cargador X", operador: "Op", lat: 43.2, lon: -2.9, potenciaKw: 150, tomasCc: 4 };
  const con = { ...cocheDefecto(P), acabado: "Advance" };
  const cuerpo = (c) => decodeURIComponent(correoCargador({ cargador, precio: 0.6, pago: "directo", fecha: "2026-11-28", coche: c }).split("body=")[1]);
  assert.equal(cuerpo(con), cuerpo(cocheDefecto(P)), "el mismo correo con y sin acabado");
  assert.ok(!/Advance|acabado/i.test(cuerpo(con)));
  assert.match(cuerpo(con), /modelo de coche: Toyota C-HR\+ Electric 250 · 77 kWh · 4x2 2026 \(carga hasta 150 kW\)/);
});
