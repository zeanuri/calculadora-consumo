// Paridad con el prototipo Python: cada caso congelado de tests/casos/ (lo escribe exportar_casos.py) se
// reproduce con tolerancia relativa 1e-9. Sin red. Se ejecutan con  node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { simular, velocidadTramo, parametros } from "../js/motor.js";

const DIR = new URL("./casos/", import.meta.url);
const TOL = 1e-9;
const ficheros = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();

function cerca(a, b, que) {
  const tol = TOL * Math.max(Math.abs(a), Math.abs(b), 1e-12);
  assert.ok(Math.abs(a - b) <= tol, `${que}: JS ${a} frente a Python ${b} (dif. relativa ${Math.abs(a - b) / Math.max(Math.abs(b), 1e-12)})`);
}

// Lo que simular() pide es el km medio de cada tramo: devuelve w[i] del tramo que lo contiene
function meteoDelCaso(c) {
  return {
    fuente: "manual", orientativo: false, avisos: [],
    en(km) {
      let lo = 0, hi = c.tramos.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (c.tramos[mid].km0 <= km) lo = mid; else hi = mid - 1;
      }
      return c.w[lo];
    },
  };
}

test("hay casos congelados (llano, frío, subida, bajada, urbano, ruta real, y cada uno adverso)", () => {
  assert.ok(ficheros.length >= 12, `solo ${ficheros.length} casos`);
  for (const base of ["llano_120_20C", "llano_110_menos10C", "subida_30km_600m", "bajada_30km_600m", "urbano_v_osrm_bajo", "ruta_bilbao_burgos"]) {
    assert.ok(ficheros.includes(`${base}.json`) && ficheros.includes(`${base}_adverso.json`), base);
  }
});

test("datos/vehiculo.json de la app es el P con que se congelaron los casos", () => {
  const P = parametros(JSON.parse(readFileSync(new URL("../datos/vehiculo.json", import.meta.url), "utf8")));
  const c = JSON.parse(readFileSync(new URL(ficheros[0], DIR), "utf8"));
  assert.deepEqual(P, c.P);
});

let peor = 0;
for (const f of ficheros) {
  test(`paridad: ${f}`, () => {
    const c = JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
    const e = c.esperado;
    assert.equal(c.tramos.length, c.w.length);
    // las velocidades congeladas salen del crucero con tope (límites de fábrica): velocidadTramo las reproduce sin `v`
    c.tramos.forEach((tr, i) => {
      const { v, ...sinV } = tr;
      assert.equal(velocidadTramo(sinV, c.crucero), v, `velocidadTramo del tramo ${i}`);
    });
    const r = simular({
      tramos: c.tramos, P: c.P, crucero: c.crucero, meteo: meteoDelCaso(c), salidaMs: Date.parse(c.salida),
      soc0: c.soc0, masaKg: c.masaKg, dT: c.dT, dVientoKmh: c.dVientoKmh,
    });
    const mide = (a, b, que) => { cerca(a, b, que); peor = Math.max(peor, Math.abs(a - b) / Math.max(Math.abs(b), 1e-12)); };
    mide(r.kwh, e.kwh, "kwh");
    mide(r.kwh100, e.kwh_100, "kwh100");
    mide(r.tCondH, e.t_cond_h, "tCondH");
    mide(r.socFin, e.soc_fin, "socFin");
    mide(r.socMin, e.soc_min, "socMin");
    mide(r.kmSocMin, e.km_soc_min, "kmSocMin");
    mide(r.regenKwh, e.regen_kwh, "regenKwh");
    mide(r.traccionKwh, e.traccion_kwh, "traccionKwh");
    mide(r.subidaM, e.subida_m, "subidaM");
    mide(r.bajadaM, e.bajada_m, "bajadaM");
    for (const k of Object.keys(e.desglose)) mide(r.desglose[k], e.desglose[k], `desglose.${k}`);
    assert.equal(r.socNodo.length, e.socNodo.length);
    assert.equal(r.kmNodo.length, e.kmNodo.length);
    e.socNodo.forEach((x, i) => mide(r.socNodo[i], x, `socNodo[${i}]`));
    e.kmNodo.forEach((x, i) => mide(r.kmNodo[i], x, `kmNodo[${i}]`));
    assert.equal(r.filas.length, e.filas.length);
    e.filas.forEach((fp, i) => {
      const fj = r.filas[i];
      for (const [pj, pp] of [["e", "e"], ["T", "T"], ["hw", "hw"], ["v", "v"], ["lluvia", "lluvia"], ["viento", "viento"],
                              ["vientoDesde", "viento_desde"], ["rumbo", "rumbo"], ["alt", "alt"]]) {
        mide(fj[pj], fp[pp], `filas[${i}].${pj}`);
      }
    });
  });
}

test("diferencia relativa máxima frente al Python (informativo)", () => {
  console.log(`# diferencia relativa máxima: ${peor.toExponential(2)}`);
  assert.ok(peor <= TOL);
});
