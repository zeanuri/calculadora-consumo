// Pruebas de los puntos intermedios («Pasando por»), sin red: ruta (cuerpo de /route, privacidad, caché, errores),
// cálculo del viaje (solo en la ida), textos, guardado del formulario, línea de órdenes y marcadores del mapa.
//   node --test tests/intermedios.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  obtenerTrayecto, vaciarCacheMemoria, ErrorRuta, decodificarPolyline, haversineM, peticionNodo, claveRuta, MAX_POR,
} from "../js/ruta.js";
import { PREFIJO, ZONA_EXTREMOS_M } from "../js/contrato.js";
import { calcularViaje, normalizarEntrada, ErrorCalculo } from "../js/calculo.js";
import { parametros, tramosSinteticos } from "../js/motor.js";
import { instanteMadrid } from "../js/meteo.js";
import { tituloTrayecto, textoPor, NOTA_CONSUMO } from "../js/vista.js";
import { guardadoDeFormulario, leerGuardado, puntosPorDelFormulario } from "../js/formulario.js";
import { mostrarRuta } from "../js/mapa.js";
import { leerArgumentos, entradaDeArgumentos, lugar } from "../cli/calcular.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const BURGOS = JSON.parse(readFileSync(join(aqui, "grabadas", "ruta_bilbao_burgos.json"), "utf8"));
const P = parametros(JSON.parse(readFileSync(join(aqui, "..", "datos", "vehiculo.json"), "utf8")));
const PTS = decodificarPolyline(BURGOS.valhalla.route.trip.legs[0].shape);
// Dos puntos públicos sobre la ruta grabada Bilbao → Burgos (a un tercio y a dos tercios)
const POR1 = { lat: PTS[Math.floor(PTS.length / 3)][0], lon: PTS[Math.floor(PTS.length / 3)][1], nombre: "Primero" };
const POR2 = { lat: PTS[Math.floor((2 * PTS.length) / 3)][0], lon: PTS[Math.floor((2 * PTS.length) / 3)][1], nombre: "Segundo" };
const r3 = (x) => Math.round(x * 1000) / 1000;
const decimales = (txt) => (txt.split(".")[1] ?? "").length;

beforeEach(() => vaciarCacheMemoria());

// ---- infraestructura: Valhalla y Open-Meteo falsos que sirven la ruta grabada y alturas inventadas
function servidor({ antes } = {}) {
  const llamadas = [];
  const f = async (url, init = {}) => {
    const reg = { url: String(url), cuerpo: init.body ? JSON.parse(init.body) : null };
    llamadas.push(reg);
    const forzada = antes?.(reg, llamadas);
    if (forzada) return forzada;
    if (reg.url.endsWith("/height")) return new Response(JSON.stringify({ height: reg.cuerpo.shape.map(() => 500) }));
    if (reg.url.includes("/route")) return new Response(JSON.stringify(BURGOS.valhalla.route));
    if (reg.url.includes("/trace_attributes")) return new Response(JSON.stringify(BURGOS.valhalla.trace));
    if (reg.url.includes("elevation")) {
      const n = new globalThis.URL(reg.url).searchParams.get("latitude").split(",").length;
      return new Response(JSON.stringify({ elevation: Array(n).fill(500) }));
    }
    return new Response("?", { status: 404 });
  };
  return { fetch: f, llamadas };
}
const sinEsperas = async () => {};
const respuesta442 = () => new Response(JSON.stringify({ error_code: 442, error: "No path could be found for input", status_code: 400 }), { status: 400 });
const esRuta = (l) => l.url.endsWith("/route");
const opciones = (fetch, extra = {}) => ({ fetch, esperar: sinEsperas, cache: null, ...extra });
const O = BURGOS.origen, D = BURGOS.destino;

