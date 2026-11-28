// Pruebas del botón «Abrir en Google Maps»: js/navegacion.js (URL, orden de las paradas, partición en tramos de 3) y su cableado en app.js / index.html.
//   node --test tests/navegacion.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parametros, tramosSinteticos, meteoFija, masa } from "../js/motor.js";
import { evaluarViaje } from "../js/veredicto.js";
import { planificarViaje, cambiarParadaViaje, alternativasViaje } from "../js/calculo.js";
import {
  MAX_PARADAS_GOOGLE, TEXTO_GOOGLE, FRASE_PRIVACIDAD_NAVEGACION, nombreCorto, puntosDelRecorrido, tramosGoogleMaps, urlGoogleMaps, navegacionDelTrayecto,
} from "../js/navegacion.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = (r) => join(aqui, "..", r);
const leer = (r) => JSON.parse(readFileSync(raiz(r), "utf8"));
const texto = (r) => readFileSync(raiz(r), "utf8");
const P = parametros(leer("datos/vehiculo.json"));
const CURVA = leer("datos/curva_carga.json");
const SAL = Date.UTC(2026, 11, 1, 8, 0);
const KM_GRADO = 111.195;
const meteo = meteoFija({ T: 8, v: 0, d: 0, p: 0 });
const sinPrecios = { toyota_go: null, toyota_active: null, toyota_activeplus: null, zunder_app: null, tesla_app: null };

// ---- URL

const A = { lat: 43.26301, lon: -2.93499 };
const B = { lat: 36.52, lon: -6.28 };
const pt = (n, lat, lon, tipo = "carga") => ({ tipo, numero: n, nombre: `Punto ${n}`, lat, lon, km: n });

test("urlGoogleMaps: origen, destino, paradas en orden separadas por %7C, 5 decimales y travelmode=driving", () => {
  const url = urlGoogleMaps({ origen: A, waypoints: [{ lat: 42.1, lon: -3 }, { lat: 40.416775, lon: -3.70379 }], destino: B });
  assert.equal(url, "https://www.google.com/maps/dir/?api=1&origin=43.26301,-2.93499&destination=36.52000,-6.28000&waypoints=42.10000,-3.00000%7C40.41678,-3.70379&travelmode=driving");
  assert.ok(!url.includes("|"), "la barra va codificada");
  const u = new URL(url);
  assert.equal(u.searchParams.get("waypoints"), "42.10000,-3.00000|40.41678,-3.70379", "el navegador la decodifica a la barra");
  for (const n of url.match(/-?\d+\.\d+/g)) assert.match(n, /^-?\d+\.\d{5}$/, `${n} lleva 5 decimales`);
});

test("urlGoogleMaps: sin paradas, solo origen y destino (sin waypoints)", () => {
  const url = urlGoogleMaps({ origen: A, waypoints: [], destino: B });
  assert.equal(url, "https://www.google.com/maps/dir/?api=1&origin=43.26301,-2.93499&destination=36.52000,-6.28000&travelmode=driving");
  assert.ok(!url.includes("waypoints"));
});

test("nombreCorto: una línea y recortado con puntos suspensivos", () => {
  assert.equal(nombreCorto("  Burgos\t Plaza  Mayor "), "Burgos Plaza Mayor");
  assert.equal(nombreCorto("Carbajosa de la Sagrada, Salamanca - Tejares Nave Aparcamientos"), "Carbajosa de la Sagrada", "solo lo de antes de la coma");
  const largo = nombreCorto("Área de servicio de la autovía del norte, salida 352, Burgos");
  assert.ok(largo.length <= 28 && largo.endsWith("…"));
  assert.equal(nombreCorto(undefined), "");
});

// ---- tramos

test("tramosGoogleMaps: hasta 3 paradas, un solo botón «Abrir en Google Maps» de origen a destino", () => {
  for (const n of [0, 1, 2, 3]) {
    const mid = Array.from({ length: n }, (_, i) => pt(i + 1, 42 - i, -3));
    const t = tramosGoogleMaps(A, mid, B);
    assert.equal(t.length, 1, `${n} paradas`);
    assert.equal(t[0].texto, TEXTO_GOOGLE);
    assert.deepEqual(t[0].origen, A);
    assert.deepEqual(t[0].destino, { lat: B.lat, lon: B.lon });
    assert.deepEqual(t[0].waypoints.map((w) => w.lat), mid.map((m) => m.lat));
  }
  assert.equal(MAX_PARADAS_GOOGLE, 3);
});

