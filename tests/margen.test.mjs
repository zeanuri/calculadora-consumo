// Pruebas de la regla «llegar»: al llegar socFin ≥ minimo del usuario y, en ningún punto (llegada incluida), socMin ≥ MARGEN_RUTA.
// Casos sintéticos, sin red. Se ejecutan con  node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parametros, masa, simular, tramosSinteticos, meteoFija } from "../js/motor.js";
import { evaluarTrayecto } from "../js/veredicto.js";
import { ADVERSO, MARGEN_RUTA } from "../js/contrato.js";
import { textosTrayecto, definicionVeredicto, descripcionGrafico, NB } from "../js/vista.js";
import { graficoSvg } from "../js/grafico.js";

const P = parametros(JSON.parse(readFileSync(new URL("../datos/vehiculo.json", import.meta.url), "utf8")));
const SAL = Date.UTC(2026, 11, 1, 8, 0);
const sn = (s) => s.replaceAll(NB, " ");
const meteo = meteoFija({ T: 8, v: 12, d: 70, p: 0 });
const LLANO = tramosSinteticos(150, { rumbo: 90, clase: "autopista" });
// llano y después una bajada larga: el punto más bajo está a mitad de camino y la batería sube al final
const CON_BAJADA = [...tramosSinteticos(60, { v: 120 }),
  ...tramosSinteticos(20, { dhTotal: -900, v: 90 }).map((x) => ({ ...x, km0: x.km0 + 60, alt: x.alt + 900 }))];

const base = (extra = {}) => ({ tramos: LLANO, P, crucero: 120, meteo, salidaMs: SAL, soc0: 100, masaKg: masa(P), ...extra });
const sim = (a, soc0, esc = {}) =>
  simular({ tramos: a.tramos, P: a.P, crucero: a.crucero, meteo: a.meteo, salidaMs: a.salidaMs, soc0, masaKg: a.masaKg, ...esc });
const ADV = { dT: ADVERSO.dT, dVientoKmh: ADVERSO.dVientoKmh };
const trayecto = (a, ev, km = 150) => ({ id: "ida", de: { nombre: "Bilbao" }, a: { nombre: "Burgos" }, salidaMs: SAL, km, evaluacion: ev, meteoFuente: "prevision", avisos: [], tramos: a.tramos });

// soc0 con el que el escenario central llega con `socFin` (el llano sin regeneración: socFin = socMin al llegar)
const salirParaLlegarCon = (a, socFin) => a.soc0 + (socFin - sim(a, a.soc0).socFin);

test("la constante del margen es el 10 %", () => assert.equal(MARGEN_RUTA, 10));

test("baja del 10 % a mitad de camino y llega con más del mínimo: no llega, y la explicación habla del margen", () => {
  const r0 = evaluarTrayecto(base({ tramos: CON_BAJADA, soc0: 30 }));
  const a = base({ tramos: CON_BAJADA, soc0: 30 + (8 - r0.central.socMin), minimo: 5 });   // el punto más bajo queda en 8 %
  const ev = evaluarTrayecto(a);
  assert.ok(Math.abs(ev.central.socMin - 8) < 1e-8);
  assert.ok(ev.central.socFin > 5 + 1, "llega con más del mínimo del usuario (5 %)");
  assert.equal(ev.veredicto, "necesaria");
  assert.ok(Math.abs(ev.hueco - (MARGEN_RUTA - 8)) < 1e-8);
  const x = textosTrayecto(trayecto(a, ev, 80), { minimo: 5 });
  assert.match(sn(x.explicacion), /^Con el \d+ % con el que sales bajas del 10 % en el km \d+ de 80\.$/);
  assert.equal(sn(x.hueco), "Te falta 2 %.");
});

