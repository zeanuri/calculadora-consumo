// Pruebas de js/ruta.js sin red: un fetch falso sirve las respuestas reales grabadas por tests/grabar_ruta.mjs.
//   node --test tests/ruta.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  obtenerTrayecto, vaciarCacheMemoria, ErrorRuta, decodificarPolyline, distanciasAcumuladas, haversineM,
  limiteValido, clasificar, viaDeNombres, remuestrear, construirTramos, peticionNodo, LOTE_ALTITUD,
  celda, buscarCelda, muestrasDeCache, elegirNodos, interpolarAltitud, anotarAltitudes, celdasAltitud,
  MAX_CELDAS_ALTITUD, GAP_ALTITUD_M, TOLERANCIA_GAP, prepararAristas, AVISO_RESERVA, LOTE_ALTURA,
} from "../js/ruta.js";
import { PREFIJO, TRAMO_M, ZONA_EXTREMOS_M } from "../js/contrato.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const cargar = (id) => JSON.parse(readFileSync(join(aqui, "grabadas", `ruta_${id}.json`), "utf8"));
const BURGOS = cargar("bilbao_burgos");
const VUELTA = cargar("burgos_bilbao");
const GUGGEN = cargar("bilbao_guggenheim");
const decimales = (txt) => (txt.split(".")[1] ?? "").length;

// ---- infraestructura: fetch falso que sirve lo grabado, y esperar que no espera pero lo apunta
function servir(fix, { antes, reserva = false } = {}) {
  const llamadas = [];
  const f = async (url, init = {}) => {
    const reg = { url: String(url), metodo: init.method ?? "GET", cuerpo: init.body ? JSON.parse(init.body) : null };
    llamadas.push(reg);
    const forzada = antes?.(reg, llamadas);
    if (forzada) return forzada;
    if (reg.url.endsWith("/height")) {
      if (reserva) return new Response(JSON.stringify({ error_code: 312, error: "forzado en la prueba" }), { status: 400 });
      const h = reg.cuerpo.shape.map((p) => fix.alturaValhalla[`${p.lat},${p.lon}`]);
      if (h.some((x) => x === undefined)) return new Response("altura no grabada", { status: 404 });
      return new Response(JSON.stringify({ height: h }));
    }
    if (reg.url.includes("/route")) return new Response(JSON.stringify(fix.valhalla.route));
    if (reg.url.includes("/trace_attributes")) return new Response(JSON.stringify(fix.valhalla.trace));
    if (reg.url.includes("elevation")) {
      const q = new globalThis.URL(reg.url).searchParams;
      const la = q.get("latitude").split(","), lo = q.get("longitude").split(",");
      const el = la.map((a, i) => fix.altitud[`${a},${lo[i]}`]);
      if (el.some((x) => x === undefined)) return new Response("altitud no grabada", { status: 404 });
      return new Response(JSON.stringify({ elevation: el }));
    }
    return new Response("?", { status: 404 });
  };
  return { fetch: f, llamadas };
}

function esperador() {
  const esperas = [];
  const esperar = async (ms) => { esperas.push(ms); };
  return { esperar, esperas };
}

class AlmacenFalso {
  constructor() { this.d = new Map(); }
  get length() { return this.d.size; }
  key(i) { return [...this.d.keys()][i] ?? null; }
  getItem(k) { return this.d.has(k) ? this.d.get(k) : null; }
  setItem(k, v) { this.d.set(k, String(v)); }
  removeItem(k) { this.d.delete(k); }
}

function codificarPolyline(pts, prec) {
  const f = 10 ** prec;
  let la0 = 0, lo0 = 0, out = "";
  const num = (v) => {
    let x = v < 0 ? ~(v << 1) : v << 1, t = "";
    while (x >= 0x20) { t += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5; }
    return t + String.fromCharCode(x + 63);
  };
  for (const [la, lo] of pts) {
    const a = Math.round(la * f), b = Math.round(lo * f);
    out += num(a - la0) + num(b - lo0);
    la0 = a; lo0 = b;
  }
  return out;
}

const esElevacion = (l) => l.url.includes("elevation");
const esAltura = (l) => l.url.endsWith("/height");
const esValhalla = (l) => l.url.startsWith("https://valhalla1.openstreetmap.de/");
const parejas = (l) => {
  const q = new globalThis.URL(l.url).searchParams;
  const la = q.get("latitude").split(","), lo = q.get("longitude").split(",");
  return la.map((a, i) => [a, lo[i]]);
};

beforeEach(() => vaciarCacheMemoria());

// ------------------------------------------------------------------------------------------ piezas

test("decodificarPolyline: vector de Google (precisión 5) y ida y vuelta en precisión 6", () => {
  const p5 = decodificarPolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 5);
  assert.deepEqual(p5, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);

  const codificar = (pts, prec) => {
    const f = 10 ** prec;
    let la0 = 0, lo0 = 0, out = "";
    const num = (v) => {
      let x = v < 0 ? ~(v << 1) : v << 1, s = "";
      while (x >= 0x20) { s += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x >>= 5; }
      return s + String.fromCharCode(x + 63);
    };
    for (const [la, lo] of pts) {
      const a = Math.round(la * f), b = Math.round(lo * f);
      out += num(a - la0) + num(b - lo0);
      la0 = a; lo0 = b;
    }
    return out;
  };
  const pts = [[43.263, -2.935], [43.263512, -2.934001], [42.340123, -3.704999], [-33.8688, 151.2093]];
  const vuelta = decodificarPolyline(codificar(pts, 6), 6);
  pts.forEach((p, i) => { assert.ok(Math.abs(p[0] - vuelta[i][0]) < 1e-9 && Math.abs(p[1] - vuelta[i][1]) < 1e-9); });
  assert.throws(() => decodificarPolyline("_p~iF~ps|U_ul", 5), /truncada/);
});

test("forma grabada de Bilbao→Burgos: extremos en su sitio y longitud como la de Valhalla", () => {
  const forma = BURGOS.valhalla.trace.shape;
  const pts = decodificarPolyline(forma);
  assert.ok(haversineM(pts[0], [BURGOS.origen.lat, BURGOS.origen.lon]) < 300);
  assert.ok(haversineM(pts.at(-1), [BURGOS.destino.lat, BURGOS.destino.lon]) < 300);
  const km = distanciasAcumuladas(pts).at(-1) / 1000;
  const valhalla = BURGOS.valhalla.route.trip.summary.length;   // 161,108 km según Valhalla
  assert.ok(Math.abs(km - valhalla) / valhalla < 0.005, `haversine ${km} vs Valhalla ${valhalla}`);
  // la forma de /route y la de /trace_attributes son la misma
  assert.equal(decodificarPolyline(BURGOS.valhalla.route.trip.legs[0].shape).length, pts.length);
});

test("limiteValido: desconocido o «sin límite» es null", () => {
  assert.equal(limiteValido(120), 120);
  assert.equal(limiteValido(30), 30);
  for (const v of [undefined, null, 0, 255, "unlimited", "120", NaN, -1, Infinity]) assert.equal(limiteValido(v), null, String(v));
});