test("tramosGoogleMaps: con más de 3 paradas se parte; cada tramo sale donde acaba el anterior y el último acaba en el destino", () => {
  const mid = Array.from({ length: 4 }, (_, i) => ({ ...pt(i + 1, 42 - i, -3), nombre: `Cargador ${i + 1}` }));
  const t = tramosGoogleMaps(A, mid, B);
  assert.equal(t.length, 2);
  assert.equal(t[0].texto, "Google Maps: tramo 1 (hasta Cargador 4)");
  assert.equal(t[1].texto, "Google Maps: tramo 2 (hasta el destino)");
  assert.deepEqual(t[0].waypoints.map((w) => w.lat), [42, 41, 40], "tres paradas dentro del tramo 1");
  assert.deepEqual(t[0].destino, { lat: 39, lon: -3 }, "el tramo 1 acaba en la cuarta parada");
  assert.deepEqual(t[1].origen, t[0].destino, "el tramo 2 sale de ahí");
  assert.deepEqual(t[1].waypoints, []);
  assert.deepEqual(t[1].destino, { lat: B.lat, lon: B.lon });
  // 7 paradas: ningún enlace pasa de 3 paradas intermedias
  const siete = Array.from({ length: 7 }, (_, i) => pt(i + 1, 42 - i, -3));
  const t7 = tramosGoogleMaps(A, siete, B);
  assert.equal(t7.length, 2);
  assert.ok(t7.every((x) => x.waypoints.length <= MAX_PARADAS_GOOGLE));
  // 8 paradas: tres tramos, y todas las paradas aparecen una vez y en orden
  const ocho = Array.from({ length: 8 }, (_, i) => pt(i + 1, 50 - i, -3));
  const t8 = tramosGoogleMaps(A, ocho, B);
  assert.equal(t8.length, 3);
  assert.deepEqual(t8.flatMap((x) => [...x.waypoints, x.destino]).slice(0, 8).map((p) => p.lat), ocho.map((p) => p.lat));
  assert.ok(t8.every((x) => urlGoogleMaps(x).startsWith("https://www.google.com/maps/dir/?api=1&origin=")));
});

test("tramosGoogleMaps no construye ninguna URL: solo datos (la URL se hace al pulsar)", () => {
  const t = tramosGoogleMaps(A, [pt(1, 42, -3)], B);
  assert.ok(t.every((x) => !JSON.stringify(x).includes("http")));
});

// ---- puntos del recorrido: paradas de carga y «Pasando por» en el orden real

const recta = (kmTotal, hacia = 1) => {
  const n = Math.round(kmTotal);
  return Array.from({ length: n + 1 }, (_, i) => [40 + (hacia > 0 ? i : kmTotal - i) / KM_GRADO, -3]);
};
const lugar = (km, nombre) => ({ lat: 40 + km / KM_GRADO, lon: -3, nombre });
const cargaDe = (km, nombre, extra = {}) => ({ cargador: lugar(km, nombre), km, ...extra });

test("puntosDelRecorrido: cargas y «Pasando por» intercalados por su posición en la ruta", () => {
  const trayecto = { puntos: recta(500), por: [lugar(120, "Burgos"), lugar(380, "Madrid")] };
  const plan = { paradas: [cargaDe(60, "C1"), cargaDe(200, "C2"), cargaDe(450, "C3")] };
  const pts = puntosDelRecorrido(trayecto, plan);
  assert.deepEqual(pts.map((p) => p.nombre), ["C1", "Burgos", "C2", "Madrid", "C3"]);
  assert.deepEqual(pts.map((p) => [p.tipo, p.numero]), [["carga", 1], ["por", 1], ["carga", 2], ["por", 2], ["carga", 3]]);
  const t = navegacionDelTrayecto({ ...trayecto, de: A, a: B }, plan);
  assert.equal(t.length, 2, "5 paradas intermedias: dos tramos");
  assert.equal(t[0].texto, "Google Maps: tramo 1 (hasta Madrid)");
  assert.deepEqual(t[0].waypoints.map((w) => w.lat), [40 + 60 / KM_GRADO, 40 + 120 / KM_GRADO, 40 + 200 / KM_GRADO]);
  assert.deepEqual(t[1].waypoints.map((w) => w.lat), [40 + 450 / KM_GRADO], "el tramo 2 lleva la última carga y acaba en el destino");
});

