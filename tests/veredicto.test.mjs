// Pruebas del veredicto (llegar = socFin ≥ minimo y socMin ≥ MARGEN_RUTA): tres veredictos, minimo, hueco, salirCon, palancas, vuelta encadenada, factorConsumo.
// Rutas sintéticas, sin red. Se ejecutan con  node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parametros, masa, simular, tramosSinteticos, meteoFija } from "../js/motor.js";
import { evaluarTrayecto, evaluarViaje } from "../js/veredicto.js";
import { ADVERSO, MARGEN_RUTA } from "../js/contrato.js";

const P = parametros(JSON.parse(readFileSync(new URL("../datos/vehiculo.json", import.meta.url), "utf8")));
const SAL = Date.UTC(2026, 11, 1, 8, 0);
const T0 = tramosSinteticos(150, { dhTotal: 120, rumbo: 90, clase: "autopista" });     // 150 km, +120 m
const meteo = meteoFija({ T: 8, v: 12, d: 70, p: 0 });

const base = (extra = {}) => ({ tramos: T0, P, crucero: 120, meteo, salidaMs: SAL, soc0: 100, masaKg: masa(P), ...extra });
const sim = (a, soc0, esc = {}, crucero = a.crucero) =>
  simular({ tramos: a.tramos, P: a.P, crucero, meteo: a.meteo, salidaMs: a.salidaMs, soc0, masaKg: a.masaKg, factorConsumo: a.factorConsumo ?? 1, ...esc });
const ADV = { dT: ADVERSO.dT, dVientoKmh: ADVERSO.dVientoKmh };

// % de batería que gasta cada escenario saliendo con 100 (sin tope de regeneración al principio en estas rutas)
const gasto = (a) => ({ c: 100 - sim(a, 100).socMin, a: 100 - sim(a, 100, ADV).socMin });

test("el escenario adverso gasta más que el central", () => {
  const g = gasto(base());
  assert.ok(g.a > g.c && g.c > 0, JSON.stringify(g));
});

test("los tres veredictos según dónde cae la batería de salida", () => {
  const g = gasto(base());
  const sin = evaluarTrayecto(base({ soc0: g.a + MARGEN_RUTA + 5 }));
  assert.equal(sin.veredicto, "sin_carga");
  assert.equal(sin.hueco, 0);
  assert.equal(sin.palancas, undefined);
  const rec = evaluarTrayecto(base({ soc0: MARGEN_RUTA + (g.a + g.c) / 2 }));
  assert.equal(rec.veredicto, "recomendada");
  assert.equal(rec.hueco, 0);
  assert.ok(rec.palancas);
  const nec = evaluarTrayecto(base({ soc0: MARGEN_RUTA + g.c - 8 }));
  assert.equal(nec.veredicto, "necesaria");
  assert.ok(Math.abs(nec.hueco - 8) < 1e-9, `${nec.hueco}`);
});

test("central y adverso del veredicto son los simular() con y sin ADVERSO", () => {
  const a = base({ soc0: 70 });
  const r = evaluarTrayecto(a);
  assert.deepEqual(r.central.socNodo, sim(a, 70).socNodo);
  assert.deepEqual(r.adverso.socNodo, sim(a, 70, ADV).socNodo);
});

test("minimo desplaza la frontera: se exige solo al llegar; en ruta vale el margen", () => {
  const g = gasto(base());
  const soc0 = MARGEN_RUTA + g.a + 5;                   // sin minimo sobra batería en los dos escenarios (llegan con 15 y más)...
  assert.equal(evaluarTrayecto(base({ soc0 })).veredicto, "sin_carga");
  const medio = 5 + MARGEN_RUTA + (g.a - g.c) / 2;      // entre la llegada del adverso (15) y la del central
  assert.equal(evaluarTrayecto(base({ soc0, minimo: medio })).veredicto, "recomendada");   // ...pero no con esa reserva al llegar
  assert.equal(evaluarTrayecto(base({ soc0, minimo: 99 })).veredicto, "necesaria");
  const r = evaluarTrayecto(base({ soc0, minimo: 99 }));
  assert.ok(Math.abs(r.hueco - (99 - r.central.socFin)) < 1e-12);
});