test("clasificar: regla del contrato", () => {
  assert.equal(clasificar("motorway", 120), "autopista");
  assert.equal(clasificar("motorway", null), "autopista");
  assert.equal(clasificar("trunk", 90), "autopista");
  assert.equal(clasificar("primary", 50), "urbana");
  assert.equal(clasificar("primary", 30), "urbana");
  assert.equal(clasificar("primary", 90), "nacional");
  assert.equal(clasificar("secondary", null), "nacional");   // null no es «≤ 50»
  assert.equal(clasificar("tertiary", 70), "nacional");
  for (const c of ["residential", "service_other", "unclassified", "living_street"]) assert.equal(clasificar(c, 90), "urbana");
});

test("viaDeNombres: referencia si la hay, si no el primer nombre", () => {
  assert.equal(viaDeNombres(["Autopista del Cantábrico", "A-8", "E-70"]), "A-8");
  assert.equal(viaDeNombres(["Calle Madrid"]), "Calle Madrid");
  assert.equal(viaDeNombres(["AP-68"]), "AP-68");
  assert.equal(viaDeNombres(undefined), "—");
  assert.equal(viaDeNombres([]), "—");
});

test("construirTramos: troceo, último tramo corto y recorte de ±7 % solo en autopista", () => {
  const pts = [[43.0, -3.0], [43.009, -3.0]];                 // ~1 km hacia el norte
  const cum = distanciasAcumuladas(pts);
  const nodos = remuestrear(pts, cum);
  assert.equal(nodos.length, 6);                                // ceil(1001/250) = 5 tramos
  const total = cum.at(-1);
  const z = [0, 0, 0, 500, 500, 500];                           // escalón brusco
  const ar = (roadClass, limite) => [{ a: 0, b: total, limite, vel: 100, roadClass, uso: "road", via: "X-1" }];

  const auto = construirTramos(nodos, z, ar("motorway", 120));
  assert.equal(auto.length, 5);
  assert.ok(auto.every((t) => t.clase === "autopista" && Math.abs(t.dh) <= 0.07 * t.L + 1e-9));
  assert.ok(auto.some((t) => Math.abs(t.dh) > 0.0699 * t.L), "algún tramo llega al recorte");
  const urb = construirTramos(nodos, z, ar("residential", 30));
  assert.ok(urb.every((t) => t.clase === "urbana"));
  assert.ok(urb.some((t) => Math.abs(t.dh) > 0.07 * t.L), "en urbana no se recorta");

  assert.ok(Math.abs(auto.reduce((s, t) => s + t.L, 0) - total) < 1e-6);
  assert.ok(Math.abs(auto.at(-1).L - (total - 4 * TRAMO_M)) < 1e-6);
  assert.ok(Math.abs(auto[0].rumbo) < 1 || Math.abs(auto[0].rumbo - 360) < 1, "hacia el norte");
  assert.equal(auto[0].vEstimada, 100);
  assert.equal(auto[0].vLimite, 120);
  assert.equal(construirTramos(nodos, z, ar("motorway", null))[0].vLimite, null);
});

// ------------------------------------------------------------------------------------------ trayecto completo

test("Bilbao→Burgos: distancia, tramos y reparto por clase", async () => {
  const { fetch } = servir(BURGOS);
  const { esperar } = esperador();
  const r = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: null });

  // Valhalla da 161,1 km por carretera (la estimación previa de ≈165 km era a ojo)
  assert.ok(Math.abs(r.km - 161.108) < 0.5, `km = ${r.km}`);
  assert.equal(r.tramos.length, Math.ceil(r.km * 1000 / TRAMO_M));
  assert.ok(Math.abs(r.tramos.reduce((s, t) => s + t.L, 0) / 1000 - r.km) < 1e-6);
  r.tramos.forEach((t, i) => {
    if (i < r.tramos.length - 1) assert.equal(t.L, TRAMO_M);
    assert.ok(Math.abs(t.km0 - (i * TRAMO_M) / 1000) < 1e-9);
    assert.ok(["autopista", "nacional", "urbana"].includes(t.clase));
    assert.ok(t.rumbo >= 0 && t.rumbo < 360);
    for (const k of ["dh", "alt", "lat", "lon"]) assert.ok(Number.isFinite(t[k]), `${k} en ${i}`);
    assert.ok(t.vLimite === null || (t.vLimite > 0 && t.vLimite < 255));
    assert.ok(t.vEstimada === null || t.vEstimada > 0);
    assert.equal(typeof t.via, "string");
    if (t.clase === "autopista") assert.ok(Math.abs(t.dh) <= 0.07 * t.L + 1e-9);
  });
  assert.ok(Math.abs(r.tramos.at(-1).km0 * 1000 + r.tramos.at(-1).L - r.km * 1000) < 1e-6);

  // el reparto por clase cuadra con las aristas de Valhalla (autopista = motorway + trunk), con holgura de 3 %
  const porClase = { autopista: 0, nacional: 0, urbana: 0 };
  r.tramos.forEach((t) => { porClase[t.clase] += t.L / 1000; });
  const autopistaValhalla = BURGOS.valhalla.trace.edges
    .filter((e) => e.road_class === "motorway" || e.road_class === "trunk").reduce((s, e) => s + e.length, 0);
  assert.ok(Math.abs(porClase.autopista - autopistaValhalla) / autopistaValhalla < 0.03,
    `autopista ${porClase.autopista} vs aristas ${autopistaValhalla}`);
  assert.ok(Math.abs(porClase.autopista - 155.5) < 0.1 && Math.abs(porClase.nacional - 1.5) < 0.1
    && Math.abs(porClase.urbana - 3.92) < 0.1, JSON.stringify(porClase));

  // muestra de tramos: salida urbana de Bilbao, autopista AP-1, llegada a Burgos
  const t0 = r.tramos[0];
  assert.deepEqual([t0.clase, t0.vLimite, t0.via], ["urbana", 30, "Elcano kalea"]);
  assert.ok(t0.vEstimada > 5 && t0.vEstimada < 30);
  assert.ok(t0.alt > 20 && t0.alt < 45);
  const medio = r.tramos[300];
  assert.deepEqual([medio.clase, medio.vLimite, medio.via, medio.vEstimada], ["autopista", 120, "AP-1", 116]);
  const fin = r.tramos.at(-1);
  assert.equal(fin.clase, "urbana");
  assert.ok(fin.alt > 840 && fin.alt < 890, `Burgos a ~865 m: ${fin.alt}`);
  assert.ok(r.tramos.some((t) => t.via === "A-8") && r.tramos.some((t) => t.via === "AP-68"));
  const dhTotal = r.tramos.reduce((s, t) => s + t.dh, 0);
  assert.ok(Math.abs(dhTotal - (fin.alt - t0.alt)) < 40, `desnivel neto ${dhTotal}`);

  // puntos para el mapa
  assert.ok(r.puntos.length > 1000);
  assert.ok(haversineM(r.puntos[0], [BURGOS.origen.lat, BURGOS.origen.lon]) < 300);
});

test("Bilbao→Burgos: sinLimiteKm y aviso (la AP-1 sin maxspeed en OSM)", async () => {
  const { fetch } = servir(BURGOS);
  const r = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null });
  assert.ok(Math.abs(r.sinLimiteKm - 15.25) < 0.01, `sinLimiteKm = ${r.sinLimiteKm}`);
  assert.equal(r.sinLimiteKm, r.tramos.filter((t) => t.vLimite === null).reduce((s, t) => s + t.L, 0) / 1000);
  assert.deepEqual(r.avisos, ["15 km sin límite de velocidad conocido: se usa el habitual de cada tipo de vía"]);
  // los tramos sin límite están en la autopista AP-1 (y rampas), nunca en la ciudad
  assert.ok(r.tramos.filter((t) => t.vLimite === null).some((t) => t.via === "AP-1"));
});