class Almacen {
  constructor() { this.d = new Map(); }
  get length() { return this.d.size; }
  key(i) { return [...this.d.keys()][i] ?? null; }
  getItem(k) { return this.d.has(k) ? this.d.get(k) : null; }
  setItem(k, v) { this.d.set(k, String(v)); }
  removeItem(k) { this.d.delete(k); }
}

// ------------------------------------------------------------------------------------------ ruta: cuerpo de /route

test("/route con 1 punto intermedio: «through» en medio, con 3 decimales, y el resto del proceso igual", async () => {
  const { fetch, llamadas } = servidor();
  const r = await obtenerTrayecto(O, D, opciones(fetch, { por: [POR1] }));
  const ruta = llamadas.find(esRuta);
  assert.deepEqual(ruta.cuerpo.locations, [
    { lat: 43.263, lon: -2.935 },
    { lat: r3(POR1.lat), lon: r3(POR1.lon), type: "through" },
    { lat: 42.34, lon: -3.704 },
  ]);
  assert.ok(!("nombre" in ruta.cuerpo.locations[1]), "el nombre del punto no sale a Valhalla");
  assert.equal(ruta.cuerpo.costing_options.auto.use_ferry, 0);
  // /trace_attributes y /height siguen sobre la forma completa
  const traza = llamadas.find((l) => l.url.endsWith("/trace_attributes"));
  assert.equal(traza.cuerpo.encoded_polyline, BURGOS.valhalla.route.trip.legs[0].shape);
  assert.ok(llamadas.some((l) => l.url.endsWith("/height")));
  assert.ok(Math.abs(r.km - 161.108) < 0.5);
});

test("/route con 2 puntos intermedios: en orden origen → 1 → 2 → destino", async () => {
  const { fetch, llamadas } = servidor();
  await obtenerTrayecto(O, D, opciones(fetch, { por: [POR1, POR2] }));
  const loc = llamadas.find(esRuta).cuerpo.locations;
  assert.equal(loc.length, 4);
  assert.deepEqual(loc.map((l) => l.type), [undefined, "through", "through", undefined]);
  assert.deepEqual([loc[1].lat, loc[2].lat], [r3(POR1.lat), r3(POR2.lat)]);
});

test("sin puntos intermedios el cuerpo de /route es el de siempre (sin «type»)", async () => {
  for (const por of [undefined, []]) {
    vaciarCacheMemoria();
    const { fetch, llamadas } = servidor();
    await obtenerTrayecto(O, D, opciones(fetch, por === undefined ? {} : { por }));
    assert.deepEqual(llamadas.find(esRuta).cuerpo.locations, [{ lat: 43.263, lon: -2.935 }, { lat: 42.34, lon: -3.704 }]);
  }
});

test("más de 2 puntos intermedios: error antes de pedir nada", async () => {
  const { fetch, llamadas } = servidor();
  await assert.rejects(obtenerTrayecto(O, D, opciones(fetch, { por: [POR1, POR2, POR1] })),
    (e) => e instanceof ErrorRuta && /Como mucho 2 puntos intermedios/.test(e.mensaje));
  assert.equal(llamadas.length, 0);
  assert.equal(MAX_POR, 2);
  await assert.rejects(obtenerTrayecto(O, D, opciones(fetch, { por: [{ lat: NaN, lon: 1 }] })), /punto intermedio 1/);
});

test("una respuesta con varias etapas se rechaza (no se usa media ruta)", async () => {
  const dosEtapas = { trip: { ...BURGOS.valhalla.route.trip, legs: [BURGOS.valhalla.route.trip.legs[0], BURGOS.valhalla.route.trip.legs[0]] } };
  const { fetch } = servidor({ antes: (reg) => (esRuta(reg) ? new Response(JSON.stringify(dosEtapas)) : null) });
  await assert.rejects(obtenerTrayecto(O, D, opciones(fetch, { por: [POR1] })), (e) => e.servicio === "valhalla" && /varias etapas/.test(e.mensaje));
});

// ------------------------------------------------------------------------------------------ ruta: privacidad

