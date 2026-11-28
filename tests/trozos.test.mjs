// Pruebas de los límites del Valhalla público (FOSSGIS) en js/ruta.js: aviso previo de la distancia, atributos por trozos con unión sin duplicar,
// map_snap solo del trozo que edge_walk no casa, y que una ruta de siempre pide exactamente lo de siempre. Sin red: un Valhalla falso con los límites medidos.
//   node --test tests/trozos.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  obtenerTrayecto, atributosPorTrozos, vaciarCacheMemoria, ErrorRuta, decodificarPolyline, codificarPolyline, distanciasAcumuladas, comprobarLimiteRuta,
  MAX_RUTA_LINEA_KM, MAX_EDGE_WALK_KM, MAX_MAP_SNAP_KM, MAX_FORMA_PUNTOS, TROZO_KM, MENSAJE_LIMITE_RUTA, PAUSA_VALHALLA_MS,
} from "../js/ruta.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const GUGGEN = JSON.parse(readFileSync(join(aqui, "grabadas", "ruta_bilbao_guggenheim.json"), "utf8"));
const BURGOS = JSON.parse(readFileSync(join(aqui, "grabadas", "ruta_bilbao_burgos.json"), "utf8"));
const esperar = async () => {};

beforeEach(() => vaciarCacheMemoria());