test("trayecto corto urbano Bilbao Moyúa→Guggenheim", async () => {
  const { fetch, llamadas } = servir(GUGGEN);
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null });
  assert.ok(Math.abs(r.km - 1.576) < 0.05, `km = ${r.km}`);
  assert.equal(r.tramos.length, 7);
  assert.equal(r.sinLimiteKm, 0);
  assert.deepEqual(r.avisos, []);
  assert.ok(r.tramos.every((t) => t.clase === "urbana" && t.vLimite !== null && t.vLimite <= 50));
  // 8 nodos, ≤ 2 km de los extremos: una sola petición /height, con 3 decimales y deduplicada
  assert.equal(llamadas.filter(esElevacion).length, 0, "con Valhalla no se toca Open-Meteo");
  const alturas = llamadas.filter(esAltura);
  assert.equal(alturas.length, 1);
  const pares = alturas[0].cuerpo.shape;
  assert.equal(pares.length, GUGGEN.puntosAltura);
  assert.ok(pares.length < 8, "los nodos que caen en la misma celda de 3 decimales se piden una vez");
  assert.ok(pares.every((p) => decimales(String(p.lat)) <= 3 && decimales(String(p.lon)) <= 3));
  assert.equal(new Set(pares.map((p) => `${p.lat},${p.lon}`)).size, pares.length);
});

// ------------------------------------------------------------------------------------------ peticiones

test("reserva Open-Meteo, peticiones: lotes ≤ 100 y orden", async () => {
  const { fetch, llamadas } = servir(BURGOS, { reserva: true });
  const { esperar } = esperador();
  await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: null });

  const ruta = llamadas[0];
  assert.equal(ruta.metodo, "POST");
  assert.equal(ruta.url, "https://valhalla1.openstreetmap.de/route");
  assert.equal(ruta.cuerpo.costing, "auto");
  assert.equal(ruta.cuerpo.costing_options.auto.use_ferry, 0);
  assert.equal(ruta.cuerpo.units, "kilometers");
  assert.deepEqual(ruta.cuerpo.locations, [{ lat: 43.263, lon: -2.935 }, { lat: 42.34, lon: -3.704 }]);

  const traza = llamadas[1];
  assert.equal(traza.metodo, "POST");
  assert.equal(traza.url, "https://valhalla1.openstreetmap.de/trace_attributes");
  assert.equal(traza.cuerpo.shape_match, "edge_walk");
  assert.equal(traza.cuerpo.encoded_polyline, BURGOS.valhalla.route.trip.legs[0].shape);
  for (const a of ["edge.speed_limit", "edge.speed", "edge.road_class", "edge.use", "edge.names", "edge.length",
    "edge.begin_shape_index", "edge.end_shape_index", "shape"]) {
    assert.ok(traza.cuerpo.filters.attributes.includes(a), a);
  }

  const alt = llamadas.filter(esElevacion);
  assert.ok(alt.length >= 2);
  assert.ok(alt.every((l) => l.metodo === "GET" && l.url.startsWith("https://api.open-meteo.com/v1/elevation?")));
  const tam = alt.map((l) => parejas(l).length);
  assert.ok(tam.every((n) => n <= LOTE_ALTITUD && n > 0), `lotes ${tam}`);
  assert.equal(tam[0], 100);
  assert.equal(llamadas.length, 3 + alt.length);   // /route, /trace_attributes, /height (rechazado) y los lotes
});

test("reserva Open-Meteo, privacidad: ≤ 2 km de origen o destino con 3 decimales, el resto con 4; sin duplicados", async () => {
  const { fetch, llamadas } = servir(BURGOS, { reserva: true });
  await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null });
  const pares = llamadas.filter(esElevacion).flatMap(parejas);
  assert.equal(new Set(pares.map((p) => p.join())).size, pares.length, "sin repetidos");
  const o = [BURGOS.origen.lat, BURGOS.origen.lon], d = [BURGOS.destino.lat, BURGOS.destino.lon];
  let cerca = 0, lejos = 0;
  for (const [a, b] of pares) {
    const p = [Number(a), Number(b)];
    const dist = Math.min(haversineM(p, o), haversineM(p, d));
    if (dist <= ZONA_EXTREMOS_M) {
      cerca++;
      assert.ok(decimales(a) <= 3 && decimales(b) <= 3, `${a},${b} a ${Math.round(dist)} m lleva más de 3 decimales`);
    } else {
      lejos++;
      assert.ok(decimales(a) <= 4 && decimales(b) <= 4);
    }
  }
  assert.ok(cerca > 5 && lejos > 250, `cerca ${cerca}, lejos ${lejos}`);
  assert.ok(pares.some(([a]) => decimales(a) === 4), "el resto de la ruta va con 4 decimales");
  // ningún punto con 4 decimales a menos de 2 km de los extremos
  const finos = pares.filter(([a, b]) => decimales(a) === 4 || decimales(b) === 4);
  assert.ok(finos.every(([a, b]) => Math.min(haversineM([+a, +b], o), haversineM([+a, +b], d)) > ZONA_EXTREMOS_M));
});

test("peticionNodo: también cuenta la distancia en línea recta (una ruta que da un rodeo)", () => {
  // nodo a 3 km de ruta del origen pero a < 2 km en línea recta: va con 3 decimales
  const origen = { lat: 43.0, lon: -3.0 }, destino = { lat: 44.0, lon: -4.0 };
  const nd = (d, lat, lon) => ({ d, lat, lon });
  assert.equal(peticionNodo(nd(3000, 43.01234567, -3.01234567), 100000, origen, destino).texto, "43.012,-3.012");
  assert.equal(peticionNodo(nd(50000, 43.5, -3.5), 100000, origen, destino).texto, "43.5000,-3.5000");
  assert.equal(peticionNodo(nd(99000, 43.98765432, -3.98765432), 100000, origen, destino).texto, "43.988,-3.988");
  assert.equal(peticionNodo(nd(50000, 43.5123, -3.5123), 100000, origen, destino).celda, "43.512,-3.512");
});

test("ritmo: Valhalla (/route, /trace_attributes y /height) a una petición por segundo como mucho", async () => {
  const eventos = [];
  const { fetch } = servir(BURGOS, { antes: (reg) => { eventos.push(["fetch", reg.url]); } });
  const esperar = async (ms) => { eventos.push(["esperar", ms]); };
  await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: null });
  const pos = ["/route", "/trace_attributes", "/height"].map((f) => eventos.findIndex((e) => e[0] === "fetch" && e[1].endsWith(f)));
  assert.ok(pos.every((i) => i >= 0) && pos[0] < pos[1] && pos[1] < pos[2], `orden ${pos}`);
  for (let k = 0; k < 2; k++) {
    const entre = eventos.slice(pos[k], pos[k + 1]).filter((e) => e[0] === "esperar").map((e) => e[1]);
    assert.ok(entre.some((ms) => ms >= 1000 && ms <= 1100), `esperas entre peticiones ${k} y ${k + 1}: ${entre}`);
  }
  assert.equal(eventos.filter((e) => e[0] === "fetch").length, 3, "ida = 3 peticiones");
});