test("peticionNodo: a ≤ 2 km de un punto intermedio, 3 decimales; lejos de todo, 4", () => {
  const origen = { lat: 43.0, lon: -3.0 }, destino = { lat: 44.0, lon: -4.0 }, por = [{ lat: 43.5, lon: -3.5 }];
  const nd = (d, lat, lon) => ({ d, lat, lon });
  assert.equal(peticionNodo(nd(50000, 43.51234567, -3.51234567), 100000, origen, destino, []).texto, "43.5123,-3.5123");
  assert.equal(peticionNodo(nd(50000, 43.51234567, -3.51234567), 100000, origen, destino, por).texto, "43.512,-3.512");
  assert.equal(peticionNodo(nd(50000, 43.6, -3.6), 100000, origen, destino, por).texto, "43.6000,-3.6000");   // a ~14 km
  // a uno y otro lado del límite de 2 km
  const dentro = { lat: 43.5 + 1900 / 111195, lon: -3.5 }, fuera = { lat: 43.5 + 2100 / 111195, lon: -3.5 };
  assert.ok(haversineM([dentro.lat, dentro.lon], [43.5, -3.5]) < ZONA_EXTREMOS_M);
  assert.ok(haversineM([fuera.lat, fuera.lon], [43.5, -3.5]) > ZONA_EXTREMOS_M);
  assert.equal(decimales(peticionNodo(nd(50000, dentro.lat, dentro.lon), 100000, origen, destino, por).texto.split(",")[0]), 3);
  assert.equal(decimales(peticionNodo(nd(50000, fuera.lat, fuera.lon), 100000, origen, destino, por).texto.split(",")[0]), 4);
});

test("altitud de reserva con un punto intermedio: sus alrededores (≤ 2 km) van con 3 decimales, el resto con 4", async () => {
  const sinHeight = (l) => (l.url.endsWith("/height") ? new Response("{}", { status: 400 }) : null);
  const pares = (llamadas) => llamadas.filter((l) => l.url.includes("elevation")).flatMap((l) => {
    const s = new globalThis.URL(l.url).searchParams;
    const la = s.get("latitude").split(","), lo = s.get("longitude").split(",");
    return la.map((a, i) => [a, lo[i]]);
  });
  const cercaDe = ([a, b]) => haversineM([+a, +b], [POR1.lat, POR1.lon]) <= ZONA_EXTREMOS_M;
  const con = servidor({ antes: sinHeight });
  await obtenerTrayecto(O, D, opciones(con.fetch, { por: [POR1] }));
  const p = pares(con.llamadas);
  const cerca = p.filter(cercaDe);
  assert.ok(cerca.length >= 2, `puntos cerca del intermedio: ${cerca.length}`);
  assert.ok(cerca.every(([a, b]) => decimales(a) <= 3 && decimales(b) <= 3), "a ≤ 2 km del intermedio, 3 decimales");
  assert.ok(p.some(([a]) => decimales(a) === 4), "el resto va con 4");
  assert.ok(p.filter(([a, b]) => decimales(a) === 4 || decimales(b) === 4).every((x) => !cercaDe(x)));
  // sin el intermedio, esos mismos puntos habrían ido con 4 decimales
  vaciarCacheMemoria();
  const sin = servidor({ antes: sinHeight });
  await obtenerTrayecto(O, D, opciones(sin.fetch));
  assert.ok(pares(sin.llamadas).filter(cercaDe).some(([a]) => decimales(a) === 4));
});