test("puntosDelRecorrido: la carga en el destino de la vuelta va la primera; sin plan ni «por», nada", () => {
  const trayecto = { puntos: recta(300, -1), por: [] };
  const plan = { paradas: [cargaDe(0, "Destino ida", { enDestino: true }), cargaDe(150, "C2")] };
  assert.deepEqual(puntosDelRecorrido(trayecto, plan).map((p) => p.nombre), ["Destino ida", "C2"]);
  assert.deepEqual(puntosDelRecorrido({ puntos: [], por: [] }, { paradas: [] }), []);
  assert.deepEqual(puntosDelRecorrido(undefined, undefined), []);
});

test("un trayecto sin paradas da un solo botón: origen y destino", () => {
  const t = navegacionDelTrayecto({ puntos: recta(100), por: [], de: A, a: B }, { paradas: [], llegadaPct: 34 });
  assert.equal(t.length, 1);
  assert.equal(t[0].texto, TEXTO_GOOGLE);
  assert.equal(urlGoogleMaps(t[0]), "https://www.google.com/maps/dir/?api=1&origin=43.26301,-2.93499&destination=36.52000,-6.28000&travelmode=driving");
});

// ---- con un plan real (planificarViaje) y tras «Cambiar»

function ruta(km, hacia = 1) {
  return tramosSinteticos(km, { v: 100 }).map((t) => {
    const medio = t.km0 + t.L / 2000;
    return { ...t, lat: 40 + (hacia > 0 ? medio : km - medio) / KM_GRADO, lon: -3 };
  });
}
const cargador = (id, km) => ({
  id, nombre: `Cargador ${id}`, operador: "Prueba", lat: 40 + km / KM_GRADO, lon: -3, via: "prueba", potenciaKw: 350, tomasCc: 4, precios: { ...sinPrecios, toyota_go: 0.6 },
});