test("reintento ante 429 (altitud) y 5xx (Valhalla), con espera creciente", async () => {
  let vistos429 = 0, vistos503 = 0;
  const { fetch, llamadas } = servir(BURGOS, { reserva: true,
    antes: (reg) => {
      if (esElevacion(reg) && vistos429 < 2) { vistos429++; return new Response("{}", { status: 429 }); }
      if (reg.url.endsWith("/trace_attributes") && vistos503 < 1) { vistos503++; return new Response("{}", { status: 503 }); }
    },
  });
  const { esperar, esperas } = esperador();
  const r = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: null });
  assert.equal(r.tramos.length, 644);
  assert.equal(vistos429, 2);
  assert.equal(llamadas.filter((l) => l.url.endsWith("/trace_attributes")).length, 2);
  const reintentos = esperas.filter((ms) => ms >= 2000);
  assert.ok(reintentos.includes(2000), `5xx espera 2 s: ${esperas}`);
  const i5 = reintentos.indexOf(5000), i15 = reintentos.indexOf(15000);
  assert.ok(i5 >= 0 && i15 > i5, `429: 5 s y luego 15 s: ${reintentos}`);
});

test("Retry-After del 429 manda si es mayor", async () => {
  let n = 0;
  const { fetch } = servir(GUGGEN, { reserva: true,
    antes: (reg) => {
      if (esElevacion(reg) && n++ === 0) return new Response("{}", { status: 429, headers: { "retry-after": "20" } });
    },
  });
  const { esperar, esperas } = esperador();
  await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar, cache: null });
  assert.ok(esperas.includes(20000), String(esperas));
});

test("Valhalla caído: Error en castellano con servicio «valhalla» tras cuatro intentos", async () => {
  const { fetch, llamadas } = servir(BURGOS, { antes: () => new Response("{}", { status: 503 }) });
  const { esperar, esperas } = esperador();
  await assert.rejects(
    obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: null }),
    (e) => {
      assert.ok(e instanceof Error && e instanceof ErrorRuta);
      assert.equal(e.servicio, "valhalla");
      assert.match(e.mensaje, /^El servicio de rutas \(Valhalla\) no responde ahora mismo\. Inténtalo de nuevo/);
      assert.equal(e.message, e.mensaje);
      return true;
    });
  assert.equal(llamadas.length, 4);
  assert.deepEqual(esperas.filter((ms) => ms >= 2000), [2000, 5000, 15000]);
});

test("fallo de red (fetch lanza): mismo trato que un 5xx", async () => {
  const f = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(
    obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch: f, esperar: esperador().esperar, cache: null }),
    (e) => e.servicio === "valhalla" && /no responde/.test(e.mensaje));
});

test("Valhalla 400 «sin carretera cerca»: error inmediato, sin reintentos", async () => {
  const { fetch, llamadas } = servir(BURGOS, {
    antes: () => new Response(JSON.stringify({ error_code: 171, error: "No suitable edges near location", status_code: 400 }), { status: 400 }),
  });
  await assert.rejects(
    obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null }),
    (e) => e.servicio === "valhalla" && /^No hay una carretera transitable cerca del origen o del destino/.test(e.mensaje));
  assert.equal(llamadas.length, 1);
});

test("altitud saturada del todo: Error con servicio «altitud»", async () => {
  const { fetch } = servir(BURGOS, { reserva: true, antes: (reg) => (esElevacion(reg) ? new Response("{}", { status: 429 }) : undefined) });
  await assert.rejects(
    obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null }),
    (e) => e.servicio === "altitud" && /^El servicio de altitud \(Open-Meteo\) está saturado/.test(e.mensaje));
});

test("respuesta de altitud con otro número de valores: error en castellano", async () => {
  const { fetch } = servir(GUGGEN, { reserva: true, antes: (reg) => (esElevacion(reg) ? new Response(JSON.stringify({ elevation: [1, 2] })) : undefined) });
  await assert.rejects(
    obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null }),
    (e) => e.servicio === "altitud" && /respuesta inesperada/.test(e.mensaje));
});

test("map_snap de reserva si edge_walk da 400", async () => {
  const { fetch, llamadas } = servir(GUGGEN, {
    antes: (reg) => (reg.cuerpo?.shape_match === "edge_walk" ? new Response(JSON.stringify({ error_code: 444 }), { status: 400 }) : undefined),
  });
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null });
  assert.equal(r.tramos.length, 7);
  assert.deepEqual(llamadas.filter((l) => l.url.endsWith("/trace_attributes")).map((l) => l.cuerpo.shape_match), ["edge_walk", "map_snap"]);
});

test("ruta con ferri: error, no se calcula", async () => {
  const fix = structuredClone(GUGGEN);
  fix.valhalla.route.trip.summary.has_ferry = true;
  await assert.rejects(
    obtenerTrayecto(fix.origen, fix.destino, { fetch: servir(fix).fetch, esperar: esperador().esperar, cache: null }),
    (e) => e.servicio === "valhalla" && /ferri/.test(e.mensaje));
});

test("altitud sin dato en algún punto: se repite la del vecino y se avisa", async () => {
  const { fetch } = servir(GUGGEN, { reserva: true,
    antes: (reg) => {
      if (!esElevacion(reg)) return undefined;
      const el = parejas(reg).map(([a, b], i) => (i === 3 ? null : GUGGEN.altitud[`${a},${b}`]));
      return new Response(JSON.stringify({ elevation: el }));
    },
  });
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null });
  assert.ok(r.avisos.some((a) => /sin dato de altitud/.test(a)));
  assert.ok(r.tramos.every((t) => Number.isFinite(t.alt)));
});

test("coordenadas inválidas: error en castellano", async () => {
  await assert.rejects(obtenerTrayecto({ lat: NaN, lon: 0 }, { lat: 1, lon: 1 }, { cache: null }), /origen/);
  await assert.rejects(obtenerTrayecto({ lat: 1, lon: 1 }, undefined, { cache: null }), /destino/);
});

// ------------------------------------------------------------------------------------------ caché

test("caché en memoria: la segunda llamada no toca la red", async () => {
  const { fetch, llamadas } = servir(BURGOS);
  const { esperar } = esperador();
  const a = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: null });
  const n = llamadas.length;
  const sinRed = async () => { throw new Error("no debería haber red"); };
  const b = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch: sinRed, esperar, cache: null });
  assert.equal(llamadas.length, n);
  assert.deepEqual(b, a);
  // la clave es la de los extremos redondeados: otro punto dentro de la misma celda de ~100 m sale igual
  const c = await obtenerTrayecto({ lat: 43.26302, lon: -2.93498 }, BURGOS.destino, { fetch: sinRed, esperar, cache: null });
  assert.deepEqual(c, a);
  // y lo devuelto es una copia: tocarla no estropea la caché
  b.tramos[0].dh = 9999;
  const d = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch: sinRed, esperar, cache: null });
  assert.notEqual(d.tramos[0].dh, 9999);
});