test("/height con un punto intermedio: ningún punto cercano al intermedio con más de 3 decimales", async () => {
  const { fetch, llamadas } = servidor();
  await obtenerTrayecto(O, D, opciones(fetch, { por: [POR1] }));
  const forma = llamadas.find((l) => l.url.endsWith("/height")).cuerpo.shape;
  const cerca = forma.filter((p) => haversineM([p.lat, p.lon], [POR1.lat, POR1.lon]) <= ZONA_EXTREMOS_M);
  assert.ok(cerca.length >= 2);
  assert.ok(cerca.every((p) => p.lat === r3(p.lat) && p.lon === r3(p.lon)));
  // los de lejos conservan 4 decimales (no todos se redondean a 3)
  assert.ok(forma.some((p) => p.lat !== r3(p.lat)));
});

// ------------------------------------------------------------------------------------------ ruta: caché

test("claveRuta: sin intermedios es la de siempre; con intermedios, otra, y el orden cuenta", () => {
  assert.equal(claveRuta(O, D), "43.263,-2.935>42.340,-3.704");
  assert.equal(claveRuta(O, D, []), claveRuta(O, D));
  const a = claveRuta(O, D, [POR1]), b = claveRuta(O, D, [POR2]), c = claveRuta(O, D, [POR1, POR2]), d = claveRuta(O, D, [POR2, POR1]);
  assert.equal(new Set([claveRuta(O, D), a, b, c, d]).size, 5);
  assert.ok(a.startsWith("43.263,-2.935>") && a.endsWith(">42.340,-3.704"));
});

test("caché: con puntos distintos, ruta distinta; con los mismos, sin red", async () => {
  const alm = new Almacen();
  const { fetch, llamadas } = servidor();
  await obtenerTrayecto(O, D, { fetch, esperar: sinEsperas, cache: alm, por: [POR1] });
  await obtenerTrayecto(O, D, { fetch, esperar: sinEsperas, cache: alm, por: [POR2] });
  await obtenerTrayecto(O, D, { fetch, esperar: sinEsperas, cache: alm });
  assert.equal(llamadas.filter(esRuta).length, 3, "tres rutas distintas, tres peticiones");
  assert.equal([...alm.d.keys()].filter((k) => k.startsWith(`${PREFIJO}ruta:`)).length, 3);
  vaciarCacheMemoria();
  const sinRed = async () => { throw new Error("no debería haber red"); };
  await obtenerTrayecto(O, D, { fetch: sinRed, esperar: sinEsperas, cache: alm, por: [POR1] });
  await obtenerTrayecto(O, D, { fetch: sinRed, esperar: sinEsperas, cache: alm, por: [POR2] });
});

// ------------------------------------------------------------------------------------------ ruta: errores que nombran el punto

test("sin ruta por el único punto intermedio: el mensaje lo nombra", async () => {
  const { fetch } = servidor({ antes: (reg) => (esRuta(reg) ? respuesta442() : null) });
  await assert.rejects(obtenerTrayecto(O, D, opciones(fetch, { por: [{ ...POR1, nombre: "Miranda de Ebro" }] })), (e) => {
    assert.ok(e instanceof ErrorRuta);
    assert.equal(e.servicio, "valhalla");
    assert.match(e.mensaje, /pase por «Miranda de Ebro»/);
    assert.equal(e.punto, 0);
    return true;
  });
});

test("sin ruta con dos puntos: una petición de más y se nombra el culpable (segundo, o primero)", async () => {
  // El segundo falla: la ruta solo con el primero sí existe
  let s = servidor({ antes: (reg) => (esRuta(reg) && reg.cuerpo.locations.length === 4 ? respuesta442() : null) });
  await assert.rejects(obtenerTrayecto(O, D, opciones(s.fetch, { por: [{ ...POR1, nombre: "Uno" }, { ...POR2, nombre: "Dos" }] })), (e) => {
    assert.match(e.mensaje, /«Dos»/);
    assert.doesNotMatch(e.mensaje, /«Uno»/);
    assert.equal(e.punto, 1);
    return true;
  });
  const probada = s.llamadas.filter(esRuta);
  assert.equal(probada.length, 2);
  assert.deepEqual(probada[1].cuerpo.locations.map((l) => l.type), [undefined, "through", undefined]);
  assert.ok(!("nombre" in probada[1].cuerpo.locations[1]));

  // Falla ya con el primero: se nombra el primero
  vaciarCacheMemoria();
  s = servidor({ antes: (reg) => (esRuta(reg) ? respuesta442() : null) });
  await assert.rejects(obtenerTrayecto(O, D, opciones(s.fetch, { por: [{ ...POR1, nombre: "Uno" }, { ...POR2, nombre: "Dos" }] })), (e) => {
    assert.match(e.mensaje, /«Uno»/);
    assert.equal(e.punto, 0);
    return true;
  });
});