test("con un plan real: el botón sigue al plan, también después de «Cambiar»", () => {
  const km = 380;
  const comun = { P, crucero: 100, meteo, salidaMs: SAL, masaKg: masa(P), minimo: 20 };
  const tIda = ruta(km, 1), tVuelta = ruta(km, -1);
  const ev = evaluarViaje({ ida: { ...comun, tramos: tIda, soc0: 90 }, vuelta: { ...comun, tramos: tVuelta, soc0: 0 } });
  const fin = { nombre: "Fin", lat: 40 + km / KM_GRADO, lon: -3 };
  const ini = { nombre: "Ini", lat: 40, lon: -3 };
  const pasando = lugar(150, "Pasando");
  const viaje = {
    entrada: { minimo: 20 },
    trayectos: [
      { id: "ida", de: ini, a: fin, por: [pasando], salidaMs: SAL, km, tramos: tIda, puntos: tIda.map((t) => [t.lat, t.lon]), evaluacion: { ...ev.ida, central: ev.ida.adverso } },
      { id: "vuelta", de: fin, a: ini, por: [], salidaMs: SAL, km, tramos: tVuelta, puntos: tVuelta.map((t) => [t.lat, t.lon]), evaluacion: { ...ev.vuelta, central: ev.vuelta.adverso } },
    ],
  };
  const cargadores = [cargador("a", 60), cargador("b", 100), cargador("c", 190), cargador("d", 250), cargador("e", 300)];
  const datos = { cargadores, curva: CURVA, P };
  const estado = planificarViaje(viaje, datos, { pago: "toyota_go" });
  assert.ok(estado.ida.paradas.length >= 1, "la ida necesita carga");
  const [ida, vuelta] = viaje.trayectos;
  const antes = navegacionDelTrayecto(ida, estado.ida);
  const nombres = (plan, tr) => puntosDelRecorrido(tr, plan).map((p) => p.nombre);
  // el «Pasando por» queda entre las paradas por su km, no al final
  const orden = nombres(estado.ida, ida);
  assert.ok(orden.includes("Pasando"));
  const kmDe = (n) => (n === "Pasando" ? 150 : estado.ida.paradas.find((p) => p.cargador.nombre === n).km);
  assert.deepEqual(orden.map(kmDe), [...orden.map(kmDe)].sort((x, y) => x - y), "en el orden real del viaje");
  // los waypoints y los fines de tramo del botón son exactamente esos puntos, en ese orden, y luego el destino
  const pts = puntosDelRecorrido(ida, estado.ida);
  const lista = antes.flatMap((t) => [...t.waypoints, t.destino]);
  assert.deepEqual(lista.slice(0, -1).map((p) => p.lat), pts.map((p) => p.lat));
  assert.deepEqual(antes[0].origen, { lat: ini.lat, lon: ini.lon });
  assert.deepEqual(lista.at(-1), { lat: fin.lat, lon: fin.lon });
  // «Cambiar»: otra alternativa para la parada 0 → el botón lleva el cargador nuevo
  const alts = alternativasViaje(viaje, estado, "ida", 0, datos);
  assert.ok(alts.length >= 1, "hay alternativa para la parada");
  const nuevo = cambiarParadaViaje(viaje, estado, "ida", 0, alts[0].id, datos);
  assert.ok(nuevo, "el cambio vale");
  const despues = navegacionDelTrayecto(ida, nuevo.ida);
  assert.ok(nombres(nuevo.ida, ida).includes(alts[0].cargador.nombre), "el cargador elegido en «Cambiar» está en el recorrido");
  assert.notEqual(urlGoogleMaps(despues[0]), urlGoogleMaps(antes[0]), "la URL cambia con lo elegido");
  // la vuelta: su plan, sin los «Pasando por» de la ida, de fin a ini
  const v = navegacionDelTrayecto(vuelta, estado.vuelta);
  assert.deepEqual(v[0].origen, { lat: fin.lat, lon: fin.lon });
  assert.deepEqual(v.at(-1).destino, { lat: ini.lat, lon: ini.lon });
  assert.ok(!nombres(estado.vuelta, vuelta).includes("Pasando"));
});

// ---- cableado en la página

test("app.js: botones por trayecto bajo las paradas; el enlace se construye al pulsar, nunca antes", () => {
  const app = texto("js/app.js");
  assert.match(app, /import \{ navegacionDelTrayecto, urlGoogleMaps \} from "\.\/navegacion\.js"/);
  assert.match(app, /botonesMapa\(t, estadoPlan\[t\.id\]\)/);
  const f = app.match(/function botonesMapa\([\s\S]*?\n  \}\r?\n/)[0];
  assert.match(f, /onclick: \(\) => \{ window\.open\(urlGoogleMaps\(tramo\), "_blank", "noopener"\)/, "la URL se construye dentro del clic");
  assert.ok(!/href/.test(f), "ningún enlace precargado");
  assert.match(f, /plan\.sinPlan\) return null/, "sin plan no hay botón");
});

test("sin Waze: ni en el código, ni en la página, ni en el pie", () => {
  for (const r of ["js/app.js", "js/navegacion.js", "index.html", "css/app.css"]) assert.ok(!/waze/i.test(texto(r)), `${r} no menciona Waze`);
});

test("el pie de privacidad dice a dónde va el recorrido", () => {
  assert.equal(FRASE_PRIVACIDAD_NAVEGACION, "Si pulsas «Abrir en Google Maps», el recorrido (origen, paradas y destino) se envía a Google.");
  const html = texto("index.html").replace(/\s+/g, " ");
  assert.ok(html.includes(FRASE_PRIVACIDAD_NAVEGACION));
  assert.ok(html.indexOf(FRASE_PRIVACIDAD_NAVEGACION) > html.indexOf('class="pie-privacidad"'));
});
