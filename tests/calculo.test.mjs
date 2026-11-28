// Pruebas de js/calculo.js con dependencias falsas (sin red): orden de las peticiones, ida y vuelta encadenadas,
// avisos leídos después de simular, errores con su servicio y masa máxima.
//   node --test tests/calculo.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { calcularViaje, normalizarEntrada, ErrorCalculo } from "../js/calculo.js";
import { parametros, tramosSinteticos } from "../js/motor.js";
import { instanteMadrid } from "../js/meteo.js";
import { URL as SERVICIOS } from "../js/contrato.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const P = parametros(JSON.parse(readFileSync(join(aqui, "..", "datos", "vehiculo.json"), "utf8")));

const AHORA = Date.UTC(2026, 10, 27, 12, 0);
const SALIDA = instanteMadrid("2026-11-28T08:00");
const VUELTA = instanteMadrid("2026-11-28T17:00");
const A = { lat: 43.2627, lon: -2.9349, nombre: "Bilbao" };
const B = { lat: 42.3407, lon: -3.7048, nombre: "Burgos" };

const entrada = (extra = {}) => ({
  origen: A, destino: B, idaYVuelta: true, salidaMs: SALIDA, vueltaMs: VUELTA,
  soc0: 95, crucero: 120, ocupantes: 0, equipajeKg: 50, minimo: 0, factorConsumo: 1, ...extra,
});

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

// Dependencias falsas que apuntan todo lo que pasa, con esperas reales para que `Promise.all` se note
function falsas({ km = 100, dhTotal = 0, avisosRuta = [], meteoFuente, fallar = {}, altitud = false } = {}) {
  const eventos = [];
  const llamadasRuta = [];
  const llamadasMeteo = [];
  const obtenerTrayecto = async (origen, destino, opciones) => {
    const n = llamadasRuta.length + 1;
    llamadasRuta.push({ origen, destino });
    const id = n === 1 ? "ida" : "vuelta";
    eventos.push(`ruta:${id}:inicio`);
    if (altitud) await opciones.fetch(`${SERVICIOS.altitud}?latitude=1&longitude=1`, {});
    await dormir(15);
    if (fallar.ruta === n) throw Object.assign(new Error("x"), { mensaje: "Valhalla no responde.", servicio: "valhalla" });
    eventos.push(`ruta:${id}:fin`);
    // la vuelta no es la ida al revés: lleva su propio desnivel (aquí, bajada)
    const tramos = tramosSinteticos(km, { clase: "autopista", dhTotal: id === "ida" ? dhTotal : -dhTotal, v: 100 });
    return { tramos, km, puntos: [[origen.lat, origen.lon], [destino.lat, destino.lon]], sinLimiteKm: 0, avisos: [...avisosRuta] };
  };
  const obtenerMeteo = async (tramos, salidaMs) => {
    const n = llamadasMeteo.length + 1;
    llamadasMeteo.push({ tramos, salidaMs });
    const id = n === 1 ? "ida" : "vuelta";
    eventos.push(`meteo:${id}`);
    if (fallar.meteo === n) throw Object.assign(new Error("x"), { mensaje: "Open-Meteo no responde.", servicio: "meteo" });
    const fuente = meteoFuente?.[n - 1] ?? "prevision";
    const meteo = {
      fuente, orientativo: fuente === "normal", avisos: fuente === "normal" ? ["Más de 15 días: media de los últimos 10 años, orientativa"] : [],
      en() {
        // el aviso aparece al CONSULTAR, es decir, al simular: calcularViaje debe leerlo después
        if (!meteo.avisos.includes(`aviso de ${id}`)) meteo.avisos.push(`aviso de ${id}`);
        return { T: 10, v: 0, d: 0, p: 0 };
      },
    };
    return meteo;
  };
  return { eventos, llamadasRuta, llamadasMeteo, deps: { P, obtenerTrayecto, obtenerMeteo, ahoraMs: AHORA, cache: null } };
}

test("las peticiones van una detrás de otra: ruta ida, meteo ida, ruta vuelta, meteo vuelta", async () => {
  const f = falsas();
  await calcularViaje(entrada(), f.deps);
  // Con Promise.all la vuelta empezaría antes de que acabe la ida: este orden lo impide
  assert.deepEqual(f.eventos, ["ruta:ida:inicio", "ruta:ida:fin", "meteo:ida", "ruta:vuelta:inicio", "ruta:vuelta:fin", "meteo:vuelta"]);
});