test("caché en localStorage: clave con PREFIJO, sobrevive a la memoria y recorta decimales sin cambiar el cálculo", async () => {
  const alm = new AlmacenFalso();
  const { fetch } = servir(BURGOS);
  const { esperar } = esperador();
  const a = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar, cache: alm });
  assert.deepEqual([...alm.d.keys()], [`${PREFIJO}ruta:43.263,-2.935>42.340,-3.704`]);   // con Valhalla no se guarda altitud

  vaciarCacheMemoria();   // como una página recién abierta
  const sinRed = async () => { throw new Error("no debería haber red"); };
  const b = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch: sinRed, esperar, cache: alm });
  assert.equal(b.tramos.length, a.tramos.length);
  assert.equal(b.km, a.km);
  assert.equal(b.sinLimiteKm, a.sinLimiteKm);
  assert.deepEqual(b.avisos, a.avisos);
  assert.equal(b.puntos.length, a.puntos.length);
  a.tramos.forEach((t, i) => {
    const u = b.tramos[i];
    assert.equal(u.clase, t.clase); assert.equal(u.via, t.via);
    assert.equal(u.vLimite, t.vLimite);
    for (const k of ["km0", "L", "dh", "alt", "rumbo", "vEstimada", "lat", "lon"]) {
      if (t[k] === null) assert.equal(u[k], null);
      else assert.ok(Math.abs(u[k] - t[k]) < 0.06, `${k} en ${i}: ${u[k]} vs ${t[k]}`);
    }
  });
  const peso = alm.getItem(`${PREFIJO}ruta:43.263,-2.935>42.340,-3.704`).length;
  assert.ok(peso < 130000, `la ruta de 161 km pesa ${peso} bytes en localStorage`);
});

test("caché: como mucho 10 rutas, la más antigua sale", async () => {
  const alm = new AlmacenFalso();
  alm.setItem("otraPagina:algo", "1");          // lo ajeno no se toca
  alm.setItem(`${PREFIJO}favoritos:v1`, "[]");   // ni lo propio de otros módulos
  const { fetch, llamadas } = servir(GUGGEN);
  const { esperar } = esperador();
  const destino = (i) => ({ lat: 43.2687 + 0.002 * i, lon: -2.934 });
  for (let i = 0; i < 11; i++) await obtenerTrayecto(GUGGEN.origen, destino(i), { fetch, esperar, cache: alm });
  const rutas = [...alm.d.keys()].filter((k) => k.startsWith(`${PREFIJO}ruta:`));
  assert.equal(rutas.length, 10);
  assert.ok(!rutas.some((k) => k.endsWith(">43.269,-2.934")), "la primera ha salido");   // destino(0) = 43.2687 → 43.269
  assert.ok(alm.getItem("otraPagina:algo") && alm.getItem(`${PREFIJO}favoritos:v1`));

  // la memoria también guarda 10: la última no pide red, la primera sí
  const n = llamadas.length;
  await obtenerTrayecto(GUGGEN.origen, destino(10), { fetch, esperar, cache: alm });
  assert.equal(llamadas.length, n);
  await obtenerTrayecto(GUGGEN.origen, destino(0), { fetch, esperar, cache: alm });
  assert.ok(llamadas.length > n);
});

test("sin localStorage (Node): solo memoria, sin errores", async () => {
  const { fetch } = servir(GUGGEN);
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar });
  assert.equal(r.tramos.length, 7);
});

test("almacén que falla (cuota, acceso denegado): el trayecto sale igual", async () => {
  const roto = { length: 0, key: () => null, getItem() { throw new Error("denegado"); }, setItem() { throw new Error("cuota"); }, removeItem() {} };
  const { fetch } = servir(GUGGEN);
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: roto });
  assert.equal(r.tramos.length, 7);
});

// ------------------------------------------------------------------------------------------ altitud cada 500 m y caché por celda

// referencia: altitud de los nodos de 250 m grabada junto a cada trayecto
function referencia250(fix, r) {
  const cum = distanciasAcumuladas(r.puntos);
  const nodos = remuestrear(r.puntos, cum);
  const total = nodos.at(-1).d;
  const z = nodos.map((nd) => fix.altitud250[peticionNodo(nd, total, fix.origen, fix.destino).texto]);
  assert.ok(z.every(Number.isFinite), "falta altitud de referencia");
  return construirTramos(nodos, z, prepararAristas(fix.valhalla.trace.edges, cum));
}
const desnivel = (tramos) => {
  let sube = 0, baja = 0;
  for (const t of tramos) { if (t.dh > 0) sube += t.dh; else baja -= t.dh; }
  return { sube, baja };
};

test("altitud cada 500 m frente a cada 250 m: mismo desnivel acumulado, la mitad de puntos", async (t) => {
  const { fetch, llamadas } = servir(BURGOS, { reserva: true });
  const r = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null });
  const ref = referencia250(BURGOS, r);
  const a = desnivel(r.tramos), b = desnivel(ref);
  t.diagnostic(`Moyúa→Burgos, subida ${Math.round(a.sube)} m (500 m) frente a ${Math.round(b.sube)} m (250 m); `
    + `bajada ${Math.round(a.baja)} m frente a ${Math.round(b.baja)} m`);
  assert.ok(Math.abs(a.sube - b.sube) / b.sube < 0.02, `subida ${a.sube} vs ${b.sube}`);
  assert.ok(Math.abs(a.baja - b.baja) / b.baja < 0.03, `bajada ${a.baja} vs ${b.baja}`);
  const errMax = Math.max(...r.tramos.map((x, i) => Math.abs(x.alt - ref[i].alt)));
  assert.ok(errMax < 25, `error máximo de altitud ${errMax} m`);
  // puntos pedidos: ~ la mitad de los 645 nodos
  const puntos = llamadas.filter(esElevacion).flatMap(parejas).length;
  assert.ok(puntos >= 320 && puntos <= 330, `puntos de altitud ${puntos}`);
  assert.equal(puntos, BURGOS.puntosAltitud);
});

test("vuelta Burgos→Moyúa tras la ida: pide como mucho el 20 % de los puntos de la ida", async (t) => {
  const ida = servir(BURGOS, { reserva: true });
  const ri = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch: ida.fetch, esperar: esperador().esperar, cache: null });
  const puntosIda = ida.llamadas.filter(esElevacion).flatMap(parejas).length;

  const vuelta = servir(VUELTA, { reserva: true });   // el fixture de la vuelta solo trae las altitudes que hubo que pedir de verdad
  const rv = await obtenerTrayecto(VUELTA.origen, VUELTA.destino, { fetch: vuelta.fetch, esperar: esperador().esperar, cache: null });
  const puntosVuelta = vuelta.llamadas.filter(esElevacion).flatMap(parejas).length;
  t.diagnostic(`puntos de altitud: ida ${puntosIda}, vuelta ${puntosVuelta} (${Math.round((100 * puntosVuelta) / puntosIda)} %)`);
  assert.ok(puntosVuelta <= 0.2 * puntosIda, `vuelta ${puntosVuelta} de ${puntosIda}`);

  // la vuelta es otra ruta de Valhalla (165,5 km, no 161,1): se calcula entera y es coherente con la ida
  assert.ok(Math.abs(rv.km - 165.485) < 0.6, `km vuelta ${rv.km}`);
  assert.ok(rv.km > ri.km + 3);
  assert.equal(rv.tramos.length, Math.ceil(rv.km * 1000 / TRAMO_M));
  const di = desnivel(ri.tramos), dv = desnivel(rv.tramos);
  t.diagnostic(`desnivel ida +${Math.round(di.sube)}/-${Math.round(di.baja)} m; vuelta +${Math.round(dv.sube)}/-${Math.round(dv.baja)} m`);
  assert.ok(Math.abs(dv.sube - di.baja) / di.baja < 0.06, `la subida de la vuelta ${dv.sube} ≈ la bajada de la ida ${di.baja}`);
  assert.ok(Math.abs(dv.baja - di.sube) / di.sube < 0.06, `la bajada de la vuelta ${dv.baja} ≈ la subida de la ida ${di.sube}`);
  // y frente a la referencia de 250 m de la propia vuelta
  const ref = referencia250(VUELTA, rv), b = desnivel(ref);
  assert.ok(Math.abs(dv.sube - b.sube) / b.sube < 0.04 && Math.abs(dv.baja - b.baja) / b.baja < 0.04,
    `vuelta ${dv.sube}/${dv.baja} vs 250 m ${b.sube}/${b.baja}`);
  assert.ok(Math.max(...rv.tramos.map((x, i) => Math.abs(x.alt - ref[i].alt))) < 45);
});