test("se decide también por socMin: bajar del margen a mitad de camino no llega aunque se llegue con más", () => {
  // llano y después una bajada larga: la batería sube al final, pero el punto más bajo es antes
  const t = [...tramosSinteticos(60, { v: 120 }),
    ...tramosSinteticos(20, { dhTotal: -900, v: 90 }).map((x) => ({ ...x, km0: x.km0 + 60, alt: x.alt + 900 }))];
  const r0 = evaluarTrayecto(base({ tramos: t, soc0: 30 }));
  const a = base({ tramos: t, soc0: 30 + (9 - r0.central.socMin) });   // el punto más bajo queda en 9 %, bajo el margen
  const r = evaluarTrayecto(a);
  assert.ok(Math.abs(r.central.socMin - 9) < 1e-8);
  assert.ok(r.central.socFin > MARGEN_RUTA + 0.5, "socFin debe quedar por encima del margen para que la prueba valga");
  assert.equal(r.veredicto, "necesaria");
  assert.ok(Math.abs(r.hueco - (MARGEN_RUTA - 9)) < 1e-8);
});

test("salirCon: saliendo con ese % se cumplen las dos condiciones y una toca justo, en cada escenario", () => {
  for (const minimo of [0, 15, 40]) {
    const a = base({ soc0: 55, minimo });
    const r = evaluarTrayecto(a);
    for (const [clave, esc] of [["central", {}], ["adverso", ADV]]) {
      const x = sim(a, r.salirCon[clave], esc);
      assert.ok(x.socFin >= minimo - 1e-8 && x.socMin >= MARGEN_RUTA - 1e-8, `${clave} ${minimo}`);
      assert.ok(Math.abs(x.socFin - minimo) < 1e-8 || Math.abs(x.socMin - MARGEN_RUTA) < 1e-8, `${clave} ${minimo}`);
      // la fórmula directa soc0 + max(minimo − socFin, margen − socMin) coincide mientras el tope de bateria_util no actúa
      const e = r[clave];
      assert.ok(Math.abs(r.salirCon[clave] - (55 + Math.max(minimo - e.socFin, MARGEN_RUTA - e.socMin))) < 1e-8);
    }
    assert.ok(r.salirCon.adverso > r.salirCon.central);
  }
});

test("salirCon puede pasar de 100 y entonces el veredicto es necesaria", () => {
  const a = base({ tramos: tramosSinteticos(400, { v: 120 }), soc0: 100 });
  const r = evaluarTrayecto(a);
  assert.ok(r.salirCon.central > 100 && r.salirCon.adverso > r.salirCon.central);
  assert.equal(r.veredicto, "necesaria");
  // por encima de 100 % vale la fórmula directa, sin que la resimulación recortada la infle
  assert.ok(Math.abs(r.salirCon.central - (100 + (MARGEN_RUTA - r.central.socMin))) < 1e-8);
  assert.ok(Math.abs(r.salirCon.adverso - (100 + (MARGEN_RUTA - r.adverso.socMin))) < 1e-8);
  const v = evaluarViaje({ ida: a, vuelta: base({ tramos: tramosSinteticos(400, { v: 120 }) }) });
  assert.ok(Math.abs(v.vuelta.salirCon.central - (v.ida.central.socFin + (MARGEN_RUTA - v.vuelta.central.socMin))) < 1e-8);
});

test("salirCon con tope: una bajada que regenera hasta el 100 % se corrige simulando", () => {
  // llano + bajada larga: saliendo con más batería, parte de la regeneración se pierde contra el tope
  const t = [...tramosSinteticos(20, { v: 120 }), ...tramosSinteticos(30, { dhTotal: -1500, v: 90, alt0: 1500 })
    .map((x) => ({ ...x, km0: x.km0 + 20 })), ...tramosSinteticos(150, { v: 120 }).map((x) => ({ ...x, km0: x.km0 + 50, alt: 0 }))];
  const a = base({ tramos: t, soc0: 60, minimo: 10 });
  const r = evaluarTrayecto(a);
  assert.ok(r.salirCon.central <= 100);
  const x = sim(a, r.salirCon.central);
  assert.ok(Math.abs(x.socMin - MARGEN_RUTA) < 1e-8 && x.socFin >= 10 - 1e-8);
});