test("la vuelta es un trayecto propio: destino → origen, con su ruta y su hora", async () => {
  const f = falsas({ dhTotal: 400 });
  const v = await calcularViaje(entrada(), f.deps);
  assert.equal(f.llamadasRuta.length, 2);
  assert.deepEqual(f.llamadasRuta[0], { origen: { lat: A.lat, lon: A.lon }, destino: { lat: B.lat, lon: B.lon } });
  assert.deepEqual(f.llamadasRuta[1], { origen: { lat: B.lat, lon: B.lon }, destino: { lat: A.lat, lon: A.lon } });
  assert.equal(f.llamadasMeteo[0].salidaMs, SALIDA);
  assert.equal(f.llamadasMeteo[1].salidaMs, VUELTA);
  assert.notEqual(f.llamadasMeteo[0].tramos, f.llamadasMeteo[1].tramos);
  const [ida, vuelta] = v.trayectos;
  assert.equal(ida.id, "ida");
  assert.equal(vuelta.id, "vuelta");
  assert.equal(vuelta.de.nombre, "Burgos");
  assert.equal(vuelta.a.nombre, "Bilbao");
  assert.ok(ida.evaluacion.central.subidaM > 300 && vuelta.evaluacion.central.bajadaM > 300);
});

test("la vuelta sale con la batería con que acaba la ida, escenario con escenario", async () => {
  const f = falsas({ km: 150 });
  const { trayectos: [ida, vuelta] } = await calcularViaje(entrada(), f.deps);
  assert.equal(vuelta.evaluacion.central.socNodo[0], ida.evaluacion.central.socFin);
  assert.equal(vuelta.evaluacion.adverso.socNodo[0], ida.evaluacion.adverso.socFin);
  assert.notEqual(ida.evaluacion.central.socFin, ida.evaluacion.adverso.socFin);
});

test("cada trayecto informa de su propia fuente de meteo", async () => {
  const f = falsas({ meteoFuente: ["prevision", "normal"] });
  const { trayectos: [ida, vuelta] } = await calcularViaje(entrada(), f.deps);
  assert.equal(ida.meteoFuente, "prevision");
  assert.equal(ida.meteoOrientativo, false);
  assert.equal(vuelta.meteoFuente, "normal");
  assert.equal(vuelta.meteoOrientativo, true);
});

test("los avisos de meteo se leen DESPUÉS de simular, junto con los de ruta y sin repetir", async () => {
  const f = falsas({ avisosRuta: ["12 km sin límite de velocidad conocido"] });
  const { trayectos: [ida, vuelta] } = await calcularViaje(entrada(), f.deps);
  assert.deepEqual(ida.avisos, ["12 km sin límite de velocidad conocido", "aviso de ida"]);
  assert.deepEqual(vuelta.avisos, ["12 km sin límite de velocidad conocido", "aviso de vuelta"]);
});

test("solo ida: un único trayecto y una sola ruta", async () => {
  const f = falsas();
  const v = await calcularViaje(entrada({ idaYVuelta: false, vueltaMs: undefined }), f.deps);
  assert.equal(v.trayectos.length, 1);
  assert.equal(f.llamadasRuta.length, 1);
  assert.equal(f.llamadasMeteo.length, 1);
});

test("un error de servicio conserva su mensaje y su servicio, y no se sigue pidiendo", async () => {
  const f = falsas({ fallar: { ruta: 1 } });
  await assert.rejects(calcularViaje(entrada(), f.deps), (e) => {
    assert.ok(e instanceof ErrorCalculo);
    assert.equal(e.servicio, "valhalla");
    assert.equal(e.mensaje, "Valhalla no responde.");
    return true;
  });
  assert.equal(f.llamadasRuta.length, 1);

  const g = falsas({ fallar: { meteo: 1 } });
  await assert.rejects(calcularViaje(entrada(), g.deps), (e) => e.servicio === "meteo" && /Open-Meteo/.test(e.mensaje));
  assert.equal(g.llamadasRuta.length, 1, "no se pide la vuelta si falla la meteo de la ida");

  const h = falsas();
  h.deps.obtenerMeteo = async () => { throw new TypeError("boom"); };
  await assert.rejects(calcularViaje(entrada(), h.deps), (e) => e instanceof ErrorCalculo && e.servicio === "meteo" && /Algo ha fallado/.test(e.mensaje));
});

test("con el tiempo manual no se pide meteo y se rotula como valor fijo", async () => {
  const f = falsas();
  const v = await calcularViaje(entrada({ meteoManual: { T: 10, v: 0, d: 0, p: 0 } }), f.deps);
  assert.equal(f.llamadasMeteo.length, 0);
  assert.equal(v.trayectos[0].meteoFuente, "manual");
  assert.deepEqual(v.trayectos[1].meteoManual, { T: 10, v: 0, d: 0, p: 0 });
});

test("masa máxima: 4 ocupantes y 255 kg pasan; con 256 kg es un error de entrada", async () => {
  const f = falsas();
  const ok = await calcularViaje(entrada({ ocupantes: 4, equipajeKg: 255 }), f.deps);
  assert.equal(ok.masaKg, 2520);
  const g = falsas();
  await assert.rejects(calcularViaje(entrada({ ocupantes: 4, equipajeKg: 256 }), g.deps), (e) => {
    assert.ok(e instanceof ErrorCalculo);
    assert.equal(e.servicio, "entrada");
    assert.match(e.mensaje, /2\.521 kg/);
    assert.match(e.mensaje, /2\.520 kg/);
    return true;
  });
  assert.equal(g.llamadasRuta.length, 0, "ni se toca la red");
});