test("sin puntos intermedios el error de «sin ruta» no cambia", async () => {
  const { fetch, llamadas } = servidor({ antes: (reg) => (esRuta(reg) ? respuesta442() : null) });
  await assert.rejects(obtenerTrayecto(O, D, opciones(fetch)), (e) => /No hay ruta por carretera entre esos dos puntos/.test(e.mensaje));
  assert.equal(llamadas.length, 1);
});

// ------------------------------------------------------------------------------------------ cálculo del viaje

const AHORA = Date.UTC(2026, 10, 27, 12, 0);
const SALIDA = instanteMadrid("2026-11-28T08:00");
const VUELTA = instanteMadrid("2026-11-28T17:00");
const A = { lat: 43.2627, lon: -2.9349, nombre: "Bilbao" };
const B = { lat: 42.3407, lon: -3.7048, nombre: "Burgos" };
const L1 = { lat: 42.9, lon: -3.0, nombre: "Orduña" };
const L2 = { lat: 42.6, lon: -3.3, nombre: "Pancorbo" };
const entrada = (extra = {}) => ({
  origen: A, destino: B, idaYVuelta: true, salidaMs: SALIDA, vueltaMs: VUELTA,
  soc0: 95, crucero: 120, ocupantes: 0, equipajeKg: 50, minimo: 0, factorConsumo: 1, ...extra,
});
function falsas() {
  const rutas = [];
  const obtenerTrayecto = async (origen, destino, op) => {
    rutas.push({ origen, destino, por: op.por });
    return { tramos: tramosSinteticos(100, { clase: "autopista", v: 100 }), km: 100, puntos: [[origen.lat, origen.lon], [destino.lat, destino.lon]], sinLimiteKm: 0, avisos: [] };
  };
  const obtenerMeteo = async () => ({ fuente: "prevision", orientativo: false, avisos: [], en: () => ({ T: 10, v: 0, d: 0, p: 0 }) });
  return { rutas, deps: { P, obtenerTrayecto, obtenerMeteo, ahoraMs: AHORA, cache: null } };
}

test("ida y vuelta con 2 puntos: la ida pasa por ellos, en orden; la vuelta va de destino a origen sin ellos", async () => {
  const f = falsas();
  const v = await calcularViaje(entrada({ por: [L1, L2] }), f.deps);
  assert.equal(f.rutas.length, 2);
  assert.deepEqual(f.rutas[0].por, [L1, L2]);
  assert.deepEqual([f.rutas[0].origen, f.rutas[0].destino], [{ lat: A.lat, lon: A.lon }, { lat: B.lat, lon: B.lon }]);
  assert.equal(f.rutas[1].por, undefined, "la vuelta no lleva puntos intermedios");
  assert.deepEqual([f.rutas[1].origen, f.rutas[1].destino], [{ lat: B.lat, lon: B.lon }, { lat: A.lat, lon: A.lon }]);
  assert.deepEqual(v.trayectos[0].por.map((p) => p.nombre), ["Orduña", "Pancorbo"]);
  assert.deepEqual(v.trayectos[1].por, []);
  assert.deepEqual(v.entrada.por.map((p) => p.nombre), ["Orduña", "Pancorbo"]);
});