test("palancas: salirCon100 y masDespacio", () => {
  const g = gasto(base());
  const a = base({ soc0: g.c - 8 });
  const r = evaluarTrayecto(a);
  assert.ok(Math.abs(r.palancas.salirCon100.socMinCentral - sim(a, 100).socMin) < 1e-9);
  assert.ok(Math.abs(r.palancas.salirCon100.socMinAdverso - sim(a, 100, ADV).socMin) < 1e-9);
  assert.ok(Math.abs(r.palancas.salirCon100.socFinCentral - sim(a, 100).socFin) < 1e-9);
  assert.ok(Math.abs(r.palancas.salirCon100.socFinAdverso - sim(a, 100, ADV).socFin) < 1e-9);
  assert.equal(r.palancas.masDespacio.menos, 10);     // 10 km/h menos en cada tramo de autovía y carretera (aquí, de 120 a 110)
  assert.ok(Math.abs(r.palancas.masDespacio.socMinCentral - sim(a, a.soc0, {}, 110).socMin) < 1e-9);
  assert.ok(Math.abs(r.palancas.masDespacio.socMinAdverso - sim(a, a.soc0, ADV, 110).socMin) < 1e-9);
  assert.ok(Math.abs(r.palancas.masDespacio.socFinCentral - sim(a, a.soc0, {}, 110).socFin) < 1e-9);
  assert.ok(Math.abs(r.palancas.masDespacio.socFinAdverso - sim(a, a.soc0, ADV, 110).socFin) < 1e-9);
  assert.ok(r.palancas.masDespacio.socMinCentral > r.central.socMin);          // ir más despacio ayuda
  assert.ok(r.palancas.salirCon100.socMinCentral > r.central.socMin);
  // con crucero 90 también hay palanca (80 km/h), porque se mide contra el modo elegido
  const lento = evaluarTrayecto(base({ crucero: 90, soc0: 5 }));
  assert.equal(lento.veredicto, "necesaria");
  assert.ok(Math.abs(lento.palancas.masDespacio.socMinCentral - sim(base({ crucero: 90, soc0: 5 }), 5, {}, 80).socMin) < 1e-9);
  assert.ok(lento.palancas.salirCon100);
  // sin tramos de autovía ni carretera que cambien (solo ciudad, o velocidad `v` fija) no hay palanca
  const ciudad = evaluarTrayecto(base({ tramos: tramosSinteticos(150, { clase: "urbana", vEstimada: 40 }), soc0: 5 }));
  assert.equal(ciudad.palancas.masDespacio, null);
  const fija = evaluarTrayecto(base({ tramos: tramosSinteticos(150, { v: 100 }), soc0: 5 }));
  assert.equal(fija.palancas.masDespacio, null);
});

test("viaje de ida y vuelta: la vuelta sale con el socFin de la ida, escenario con escenario", () => {
  const ida = base({ soc0: 90 });
  const tv = [...T0].reverse().map((x, i) => ({ ...x, km0: i * 0.25, dh: -x.dh, rumbo: 270 }));
  const vuelta = { tramos: tv, P, crucero: 120, meteo, salidaMs: SAL + 6 * 3600e3, masaKg: masa(P) };
  const v = evaluarViaje({ ida, vuelta });
  assert.equal(v.vuelta.central.socNodo[0], v.ida.central.socFin);
  assert.equal(v.vuelta.adverso.socNodo[0], v.ida.adverso.socFin);
  assert.notEqual(v.vuelta.central.socNodo[0], v.vuelta.adverso.socNodo[0]);
  assert.deepEqual(v.ida.central.socNodo, evaluarTrayecto(ida).central.socNodo);
  assert.ok(["sin_carga", "recomendada", "necesaria"].includes(v.vuelta.veredicto));
  assert.equal(evaluarViaje({ ida }).vuelta, null);
});

test("vuelta: el soc0 que traiga se ignora y la vuelta empieza más baja que la ida", () => {
  const ida = base({ soc0: 100 });
  const v = evaluarViaje({ ida, vuelta: base({ soc0: 100 }) });
  assert.ok(v.vuelta.central.socNodo[0] < 100);
  assert.ok(v.vuelta.central.socMin < v.ida.central.socMin);
});

test("factorConsumo 1,2: un 20 % más de energía en un trayecto llano y menos batería al final", () => {
  const llano = (extra = {}) => base({ tramos: tramosSinteticos(100, { v: 110 }), crucero: 110, ...extra });
  const r1 = evaluarTrayecto(llano({ soc0: 80 }));
  const r2 = evaluarTrayecto(llano({ soc0: 80, factorConsumo: 1.2 }));
  assert.ok(Math.abs(r2.central.kwh / r1.central.kwh - 1.2) < 1e-12);
  assert.ok(Math.abs(r2.adverso.kwh / r1.adverso.kwh - 1.2) < 1e-12);
  assert.ok(r2.central.socMin < r1.central.socMin);
});

test("masa por encima de 2.520 kg lanza error", () => {
  assert.throws(() => masa(P, 8), /máxima/);
});