test("la entrada se valida antes de tocar la red", async () => {
  const casos = [
    [{ salidaMs: AHORA - 3 * 3_600_000, vueltaMs: AHORA }, /ya ha pasado/],
    [{ vueltaMs: SALIDA }, /después de la salida/],
    [{ vueltaMs: SALIDA - 1 }, /después de la salida/],
    [{ origen: { lat: NaN, lon: 0, nombre: "x" } }, /origen/],
    [{ destino: null }, /destino/],
    [{ soc0: 101 }, /Batería al salir/],
    [{ soc0: -1 }, /Batería al salir/],
    [{ crucero: 0 }, /crucero/],
    [{ ocupantes: 1.5 }, /entero/],
    [{ minimo: 120 }, /Llegar con al menos/],
    [{ factorConsumo: 5 }, /Factor de consumo/],
    [{ salidaMs: undefined }, /fecha y la hora de salida/],
  ];
  for (const [extra, patron] of casos) {
    const f = falsas();
    await assert.rejects(calcularViaje(entrada(extra), f.deps), (e) => {
      assert.ok(e instanceof ErrorCalculo, JSON.stringify(extra));
      assert.equal(e.servicio, "entrada", JSON.stringify(extra));
      assert.match(e.mensaje, patron, JSON.stringify(extra));
      return true;
    });
    assert.equal(f.llamadasRuta.length, 0);
  }
});

test("hora pasada: error de entrada (no «servicio meteo»), salvo con tiempo manual", () => {
  const pasada = { salidaMs: AHORA - 5 * 3_600_000, vueltaMs: AHORA - 4 * 3_600_000 };
  assert.throws(() => normalizarEntrada(entrada(pasada), AHORA), (e) => e.servicio === "entrada");
  assert.doesNotThrow(() => normalizarEntrada(entrada({ ...pasada, meteoManual: { T: 10, v: 0, d: 0, p: 0 } }), AHORA));
  // la hora en curso todavía vale (meteo.js redondea a la hora entera)
  assert.doesNotThrow(() => normalizarEntrada(entrada({ salidaMs: AHORA + 5 * 60_000, vueltaMs: VUELTA }), AHORA + 30 * 60_000));
});

test("minimo vacío cuenta como 0 y factorConsumo por defecto es 1", () => {
  const e = normalizarEntrada(entrada({ minimo: undefined, factorConsumo: undefined }), AHORA);
  assert.equal(e.minimo, 0);
  assert.equal(e.factorConsumo, 1);
});

test("el factor de consumo y el mínimo llegan al veredicto", async () => {
  const base = await calcularViaje(entrada({ idaYVuelta: false }), falsas({ km: 150 }).deps);
  const gasta = await calcularViaje(entrada({ idaYVuelta: false, factorConsumo: 1.2 }), falsas({ km: 150 }).deps);
  assert.ok(gasta.trayectos[0].evaluacion.central.kwh > base.trayectos[0].evaluacion.central.kwh * 1.15);
  const exigente = await calcularViaje(entrada({ idaYVuelta: false, minimo: 60 }), falsas({ km: 150 }).deps);
  assert.equal(base.trayectos[0].evaluacion.veredicto, "sin_carga");
  assert.notEqual(exigente.trayectos[0].evaluacion.veredicto, "sin_carga");
});

test("progreso: ruta, altitud, tiempo, ruta de vuelta, tiempo y cálculo, en ese orden", async () => {
  const f = falsas({ altitud: true });
  const pasos = [];
  await calcularViaje(entrada(), { ...f.deps, fetch: async () => ({}), alProgreso: (p) => pasos.push(`${p.id}:${p.trayecto}:${p.texto}`) });
  assert.deepEqual(pasos, [
    "ruta:ida:Buscando la ruta de ida…",
    "altitud:ida:Altitud de la ruta de ida…",
    "meteo:ida:Tiempo previsto para la ida…",
    "ruta:vuelta:Buscando la ruta de vuelta…",
    "altitud:vuelta:Altitud de la ruta de vuelta…",
    "meteo:vuelta:Tiempo previsto para la vuelta…",
    "calculo:ida:Calculando el consumo…",
  ]);
});

test("si la vuelta sale antes de que acabe la ida, avisa", async () => {
  const f = falsas({ km: 250 });
  const v = await calcularViaje(entrada({ vueltaMs: SALIDA + 30 * 60_000 }), f.deps);
  assert.equal(v.avisos.length, 1);
  assert.match(v.avisos[0], /antes de que termine la ida/);
  const g = await calcularViaje(entrada(), falsas().deps);
  assert.deepEqual(g.avisos, []);
});