test("«Solo ida» con 1 punto intermedio: una sola ruta, y pasa por el punto", async () => {
  const f = falsas();
  const v = await calcularViaje(entrada({ idaYVuelta: false, vueltaMs: undefined, por: [L1] }), f.deps);
  assert.equal(v.trayectos.length, 1);
  assert.equal(f.rutas.length, 1);
  assert.deepEqual(f.rutas[0].por, [L1]);
  assert.deepEqual(v.trayectos[0].por.map((p) => p.nombre), ["Orduña"]);
  assert.match(tituloTrayecto(v.trayectos[0]), /· por Orduña$/);
});

test("sin puntos intermedios no se pasa «por» a la ruta (como antes)", async () => {
  for (const por of [undefined, []]) {
    const f = falsas();
    const v = await calcularViaje(entrada(por === undefined ? {} : { por }), f.deps);
    assert.ok(f.rutas.every((r) => r.por === undefined));
    assert.deepEqual(v.trayectos[0].por, []);
  }
});

test("más de 2 puntos intermedios o uno sin coordenadas: error de entrada, sin tocar la red", async () => {
  const f = falsas();
  await assert.rejects(calcularViaje(entrada({ por: [L1, L2, L1] }), f.deps), (e) => e instanceof ErrorCalculo && e.servicio === "entrada" && /Como mucho 2 puntos intermedios/.test(e.mensaje));
  await assert.rejects(calcularViaje(entrada({ por: [{ nombre: "X" }] }), f.deps), (e) => e.servicio === "entrada" && /punto intermedio 1/.test(e.mensaje));
  assert.equal(f.rutas.length, 0);
});

test("un punto intermedio sin nombre se llama «Punto intermedio N»", () => {
  const e = normalizarEntrada(entrada({ por: [{ lat: 1, lon: 2 }, { lat: 3, lon: 4, nombre: "  " }] }), AHORA);
  assert.deepEqual(e.por.map((p) => p.nombre), ["Punto intermedio 1", "Punto intermedio 2"]);
});

// ------------------------------------------------------------------------------------------ textos

test("textoPor y título de la ida: «por A» / «por A y B»; sin puntos, igual que antes", () => {
  assert.equal(textoPor([]), "");
  assert.equal(textoPor(undefined), "");
  assert.equal(textoPor([{ nombre: "Lerma" }]), "por Lerma");
  assert.equal(textoPor([{ nombre: "Lerma" }, { nombre: "Aranda" }]), "por Lerma y Aranda");
  const t = { id: "ida", de: { nombre: "Bilbao" }, a: { nombre: "Burgos" }, salidaMs: SALIDA };
  assert.equal(tituloTrayecto(t), "Ida · Bilbao → Burgos · 08:00");
  assert.equal(tituloTrayecto({ ...t, por: [] }), "Ida · Bilbao → Burgos · 08:00");
  assert.equal(tituloTrayecto({ ...t, por: [{ nombre: "Lerma" }, { nombre: "Aranda" }] }), "Ida · Bilbao → Burgos · 08:00 · por Lerma y Aranda");
});

test("nota del consumo: dice el 9 % y que el % de batería cuadra, sin cifras de vídeos ni nombres", () => {
  assert.equal(NOTA_CONSUMO, "El consumo en kWh/100 km sale de media un 9 % por encima del que marca el ordenador del coche; el % de batería, que es lo que decide si llegas, cuadra.");
  assert.doesNotMatch(NOTA_CONSUMO, /youtube|vídeo|siete/i);
});

// ------------------------------------------------------------------------------------------ guardado del formulario

const CAMPOS = ["bateria", "salida-fecha", "vuelta-fecha"];
const OPC = { campos: CAMPOS, minFecha: "2026-11-27" };
const lug = (nombre, lat) => ({ nombre, detalle: "", lat, lon: -3, origen: "busqueda" });