// ---- Valhalla falso -------------------------------------------------------------------------------------------------------------------------------
// Una recta hacia el norte con un vértice cada ~0,5 km (coordenadas con 6 decimales, como la polyline). Las aristas del «grafo» son de 7 vértices
// (~3,5 km) y no dependen del trozo que se pida: la arista k se llama «Ek». Con `lazo` (vértice de partida), la ruta da una vuelta a la manzana
// con vértices propios, como un punto «through» en una ciudad: edge_walk no casa un trozo que la contiene (443).
const PASO = 0.0045;
const r6 = (x) => Number(x.toFixed(6));
const clave = (p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;

function rutaRecta(km, { lazo = null } = {}) {
  const n = Math.round(km / 0.5);
  const pts = [], lazoClaves = new Set();
  for (let i = 0; i <= n; i++) {
    pts.push([r6(40 + i * PASO), -3]);
    if (i === lazo) {
      for (const [dla, dlo] of [[0.0004, 0.002], [0.0008, 0.003], [0.0012, 0.002], [0.0016, 0.0005]]) {
        const p = [r6(40 + i * PASO + dla), r6(-3 + dlo)];
        pts.push(p); lazoClaves.add(clave(p));
      }
    }
  }
  return { pts, indice: new Map(pts.map((p, i) => [clave(p), i])), lazoClaves };
}

function valhallaFalso(ruta, { alRuta } = {}) {
  const llamadas = [];
  const traza = [];   // { metodo, puntos, km, resultado }
  const f = async (url, init = {}) => {
    const u = String(url), cuerpo = init.body ? JSON.parse(init.body) : null;
    llamadas.push({ url: u, cuerpo });
    const error = (codigo, texto) => new Response(JSON.stringify({ error_code: codigo, error: texto, status_code: 400 }), { status: 400 });
    if (u.endsWith("/route")) {
      if (alRuta) { const e = alRuta(cuerpo); if (e) return e; }
      return new Response(JSON.stringify({ trip: { summary: { length: distanciasAcumuladas(ruta.pts).at(-1) / 1000 }, legs: [{ shape: codificarPolyline(ruta.pts) }] } }));
    }
    if (u.endsWith("/height")) return new Response(JSON.stringify({ height: cuerpo.shape.map(() => 600) }));
    if (!u.endsWith("/trace_attributes")) return new Response("?", { status: 404 });
    const pts = decodificarPolyline(cuerpo.encoded_polyline);
    const km = distanciasAcumuladas(pts).at(-1) / 1000;
    const reg = { metodo: cuerpo.shape_match, puntos: pts.length, km };
    traza.push(reg);
    if (pts.length > MAX_FORMA_PUNTOS) return error(153, `Too many shape points: (${pts.length}). The limit is ${MAX_FORMA_PUNTOS}`);
    const limite = cuerpo.shape_match === "map_snap" ? MAX_MAP_SNAP_KM : MAX_EDGE_WALK_KM;
    if (km > limite) return error(154, `Path distance exceeds the max distance limit: ${limite * 1000} meters`);
    if (cuerpo.shape_match === "edge_walk" && pts.some((p) => ruta.lazoClaves.has(clave(p)))) return error(443, "edge_walk algorithm failed to find exact route match");
    const orig = pts.map((p) => ruta.indice.get(clave(p)));
    if (orig.some((i) => i === undefined)) return error(443, "forma que no es la del grafo");
    // aristas del grafo (grupos de 7 vértices originales) recortadas al trozo pedido
    const edges = [];
    let ini = 0;
    for (let i = 1; i < pts.length; i++) {
      const frontera = Math.floor(orig[i] / 7) !== Math.floor(orig[i - 1] / 7) && orig[i] % 7 === 0;
      if (frontera || i === pts.length - 1) {
        edges.push({ begin_shape_index: ini, end_shape_index: i, speed_limit: 100, speed: 90, road_class: "primary", use: "road", names: [`E${Math.floor(orig[ini] / 7)}`], length: 1 });
        ini = i;
      }
    }
    reg.resultado = edges.length;
    return new Response(JSON.stringify({ shape: cuerpo.encoded_polyline, edges }));
  };
  return { fetch: f, llamadas, traza };
}

const tr = (llamadas) => llamadas.filter((l) => l.url.endsWith("/trace_attributes"));
const nombresDeVia = (r) => r.tramos.map((t) => t.via).filter((v, i, a) => i === 0 || v !== a[i - 1]);   // E0, E1, ... sin repetidos seguidos
const numerosDeVia = (r) => nombresDeVia(r).map((v) => Number(v.slice(1)));

async function calcular(ruta, opciones = {}) {
  const falso = valhallaFalso(ruta, opciones);
  const fin = ruta.pts.at(-1);
  const r = await obtenerTrayecto({ lat: 40, lon: -3 }, { lat: fin[0], lon: fin[1] }, { fetch: falso.fetch, esperar, cache: null, ...(opciones.por ? { por: opciones.por } : {}) });
  return { r, ...falso };
}

// ---- los límites medidos ---------------------------------------------------------------------------------------------------------------------------

test("límites medidos en valhalla1.openstreetmap.de el 28-nov-2026", () => {
  assert.equal(MAX_RUTA_LINEA_KM, 1500);
  assert.equal(MAX_EDGE_WALK_KM, 1000);
  assert.equal(MAX_MAP_SNAP_KM, 200);
  assert.equal(MAX_FORMA_PUNTOS, 16000);
  assert.ok(TROZO_KM < MAX_MAP_SNAP_KM, "un trozo cabe en el map_snap de reserva");
  assert.ok(PAUSA_VALHALLA_MS >= 1000, "1 petición por segundo");
});

test("codificarPolyline es la inversa de decodificarPolyline (también con las formas grabadas)", () => {
  const pts = [[43.263, -2.9344], [43.26301, -2.93439], [40.4168, -3.7038], [-33.8688, 151.2093], [0, 0]];
  assert.deepEqual(decodificarPolyline(codificarPolyline(pts)), pts);
  for (const fix of [GUGGEN, BURGOS]) {
    const forma = fix.valhalla.route.trip.legs[0].shape;
    assert.equal(codificarPolyline(decodificarPolyline(forma)), forma);
  }
});

// ---- aviso previo ----------------------------------------------------------------------------------------------------------------------------------

test("el límite de /route se avisa ANTES de llamar: Bilbao → Cádiz → Bilbao suma ~1.600 km en línea recta", async () => {
  const llamadas = [];
  const fetch = async (u) => { llamadas.push(u); return new Response("{}"); };
  const bilbao = { lat: 43.263, lon: -2.9344 }, cadiz = { lat: 36.5297, lon: -6.2925 };
  await assert.rejects(
    obtenerTrayecto(bilbao, bilbao, { fetch, esperar, cache: null, por: [cadiz] }),
    (e) => e instanceof ErrorRuta && e.servicio === "valhalla" && /no calcula trayectos tan largos/.test(e.mensaje) && /1\.500 km/.test(e.mensaje) && /1\.6\d\d km/.test(e.mensaje));
  assert.equal(llamadas.length, 0, "ni una petición");
  // un recorrido que cabe (Bilbao → Madrid → Cádiz: ~810 km en línea recta) pasa la comprobación
  const km = comprobarLimiteRuta(bilbao, [{ lat: 40.417, lon: -3.704 }], cadiz);
  assert.ok(km > 700 && km < 900, `${km}`);
  // sin puntos intermedios no hay límite que vigilar en la península
  assert.ok(comprobarLimiteRuta({ lat: 41.38, lon: 2.17 }, [], { lat: 37.38, lon: -6.0 }) < 1500);
});

test("si el servidor aun así dice 154 en /route, el mensaje es el del límite y no culpa a un punto", async () => {
  const ruta = rutaRecta(100);
  const falso = valhallaFalso(ruta, { alRuta: () => new Response(JSON.stringify({ error_code: 154, error: "Path distance exceeds the max distance limit: 1500000 meters" }), { status: 400 }) });
  await assert.rejects(
    obtenerTrayecto({ lat: 40, lon: -3 }, { lat: 40.4, lon: -3 }, { fetch: falso.fetch, esperar, cache: null, por: [{ lat: 40.2, lon: -3, nombre: "Medio" }] }),
    (e) => e.mensaje === MENSAJE_LIMITE_RUTA && !/Medio/.test(e.mensaje));
  assert.equal(falso.llamadas.length, 1, "sin la petición extra con la ruta recortada");
});

// ---- lo de siempre: una ruta que cabe pide lo de siempre ------------------------------------------------------------------------------------------

test("una ruta sin «Pasando por» que cabe: /route, UN edge_walk con la forma tal cual, /height (como antes)", async () => {
  for (const fix of [GUGGEN, BURGOS]) {
    vaciarCacheMemoria();
    const llamadas = [];
    const fetch = async (url, init = {}) => {
      const u = String(url), cuerpo = init.body ? JSON.parse(init.body) : null;
      llamadas.push({ u, cuerpo });
      if (u.endsWith("/height")) return new Response(JSON.stringify({ height: cuerpo.shape.map((p) => fix.alturaValhalla[`${p.lat},${p.lon}`]) }));
      if (u.endsWith("/route")) return new Response(JSON.stringify(fix.valhalla.route));
      if (u.endsWith("/trace_attributes")) return new Response(JSON.stringify(fix.valhalla.trace));
      return new Response("?", { status: 404 });
    };
    await obtenerTrayecto(fix.origen, fix.destino, { fetch, esperar, cache: null });
    assert.deepEqual(llamadas.map((l) => l.u.replace(/^.*\.de/, "")), ["/route", "/trace_attributes", "/height"]);
    assert.equal(llamadas[1].cuerpo.shape_match, "edge_walk");
    assert.equal(llamadas[1].cuerpo.encoded_polyline, fix.valhalla.route.trip.legs[0].shape, "la forma, sin tocarla ni partirla");
  }
});

test("hasta 1.000 km sigue siendo UN edge_walk (Bilbao → Cádiz, 978 km); pasados los 1.000 km, trozos", async () => {
  const una = await calcular(rutaRecta(980));
  assert.equal(una.traza.length, 1);
  assert.equal(una.traza[0].metodo, "edge_walk");
  assert.ok(Math.abs(una.traza[0].km - 980) < 5);
  vaciarCacheMemoria();
  const varias = await calcular(rutaRecta(1010));
  assert.ok(varias.traza.length >= 7 && varias.traza.every((t) => t.metodo === "edge_walk" && t.km <= TROZO_KM + 0.5));
});

// ---- por trozos ------------------------------------------------------------------------------------------------------------------------------------

test("una ruta de 1.300 km no cabe en un edge_walk: trozos de ≤ 150 km, sin pedir nunca más de lo que admite el servidor y sin duplicar aristas", async () => {
  const ruta = rutaRecta(1300);
  const { r, traza, llamadas } = await calcular(ruta);
  assert.ok(traza.length >= 9 && traza.length <= 11, `${traza.length} trozos`);
  assert.ok(traza.every((t) => t.metodo === "edge_walk" && t.km <= TROZO_KM + 0.5 && t.puntos <= MAX_FORMA_PUNTOS), "todos con edge_walk y bajo los límites");
  assert.ok(traza.every((t) => t.resultado > 0), "ninguno falló");
  // la forma unida es la original (sin tramos repetidos ni huecos): kilómetros iguales
  const total = distanciasAcumuladas(ruta.pts).at(-1) / 1000;
  assert.ok(Math.abs(r.km - total) < 0.05, `${r.km} ≠ ${total}`);
  // las aristas salen una vez y en orden: E0, E1, E2... sin saltos ni repeticiones
  const n = numerosDeVia(r);
  assert.deepEqual(n, Array.from({ length: n.length }, (_, i) => i));
  assert.ok(n.length >= Math.floor(total / 3.5) - 1, `${n.length} aristas para ${total.toFixed(0)} km`);
  // y todo en una sola ruta: 1 /route, los trozos, el /height
  assert.equal(llamadas.filter((l) => l.url.endsWith("/route")).length, 1);
  assert.equal(llamadas.filter((l) => l.url.endsWith("/height")).length, 2, "5.200 tramos: dos lotes de altura");
});

test("los trozos empiezan donde acababa la última arista del anterior: en un nodo del grafo, no a mitad de arista", async () => {
  const ruta = rutaRecta(1100);
  const { traza, llamadas } = await calcular(ruta);
  const cuerpos = tr(llamadas).map((l) => decodificarPolyline(l.cuerpo.encoded_polyline));
  for (const pts of cuerpos.slice(1)) {
    const i = ruta.indice.get(clave(pts[0]));
    assert.equal(i % 7, 0, `el trozo empieza en el vértice ${i}, que no es frontera de arista`);
  }
  assert.ok(traza.length >= 7, `${traza.length} trozos`);
});

test("un trozo con una sola arista no se parte: se queda entero y la unión sigue avanzando", async () => {
  const ruta = rutaRecta(1100);
  const falso = valhallaFalso(ruta);
  const f = async (url, init = {}) => {
    const res = await falso.fetch(url, init);
    if (!String(url).endsWith("/trace_attributes") || res.status !== 200) return res;
    const j = await res.json();   // una sola arista por trozo
    return new Response(JSON.stringify({ shape: j.shape, edges: [{ ...j.edges[0], end_shape_index: decodificarPolyline(j.shape).length - 1 }] }));
  };
  const r = await obtenerTrayecto({ lat: 40, lon: -3 }, { lat: ruta.pts.at(-1)[0], lon: -3 }, { fetch: f, esperar, cache: null });
  assert.ok(Math.abs(r.km - distanciasAcumuladas(ruta.pts).at(-1) / 1000) < 0.05);
  assert.ok(falso.traza.length >= 7 && falso.traza.length <= 9, `${falso.traza.length} trozos`);
});

test("la unión de los trozos: aristas consecutivas (fin = principio siguiente), sobre una forma unida sin puntos repetidos, y cada arista del grafo una sola vez", async () => {
  const ruta = rutaRecta(1100);
  const falso = valhallaFalso(ruta);
  const r = await atributosPorTrozos(ruta.pts, { fetch: falso.fetch, esperar, por: [] });
  const forma = decodificarPolyline(r.shape);
  assert.deepEqual(forma, ruta.pts, "la forma unida es la original, sin un punto repetido ni uno de menos");
  assert.equal(r.edges[0].begin_shape_index, 0);
  assert.equal(r.edges.at(-1).end_shape_index, forma.length - 1);
  r.edges.forEach((e, i) => { if (i) assert.equal(e.begin_shape_index, r.edges[i - 1].end_shape_index, `la arista ${i} empieza donde acaba la anterior`); });
  const nombres = r.edges.map((e) => e.names[0]);
  assert.equal(new Set(nombres).size, nombres.length, "ninguna arista repetida");
  assert.deepEqual(nombres, Array.from({ length: nombres.length }, (_, i) => `E${i}`));
  // cada arista de la unión ocupa en la forma unida los mismos vértices que en el grafo
  for (const e of r.edges) assert.equal(Math.floor(ruta.indice.get(clave(forma[e.begin_shape_index])) / 7), Number(e.names[0].slice(1)));
});

// ---- el caso real: un punto «through» da una vuelta a la manzana y edge_walk no la casa ------------------------------------------------------------

test("Bilbao → Cádiz por Valladolid (989 km, con vuelta a la manzana): edge_walk de la ruta entera falla y se sigue por trozos; map_snap solo del trozo del lazo", async () => {
  const ruta = rutaRecta(900, { lazo: 568 });   // el lazo, hacia el km 284
  const { r, traza } = await calcular(ruta, { por: [{ lat: 40 + 568 * PASO, lon: -3, nombre: "Valladolid" }] });
  assert.equal(traza[0].metodo, "edge_walk");
  assert.ok(traza[0].km > 800 && traza[0].resultado === undefined, "la forma entera: edge_walk falla (443)");
  const resto = traza.slice(1);
  const mapSnap = resto.filter((t) => t.metodo === "map_snap");
  assert.equal(mapSnap.length, 1, "map_snap solo para el trozo que contiene el lazo");
  assert.ok(mapSnap[0].km <= TROZO_KM + 0.5 && mapSnap[0].km < MAX_MAP_SNAP_KM);
  const i = resto.findIndex((t) => t.metodo === "map_snap");
  assert.equal(resto[i - 1].metodo, "edge_walk", "justo antes, el edge_walk que falló con ese trozo");
  assert.equal(resto[i - 1].resultado, undefined);
  assert.ok(resto.filter((t) => t.metodo === "edge_walk" && t.resultado === undefined).length === 1, "solo falla el trozo del lazo");
  // el resultado cubre toda la ruta una vez y en orden (los vértices del lazo no son del grafo base: se saltan en el recuento de aristas)
  const total = distanciasAcumuladas(ruta.pts).at(-1) / 1000;
  assert.ok(Math.abs(r.km - total) < 0.05, `${r.km} ≠ ${total}`);
  const n = numerosDeVia(r);
  assert.ok(n.every((v, k) => k === 0 || v >= n[k - 1]), "aristas en orden, sin volver atrás");
  assert.equal(new Set(n).size, n.length, "ninguna arista repetida");
});

test("una ruta de ≤ 190 km que edge_walk no casa sigue con map_snap entera, como antes (sin trozos)", async () => {
  const ruta = rutaRecta(120, { lazo: 100 });
  const { traza, llamadas } = await calcular(ruta, { por: [{ lat: 40.45, lon: -3 }] });
  assert.deepEqual(traza.map((t) => t.metodo), ["edge_walk", "map_snap"]);
  assert.equal(tr(llamadas).length, 2);
});

test("si un trozo falla también con map_snap, es un error de Valhalla en castellano", async () => {
  const ruta = rutaRecta(500, { lazo: 100 });
  const falso = valhallaFalso(ruta);
  const f = async (url, init = {}) => (String(url).endsWith("/trace_attributes") && JSON.parse(init.body).shape_match === "map_snap"
    ? new Response(JSON.stringify({ error_code: 444, error: "no match" }), { status: 400 }) : falso.fetch(url, init));
  await assert.rejects(
    obtenerTrayecto({ lat: 40, lon: -3 }, { lat: ruta.pts.at(-1)[0], lon: -3 }, { fetch: f, esperar, cache: null }),
    (e) => e instanceof ErrorRuta && e.servicio === "valhalla" && /no ha podido calcular el trayecto/.test(e.mensaje));
});