test("nunca baja del 10 % pero llega con menos del mínimo: no llega, y la explicación habla del mínimo al llegar", () => {
  const a0 = base({ minimo: 40 });
  const a = { ...a0, soc0: salirParaLlegarCon(a0, 30) };    // llega con 30 %: por encima del margen, por debajo del mínimo (40 %)
  const ev = evaluarTrayecto(a);
  assert.ok(ev.central.socMin > MARGEN_RUTA);
  assert.ok(ev.central.socFin < 40);
  assert.equal(ev.veredicto, "necesaria");
  assert.ok(Math.abs(ev.hueco - (40 - ev.central.socFin)) < 1e-9);
  const x = textosTrayecto(trayecto(a, ev), { minimo: 40 });
  assert.equal(sn(x.explicacion), "Llegas con 30 %, por debajo de tu mínimo (40 %).");
  assert.match(sn(x.hueco), /^Te falta 1\d %\.$/);
  assert.ok(!/10 %/.test(sn(x.explicacion)));
  assert.match(sn(descripcionGrafico([trayecto(a, ev)], { minimo: 40 })), /llega a Burgos con 30 % y no llega: queda por debajo de tu mínimo \(40 %\)/);
});

test("mínimo vacío: llegar al 12 % llega; al 8 % no llega", () => {
  const a0 = base();
  const bien = evaluarTrayecto({ ...a0, soc0: salirParaLlegarCon(a0, 12) });
  assert.ok(Math.abs(bien.central.socFin - 12) < 1e-8);
  assert.ok(bien.central.socMin >= MARGEN_RUTA);
  assert.notEqual(bien.veredicto, "necesaria");
  assert.equal(bien.hueco, 0);
  const mal = evaluarTrayecto({ ...a0, soc0: salirParaLlegarCon(a0, 8) });
  assert.equal(mal.veredicto, "necesaria");
  assert.ok(Math.abs(mal.hueco - 2) < 1e-8);
  const x = textosTrayecto(trayecto(a0, mal));
  assert.equal(sn(x.hueco), "Te falta 2 %.");
  assert.match(sn(x.principal), /^Sal de Bilbao con al menos \d+ %$/);
});

test("llegar justo al 10 % llega (el punto de llegada también cuenta, con tolerancia)", () => {
  const a0 = base();
  const ev = evaluarTrayecto({ ...a0, soc0: salirParaLlegarCon(a0, MARGEN_RUTA) });
  assert.equal(ev.hueco, 0);
  assert.notEqual(ev.veredicto, "necesaria");
});

test("salirCon se cumple de nuevo simulando: socFin ≥ minimo y socMin ≥ 10 en cada escenario", () => {
  for (const tramos of [LLANO, CON_BAJADA]) {
    for (const minimo of [0, 5, 20, 35]) {
      const a = base({ tramos, soc0: 40, minimo });
      const ev = evaluarTrayecto(a);
      for (const [clave, esc] of [["central", {}], ["adverso", ADV]]) {
        const s = ev.salirCon[clave];
        if (s > 100) continue;
        const x = sim(a, s, esc);
        assert.ok(x.socFin >= minimo - 1e-8, `${clave} socFin ${x.socFin} < ${minimo}`);
        assert.ok(x.socMin >= MARGEN_RUTA - 1e-8, `${clave} socMin ${x.socMin}`);
        assert.ok(Math.abs(x.socFin - minimo) < 1e-8 || Math.abs(x.socMin - MARGEN_RUTA) < 1e-8, "una de las dos condiciones toca justo");
      }
    }
  }
});

test("las palancas dicen «llegas con X» con la batería al llegar y «no llegas, te faltaría Y» con la misma regla", () => {
  const a0 = base();
  const a = { ...a0, soc0: salirParaLlegarCon(a0, -20) };          // necesaria
  const ev = evaluarTrayecto(a);
  assert.equal(ev.veredicto, "necesaria");
  const x = textosTrayecto(trayecto(a, ev));
  const al100 = ev.palancas.salirCon100;
  const quedaC = Math.floor(al100.socFinCentral + 1e-9);
  assert.ok(al100.socMinCentral >= MARGEN_RUTA, "la prueba necesita que salir al 100 % llegue");
  assert.ok(sn(x.palancas[0]).startsWith(`Saliendo con el 100 % llegas con ${quedaC} %`));
  // con un mínimo imposible de cumplir al llegar, la palanca dice cuánto falta (por el mínimo, no por el margen)
  const b = { ...a, minimo: 99 };
  const evb = evaluarTrayecto(b);
  const xb = textosTrayecto(trayecto(b, evb), { minimo: 99 });
  const falta = Math.ceil(99 - evb.palancas.salirCon100.socFinCentral - 1e-9);
  assert.ok(sn(xb.palancas[0]).startsWith(`Saliendo con el 100 % no llegas, te faltaría ${falta} %`), xb.palancas[0]);
  assert.match(sn(xb.palancas[0]), /\(no llegas con más frío y viento\)\.$/);
});