test("formulario guardado con puntos intermedios: se restaura igual, también un campo vacío en medio", () => {
  const guardado = guardadoDeFormulario({
    origen: lug("Bilbao", 43.2), destino: lug("Burgos", 42.3), por: [null, lug("Pancorbo", 42.5)], idaYVuelta: false,
    valores: { bateria: "90", "salida-fecha": "2026-12-01", "vuelta-fecha": "2026-12-02" },
  });
  const ida = JSON.parse(JSON.stringify(guardado));   // como pasa por localStorage
  const g = leerGuardado(ida, OPC);
  assert.deepEqual(g.por, [null, lug("Pancorbo", 42.5)]);
  assert.equal(g.idaYVuelta, false);
  assert.equal(g.origen.nombre, "Bilbao");
  assert.deepEqual(g.valores, { bateria: "90", "salida-fecha": "2026-12-01", "vuelta-fecha": "2026-12-02" });
});

test("formulario: lo guardado antes de existir «Pasando por» se sigue leyendo; lo roto no rompe", () => {
  const viejo = { v: 1, origen: lug("Bilbao", 43.2), destino: null, idaYVuelta: true, valores: { bateria: "80" } };
  const g = leerGuardado(viejo, OPC);
  assert.deepEqual(g.por, []);
  assert.equal(g.destino, null);
  assert.equal(g.idaYVuelta, true);
  assert.equal(leerGuardado(null, OPC), null);
  assert.equal(leerGuardado({ v: 2 }, OPC), null);
  const roto = leerGuardado({ v: 1, por: [{ nombre: 3 }, lug("A", 1), lug("B", 2), lug("C", 3)], valores: { bateria: 5 } }, OPC);
  assert.equal(roto.por.length, 2, "como mucho 2");
  assert.equal(roto.por[0], null, "un punto inválido queda como campo vacío");
  assert.deepEqual(roto.valores, {});
  assert.equal(guardadoDeFormulario({ por: [lug("A", 1), lug("B", 2), lug("C", 3)], valores: {} }).por.length, 2);
});

test("formulario: una fecha pasada o mal formada no se restaura", () => {
  const g = leerGuardado({ v: 1, valores: { "salida-fecha": "2026-11-01", "vuelta-fecha": "mañana", bateria: "70" } }, OPC);
  assert.deepEqual(g.valores, { bateria: "70" });
});

test("puntos del formulario para calcular: nombres, mapa sin nombre y campos sin elegir", () => {
  const delMapa = { nombre: "Punto intermedio en el mapa", detalle: "", lat: 1, lon: 2, origen: "mapa" };
  const r = puntosPorDelFormulario([lug("Pancorbo", 42.5), delMapa]);
  assert.deepEqual(r.por, [{ lat: 42.5, lon: -3, nombre: "Pancorbo" }, { lat: 1, lon: 2, nombre: "Punto intermedio 2" }]);
  assert.deepEqual(r.errores, []);
  const vacio = puntosPorDelFormulario([null, lug("Pancorbo", 42.5)]);
  assert.deepEqual(vacio.errores, [0], "un campo sin elegir es un error, no se ignora");
  assert.equal(vacio.por.length, 1);
  assert.deepEqual(puntosPorDelFormulario([]), { por: [], errores: [] });
  // un punto del mapa con su dirección pedida conserva el nombre que tiene
  assert.equal(puntosPorDelFormulario([{ ...delMapa, detalle: "Calle Mayor 1" }]).por[0].nombre, "Punto intermedio en el mapa");
});

// ------------------------------------------------------------------------------------------ línea de órdenes