test("la caché de altitud persiste en localStorage y la vuelta la reutiliza al abrir la página de nuevo", async () => {
  const alm = new AlmacenFalso();
  await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch: servir(BURGOS, { reserva: true }).fetch, esperar: esperador().esperar, cache: alm });
  const guardado = JSON.parse(alm.getItem(`${PREFIJO}altitud:v1`));
  assert.equal(guardado.v, 1);
  assert.equal(guardado.c.length, BURGOS.puntosAltitud);
  assert.match(guardado.c[0][0], /^43\.\d{3},-2\.\d{3}$/);

  vaciarCacheMemoria();   // página recién abierta: la caché de rutas y la de altitud vienen de localStorage
  const vuelta = servir(VUELTA, { reserva: true });
  const rv = await obtenerTrayecto(VUELTA.origen, VUELTA.destino, { fetch: vuelta.fetch, esperar: esperador().esperar, cache: alm });
  assert.equal(rv.tramos.length, 662);
  assert.ok(vuelta.llamadas.filter(esElevacion).flatMap(parejas).length <= 0.2 * BURGOS.puntosAltitud);
  assert.equal(JSON.parse(alm.getItem(`${PREFIJO}altitud:v1`)).c.length, BURGOS.puntosAltitud + VUELTA.puntosAltitud);
});

test("con cache: null la altitud solo vive en memoria (no se escribe nada)", async () => {
  const alm = new AlmacenFalso();
  await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch: servir(GUGGEN, { reserva: true }).fetch, esperar: esperador().esperar, cache: null });
  assert.equal(alm.length, 0);
  assert.ok(celdasAltitud().length > 0);
});

test("poda de la caché de altitud: 20.000 celdas, salen las más antiguas, también del almacén", () => {
  const alm = new AlmacenFalso();
  const clave = (i) => `${(40 + Math.floor(i / 1000) * 0.001).toFixed(3)},${(-3 + (i % 1000) * 0.001).toFixed(3)}`;
  const pares = (desde, hasta) => {
    const out = [];
    for (let i = desde; i < hasta; i++) out.push([clave(i), i]);
    return out;
  };
  anotarAltitudes(pares(0, MAX_CELDAS_ALTITUD), alm);
  assert.equal(celdasAltitud().length, MAX_CELDAS_ALTITUD);
  assert.equal(JSON.parse(alm.getItem(`${PREFIJO}altitud:v1`)).c.length, MAX_CELDAS_ALTITUD);

  const nuevas = pares(MAX_CELDAS_ALTITUD, MAX_CELDAS_ALTITUD + 500);
  anotarAltitudes(nuevas, alm);
  const claves = celdasAltitud();
  assert.equal(claves.length, MAX_CELDAS_ALTITUD);
  assert.ok(!claves.includes(clave(0)) && !claves.includes(clave(499)), "las 500 más antiguas han salido");
  assert.ok(claves.includes(clave(500)), "la 501.ª sigue");
  assert.ok(claves.includes(nuevas.at(-1)[0]));
  const c = JSON.parse(alm.getItem(`${PREFIJO}altitud:v1`)).c;
  assert.equal(c.length, MAX_CELDAS_ALTITUD);
  assert.equal(c[0][0], clave(500));
  assert.equal(c.at(-1)[0], nuevas.at(-1)[0]);

  // lo ya anotado no se pisa ni se rejuvenece
  anotarAltitudes([[clave(500), 99999]], alm);
  assert.equal(celdasAltitud()[0], clave(500));
  assert.equal(JSON.parse(alm.getItem(`${PREFIJO}altitud:v1`)).c[0][1], 500);
});

test("poda al cargar: un almacén con más celdas de la cuenta se recorta", () => {
  const alm = new AlmacenFalso();
  const c = [];
  for (let i = 0; i < MAX_CELDAS_ALTITUD + 300; i++) c.push([`celda${i}`, i]);
  alm.setItem(`${PREFIJO}altitud:v1`, JSON.stringify({ v: 1, c }));
  anotarAltitudes([], alm);
  assert.equal(celdasAltitud().length, MAX_CELDAS_ALTITUD);
  assert.equal(celdasAltitud()[0], "celda300");
});

test("almacén de altitud con basura o de otra versión: se ignora", async () => {
  for (const basura of ["no es json", JSON.stringify({ v: 2, c: [["43.263,-2.935", 5]] }), JSON.stringify({ v: 1, c: "x" })]) {
    vaciarCacheMemoria();
    const alm = new AlmacenFalso();
    alm.setItem(`${PREFIJO}altitud:v1`, basura);
    const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch: servir(GUGGEN, { reserva: true }).fetch, esperar: esperador().esperar, cache: alm });
    assert.equal(r.tramos.length, 7);
  }
});

test("buscarCelda: la propia, si no la vecina más cercana, si no nada", () => {
  const cel = new Map([["43.263,-2.935", 31], ["43.264,-2.935", 40], ["43.270,-2.940", 50]]);
  assert.equal(buscarCelda(43.2631, -2.9351, cel), "43.263,-2.935");
  assert.equal(buscarCelda(43.2638, -2.9349, cel), "43.264,-2.935");          // la propia celda es 43.264,-2.935
  assert.equal(buscarCelda(43.2626, -2.9356, cel), "43.263,-2.935");          // vecina
  assert.equal(buscarCelda(43.2646, -2.9350, cel), "43.264,-2.935");          // vecina (43.265 está vacía, 43.264 a una celda)
  assert.equal(buscarCelda(43.2670, -2.9350, cel), null);                      // a dos celdas o más: nada
  assert.equal(celda(43.2631, -2.9351), "43.263,-2.935");
});

test("elegirNodos: sin caché son los nodos pares y el último", () => {
  const nodosDe = (n, ultimaL = TRAMO_M) => Array.from({ length: n + 1 },
    (_, i) => ({ d: i === n ? (n - 1) * TRAMO_M + ultimaL : i * TRAMO_M, lat: 0, lon: 0 }));
  assert.deepEqual(elegirNodos(nodosDe(8), []), [0, 2, 4, 6, 8]);
  assert.deepEqual(elegirNodos(nodosDe(7), []), [0, 2, 4, 6, 7]);              // último tramo de 250 m: se pide el final
  assert.deepEqual(elegirNodos(nodosDe(7, 100), []), [0, 2, 4, 6]);             // último tramo de 100 m: sobra
  assert.deepEqual(elegirNodos(nodosDe(1, 40), []), [0]);
  assert.equal(elegirNodos(nodosDe(644), []).length, 323);
});