test("gráfico: línea «margen 10 %» a todo lo ancho; el mínimo, un segmento corto al final y sin la línea ancha", () => {
  const a = base({ soc0: 90, minimo: 20 });
  const ev = evaluarTrayecto(a);
  const t = trayecto(a, ev);
  const svg = graficoSvg([t], { ancho: 720, minimo: 20 });
  const linea = (nombre) => {
    const m = new RegExp(`<line data-linea="${nombre}" x1="([\\d.]+)" y1="([\\d.]+)" x2="([\\d.]+)" y2="([\\d.]+)"`).exec(svg);
    assert.ok(m, `falta la línea ${nombre}`);
    return { x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4] };
  };
  const ml = 46, pw = 720 - 46 - 12;
  const margen = linea("margen");
  assert.ok(Math.abs(margen.x1 - ml) < 0.1 && Math.abs(margen.x2 - (ml + pw)) < 0.1, "el margen va de lado a lado");
  assert.ok(sn(svg).includes("margen 10 %"));
  const minimo = linea("minimo");
  assert.ok(minimo.x2 - minimo.x1 > 0.05 * pw && minimo.x2 - minimo.x1 < 0.12 * pw, `segmento de ${minimo.x2 - minimo.x1} px`);
  assert.ok(Math.abs(minimo.x2 - (ml + pw)) < 0.1, "acaba en el borde derecho");
  assert.ok(minimo.y1 < margen.y1, "el 20 % queda por encima del 10 %");
  assert.ok(sn(svg).includes("mínimo al llegar 20 %"));
  assert.ok(!sn(svg).includes("mínimo 20 %"), "ya no hay etiqueta del mínimo a lo ancho");
  assert.equal((svg.match(/data-linea="minimo"/g) ?? []).length, 1);
  // sin mínimo, solo el margen; la zona «sin batería» y la línea del 0 siguen ahí
  const sin = graficoSvg([t], { ancho: 720, minimo: 0 });
  assert.ok(sin.includes('data-linea="margen"') && !sin.includes('data-linea="minimo"'));
  assert.ok(sin.includes('data-linea="cero"'));
  assert.ok(!/NaN|undefined|Infinity/.test(svg + sin));
});

test("gráfico con zona «sin batería»: sigue sombreada y el margen no la rompe", () => {
  const a = base({ soc0: 5 });
  const ev = evaluarTrayecto(a);
  assert.ok(ev.central.socMin < 0);
  const svg = graficoSvg([trayecto(a, ev)], { ancho: 390, minimo: 20 });
  assert.ok(svg.includes("sin batería"));
  assert.ok(svg.includes('data-linea="cero"') && svg.includes('data-linea="margen"') && svg.includes('data-linea="minimo"'));
  assert.ok(!/NaN|undefined|Infinity/.test(svg));
});

test("la definición del veredicto son exactamente dos líneas", () => {
  const d = definicionVeredicto();
  assert.equal(d.length, 2);
  assert.deepEqual(d.map(sn), [
    "Más frío y viento: 5 °C menos y 10 km/h más de viento de cara.",
    "Sin carga: llegas incluso así · Recomendada: solo con el tiempo previsto · Necesaria: no llegas.",
  ]);
  assert.ok(d[0].includes(`5${NB}°C`) && d[0].includes(`10${NB}km/h`));
});