test("CLI: --por se puede repetir hasta 2 veces, en orden, con nombre opcional", () => {
  const a = leerArgumentos(["--origen", "43.2,-2.9", "--por", "42.9,-3.0,Orduña", "--por", "42.6,-3.3", "--destino", "42.3,-3.7", "--salida", "2027-01-01 08:00"]);
  assert.deepEqual(a.por, ["42.9,-3.0,Orduña", "42.6,-3.3"]);
  const e = entradaDeArgumentos(a);
  assert.deepEqual(e.por, [{ lat: 42.9, lon: -3, nombre: "Orduña" }, { lat: 42.6, lon: -3.3, nombre: "Punto intermedio 2" }]);
  assert.equal(e.idaYVuelta, false);
  assert.deepEqual(entradaDeArgumentos(leerArgumentos(["--origen", "1,2", "--destino", "3,4", "--salida", "2027-01-01 08:00"])).por, []);
  assert.equal(lugar("42.9,-3.0,Miranda de Ebro, Burgos", "x", "por").nombre, "Miranda de Ebro, Burgos");
});

test("CLI: con 3 --por, error claro (en la lectura y en el proceso, sin red)", () => {
  assert.throws(() => leerArgumentos(["--por", "1,2", "--por", "3,4", "--por", "5,6"]), /--por: como mucho 2 puntos intermedios/);
  assert.throws(() => entradaDeArgumentos({ origen: "1,2", destino: "3,4", salida: "2027-01-01 08:00", por: ["x"] }), /--por: usa «lat,lon»/);
  const r = spawnSync(process.execPath, [
    join(aqui, "..", "cli", "calcular.mjs"), "--origen", "43.2,-2.9", "--destino", "42.3,-3.7", "--salida", "2027-01-01 08:00",
    "--por", "42.9,-3", "--por", "42.8,-3.1", "--por", "42.7,-3.2",
  ], { encoding: "utf8", timeout: 20000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Error: --por: como mucho 2 puntos intermedios/);
  assert.equal(r.stdout, "");
});

// ------------------------------------------------------------------------------------------ marcadores del mapa

test("mostrarRuta: dibuja la ruta con marcadores numerados y los sustituye en la llamada siguiente; el texto se escapa", () => {
  const capas = new Set();
  const nuevo = (tipo, datos) => { const c = { tipo, datos, getBounds: () => ({}) }; c.addTo = () => { capas.add(c); return c; }; return c; };
  const previo = globalThis.L;
  globalThis.L = {
    map: () => ({}),
    polyline: (pts) => nuevo("linea", pts),
    divIcon: (o) => o,
    marker: (ll, o) => nuevo("marca", { ll, o }),
  };
  const mapa = { removeLayer: (c) => capas.delete(c), fitBounds: () => {} };
  try {
    const pts = [[43, -3], [42, -4]];
    mostrarRuta(mapa, pts, { marcadores: [
      { lat: 43, lon: -3, texto: "A", titulo: "Bilbao" }, { lat: 42.5, lon: -3.5, texto: "1", titulo: "Pancorbo" },
      { lat: 42.4, lon: -3.6, texto: "2", titulo: "Lerma" }, { lat: 42, lon: -4, texto: "B", titulo: "Burgos" }] });
    const marcas = [...capas].filter((c) => c.tipo === "marca");
    assert.equal(marcas.length, 4);
    assert.deepEqual(marcas.map((m) => m.datos.o.icon.html.match(/>([^<]+)</)[1]), ["A", "1", "2", "B"]);
    assert.ok(marcas[1].datos.o.icon.html.includes("intermedio") && marcas[0].datos.o.icon.html.includes("extremo"));
    assert.equal(marcas[1].datos.o.title, "Pancorbo");
    mostrarRuta(mapa, pts, { marcadores: [{ lat: 1, lon: 1, texto: "<b>", titulo: "x" }] });
    assert.equal([...capas].filter((c) => c.tipo === "marca").length, 1, "las marcas anteriores se quitan");
    assert.equal([...capas].filter((c) => c.tipo === "linea").length, 1);
    assert.ok(![...capas].some((c) => c.datos?.o?.icon?.html?.includes("<b>")), "el texto no se interpreta como HTML");
    mostrarRuta(mapa, [], {});
    assert.equal(capas.size, 0);
  } finally {
    globalThis.L = previo;
  }
});