test("elegirNodos: nunca queda un hueco mayor que 500 m × tolerancia entre muestras, con cualquier caché", () => {
  const nodos = Array.from({ length: 401 }, (_, i) => ({ d: i * TRAMO_M, lat: 0, lon: 0 }));
  const total = nodos.at(-1).d;
  let semilla = 12345;
  const azar = () => (semilla = (semilla * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let prueba = 0; prueba < 200; prueba++) {
    const n = Math.floor(azar() * 160);
    const muestras = Array.from({ length: n }, () => ({ d: Math.round(azar() * total), z: 0 })).sort((a, b) => a.d - b.d);
    const idx = elegirNodos(nodos, muestras);
    assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
    assert.ok(idx.every((i) => i % 2 === 0 || i === 400), "solo nodos pares y el último");
    const todas = [...muestras.map((m) => m.d), ...idx.map((i) => nodos[i].d)].sort((a, b) => a - b);
    assert.ok(todas[0] <= GAP_ALTITUD_M / 4 + 1e-9, `primera muestra a ${todas[0]}`);
    assert.ok(total - todas.at(-1) <= GAP_ALTITUD_M / 4 + 1e-9, `última muestra a ${total - todas.at(-1)} del final`);
    for (let i = 1; i < todas.length; i++) {
      assert.ok(todas[i] - todas[i - 1] <= GAP_ALTITUD_M * TOLERANCIA_GAP + 1e-6, `hueco de ${todas[i] - todas[i - 1]} m (prueba ${prueba})`);
    }
  }
  // una caché que ya cubre la ruta entera: no se pide nada
  const cubierta = Array.from({ length: 41 }, (_, i) => ({ d: i * 250, z: 0 }));
  assert.deepEqual(elegirNodos(nodos.slice(0, 41), cubierta), []);
});

test("interpolarAltitud: lineal entre muestras y constante fuera de ellas", () => {
  const nodos = [0, 250, 500, 750, 1000, 1250].map((d) => ({ d }));
  assert.deepEqual(interpolarAltitud(nodos, [{ d: 500, z: 100 }, { d: 1000, z: 200 }]), [100, 100, 100, 150, 200, 200]);
  assert.deepEqual(interpolarAltitud(nodos, [{ d: 700, z: 7 }]), [7, 7, 7, 7, 7, 7]);
  assert.deepEqual(interpolarAltitud(nodos, [{ d: 1000, z: 200 }, { d: 0, z: 0 }]), [0, 50, 100, 150, 200, 200]);
});

test("muestrasDeCache: un tramo contiguo en la misma celda es una sola muestra, en su punto medio", () => {
  const pts = [[43.2630, -2.9350], [43.2632, -2.9350], [43.2634, -2.9350], [43.2700, -2.9350]];
  const cum = [0, 22, 44, 800];
  const cel = new Map([["43.263,-2.935", 30]]);
  assert.deepEqual(muestrasDeCache(pts, cum, cel), [{ d: 22, z: 30 }]);   // los tres primeros puntos
  assert.deepEqual(muestrasDeCache(pts, cum, new Map()), []);
});

// ------------------------------------------------------------------------------------------ altitud con Valhalla /height

test("Valhalla /height: una sola petición de altitud por trayecto, con todos los nodos de 250 m", async () => {
  const { fetch, llamadas } = servir(BURGOS);
  const r = await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null });
  assert.deepEqual(llamadas.map((l) => l.url.replace("https://valhalla1.openstreetmap.de", "")),
    ["/route", "/trace_attributes", "/height"], "ida = 3 peticiones y ninguna a Open-Meteo");
  const h = llamadas[2];
  assert.equal(h.metodo, "POST");
  assert.equal(h.url, "https://valhalla1.openstreetmap.de/height");
  assert.equal(h.cuerpo.shape.length, BURGOS.puntosAltura);
  assert.ok(h.cuerpo.shape.length >= 640 && h.cuerpo.shape.length <= 645, `${h.cuerpo.shape.length} puntos para 645 nodos`);
  assert.ok(h.cuerpo.shape.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)));
  assert.ok(!r.avisos.includes(AVISO_RESERVA));
  // alturas enteras de Valhalla: Moyúa ~23 m, catedral de Burgos ~864 m
  assert.ok(r.tramos[0].alt > 15 && r.tramos[0].alt < 40, `Moyúa ${r.tramos[0].alt}`);
  assert.ok(Math.abs(r.tramos.at(-1).alt - 864) < 15, `Burgos ${r.tramos.at(-1).alt}`);
});

test("Valhalla /height, privacidad: ≤ 2 km de origen o destino con 3 decimales, el resto con 4; sin duplicados", async () => {
  const { fetch, llamadas } = servir(BURGOS);
  await obtenerTrayecto(BURGOS.origen, BURGOS.destino, { fetch, esperar: esperador().esperar, cache: null });
  const forma = llamadas.find(esAltura).cuerpo.shape;
  assert.equal(new Set(forma.map((p) => `${p.lat},${p.lon}`)).size, forma.length, "sin repetidos");
  const o = [BURGOS.origen.lat, BURGOS.origen.lon], d = [BURGOS.destino.lat, BURGOS.destino.lon];
  let cerca = 0, lejos = 0;
  for (const p of forma) {
    const dist = Math.min(haversineM([p.lat, p.lon], o), haversineM([p.lat, p.lon], d));
    const dec = Math.max(decimales(String(p.lat)), decimales(String(p.lon)));
    if (dist <= ZONA_EXTREMOS_M) {
      cerca++;
      assert.ok(dec <= 3, `${p.lat},${p.lon} a ${Math.round(dist)} m lleva ${dec} decimales`);
    } else {
      lejos++;
      assert.ok(dec <= 4);
    }
  }
  assert.ok(cerca > 10 && lejos > 500, `cerca ${cerca}, lejos ${lejos}`);
  assert.ok(forma.some((p) => decimales(String(p.lat)) === 4), "el resto de la ruta va con 4 decimales");
  const finos = forma.filter((p) => decimales(String(p.lat)) === 4 || decimales(String(p.lon)) === 4);
  assert.ok(finos.every((p) => Math.min(haversineM([p.lat, p.lon], o), haversineM([p.lat, p.lon], d)) > ZONA_EXTREMOS_M));
  // y la de /route también va con 3 decimales
  assert.deepEqual(llamadas[0].cuerpo.locations, [{ lat: 43.263, lon: -2.935 }, { lat: 42.34, lon: -3.704 }]);
});

test("Valhalla /height: más de 5.000 puntos se trocean en lotes de 5.000", async () => {
  const pts = [];
  for (let i = 0; i <= 130; i++) pts.push([40 + i * 0.09, -3]);   // ~1.300 km hacia el norte
  const forma = codificarPolyline(pts, 6);
  const edges = [{ begin_shape_index: 0, end_shape_index: pts.length - 1, speed_limit: 120, speed: 100,
    road_class: "motorway", use: "road", names: ["A-1"], length: 1300 }];
  const llamadas = [];
  const f = async (url, init = {}) => {
    const u = String(url), cuerpo = init.body ? JSON.parse(init.body) : null;
    llamadas.push({ url: u, cuerpo });
    if (u.endsWith("/route")) return new Response(JSON.stringify({ trip: { summary: { length: 1300 }, legs: [{ shape: forma }] } }));
    // una ruta de 1.300 km no cabe en un edge_walk (1.000 km): la forma va por trozos y cada trozo se devuelve tal cual, con una arista
    if (u.endsWith("/trace_attributes")) {
      const n = decodificarPolyline(cuerpo.encoded_polyline).length;
      return new Response(JSON.stringify({ shape: cuerpo.encoded_polyline, edges: [{ ...edges[0], end_shape_index: n - 1 }] }));
    }
    if (u.endsWith("/height")) return new Response(JSON.stringify({ height: cuerpo.shape.map((p) => Math.round(p.lat * 10)) }));
    return new Response("?", { status: 404 });
  };
  const r = await obtenerTrayecto({ lat: 40, lon: -3 }, { lat: 51.7, lon: -3 }, { fetch: f, esperar: esperador().esperar, cache: null });
  const alturas = llamadas.filter(esAltura);
  const nodos = r.tramos.length + 1;
  assert.ok(nodos > 5000, `${nodos} nodos`);
  assert.deepEqual(alturas.map((l) => l.cuerpo.shape.length), [LOTE_ALTURA, nodos - LOTE_ALTURA]);
  assert.equal(llamadas.length, 1 + llamadas.filter((l) => l.url.endsWith("/trace_attributes")).length + 2);
  assert.ok(!r.avisos.includes(AVISO_RESERVA));
  assert.ok(Math.abs(r.tramos[0].alt - 400) < 2 && Math.abs(r.tramos.at(-1).alt - 517) < 2);
  assert.ok(r.tramos.every((x, i, v) => i === 0 || x.alt >= v[i - 1].alt - 1e-9), "la altura del segundo lote engancha con la del primero");
});

test("reserva: /height falla o devuelve algo que no cuadra → Open-Meteo cada 500 m y aviso", async () => {
  const casos = {
    "400": () => new Response(JSON.stringify({ error_code: 312 }), { status: 400 }),
    "longitudes que no cuadran": () => new Response(JSON.stringify({ height: [1, 2] })),
    "valores nulos": (reg) => new Response(JSON.stringify({ height: reg.cuerpo.shape.map((_, i) => (i === 2 ? null : 10)) })),
    "valor absurdo (sin dato = -32768)": (reg) => new Response(JSON.stringify({ height: reg.cuerpo.shape.map((_, i) => (i === 1 ? -32768 : 10)) })),
    "sin campo height": () => new Response(JSON.stringify({ shape: [] })),
    "no es JSON": () => new Response("<html>"),
  };
  const sinReserva = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino,
    { fetch: servir(GUGGEN).fetch, esperar: esperador().esperar, cache: null });
  for (const [nombre, respuesta] of Object.entries(casos)) {
    vaciarCacheMemoria();
    const { fetch, llamadas } = servir(GUGGEN, { antes: (reg) => (esAltura(reg) ? respuesta(reg) : undefined) });
    const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null });
    assert.ok(r.avisos.includes(AVISO_RESERVA), `${nombre}: sin aviso (${r.avisos})`);
    assert.ok(llamadas.filter(esElevacion).length >= 1, `${nombre}: no usó Open-Meteo`);
    assert.equal(r.tramos.length, 7);
    assert.ok(r.tramos.every((t) => Number.isFinite(t.alt) && Number.isFinite(t.dh)));
    // la reserva da altitudes del mismo orden que Valhalla (Bilbao, entre 10 y 40 m)
    r.tramos.forEach((t, i) => assert.ok(Math.abs(t.alt - sinReserva.tramos[i].alt) < 15, `${nombre}: tramo ${i}`));
  }
  assert.match(AVISO_RESERVA, /^Altitud de reserva \(Open-Meteo\)/);
});

test("reserva: /height con 503 se reintenta (2 s, 5 s, 15 s) y solo entonces cae a Open-Meteo", async () => {
  const { fetch, llamadas } = servir(GUGGEN, { antes: (reg) => (esAltura(reg) ? new Response("{}", { status: 503 }) : undefined) });
  const { esperar, esperas } = esperador();
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar, cache: null });
  assert.equal(llamadas.filter(esAltura).length, 4);
  assert.deepEqual(esperas.filter((ms) => ms >= 2000 && ms <= 15000 && ms !== 1100), [2000, 5000, 15000]);
  assert.ok(r.avisos.includes(AVISO_RESERVA));
});

test("/height con un 503 y luego bien: se queda con Valhalla, sin aviso", async () => {
  let n = 0;
  const { fetch, llamadas } = servir(GUGGEN, { antes: (reg) => (esAltura(reg) && n++ === 0 ? new Response("{}", { status: 503 }) : undefined) });
  const r = await obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null });
  assert.equal(llamadas.filter(esAltura).length, 2);
  assert.equal(llamadas.filter(esElevacion).length, 0);
  assert.deepEqual(r.avisos, []);
});

test("reserva y también Open-Meteo caído: Error con servicio «altitud»", async () => {
  const { fetch } = servir(GUGGEN, { reserva: true, antes: (reg) => (esElevacion(reg) ? new Response("{}", { status: 503 }) : undefined) });
  await assert.rejects(
    obtenerTrayecto(GUGGEN.origen, GUGGEN.destino, { fetch, esperar: esperador().esperar, cache: null }),
    (e) => e.servicio === "altitud" && /^El servicio de altitud \(Open-Meteo\) no responde/.test(e.mensaje));
});

test("desnivel con Valhalla /height frente a Open-Meteo a 250 m (referencia grabada), ida y vuelta", async (t) => {
  const cifras = {};
  for (const [nombre, fix] of [["ida", BURGOS], ["vuelta", VUELTA]]) {
    const r = await obtenerTrayecto(fix.origen, fix.destino, { fetch: servir(fix).fetch, esperar: esperador().esperar, cache: null });
    assert.ok(!r.avisos.includes(AVISO_RESERVA));
    const ref = referencia250(fix, r);
    const a = desnivel(r.tramos), b = desnivel(ref);
    cifras[nombre] = a;
    t.diagnostic(`${nombre}: Valhalla +${Math.round(a.sube)}/-${Math.round(a.baja)} m; Open-Meteo 250 m +${Math.round(b.sube)}/-${Math.round(b.baja)} m `
      + `(${Math.round((100 * (a.sube - b.sube)) / b.sube)} % / ${Math.round((100 * (a.baja - b.baja)) / b.baja)} %)`);
    assert.ok(Math.abs(a.sube - b.sube) / b.sube < 0.10, `${nombre}: subida ${a.sube} vs ${b.sube}`);
    assert.ok(Math.abs(a.baja - b.baja) / b.baja < 0.15, `${nombre}: bajada ${a.baja} vs ${b.baja}`);
    assert.ok(Math.max(...r.tramos.map((x, i) => Math.abs(x.alt - ref[i].alt))) < 45, `${nombre}: altitud por tramo`);
    assert.ok(r.tramos.every((x) => x.clase !== "autopista" || Math.abs(x.dh) <= 0.07 * x.L + 1e-9));
  }
  // la subida de una dirección es la bajada de la otra
  assert.ok(Math.abs(cifras.vuelta.baja - cifras.ida.sube) / cifras.ida.sube < 0.06);
  assert.ok(Math.abs(cifras.vuelta.sube - cifras.ida.baja) / cifras.ida.baja < 0.06);
});
