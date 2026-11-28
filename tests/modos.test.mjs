// Pruebas de los modos de conducción (28-nov-2026) y del reparto de km por tipo de vía. Sin red.
//   node --test tests/modos.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  parametros, masa, simular, meteoFija, tramosSinteticos, velocidadTramo, velocidadModo, MODOS,
} from "../js/motor.js";
import { evaluarTrayecto } from "../js/veredicto.js";
import { calcularViaje, normalizarEntrada, ErrorCalculo } from "../js/calculo.js";
import { guardadoDeFormulario, leerGuardado } from "../js/formulario.js";
import { leerArgumentos, entradaDeArgumentos, modoDeArgumentos } from "../cli/calcular.mjs";
import { repartoVia, textoModo, textosTrayecto, NB } from "../js/vista.js";
import { instanteMadrid } from "../js/meteo.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const P = parametros(JSON.parse(readFileSync(join(aqui, "..", "datos", "vehiculo.json"), "utf8")));
const SAL = Date.UTC(2026, 11, 1, 8, 0);
const sn = (s) => s.replaceAll(NB, " ");

const tr = (clase, vLimite = null, vEstimada = null, extra = {}) => ({ clase, vLimite, vEstimada, ...extra });
const v = (t, modo, crucero) => velocidadModo(t, { modo, crucero });

// ------------------------------------------------------------------------------------------ velocidad de cada modo

test("modos: autopista con límite conocido y sin él (120 de fábrica)", () => {
  const con = tr("autopista", 100);
  assert.deepEqual([v(con, "ahorro"), v(con, "normal"), v(con, "rapido")], [90, 100, 110]);
  const sin = tr("autopista");
  assert.deepEqual([v(sin, "ahorro"), v(sin, "normal"), v(sin, "rapido")], [110, 120, 130]);
});

test("modos: nacional con límite conocido y sin él (90 de fábrica); Rápido también sube en carretera", () => {
  const con = tr("nacional", 70);
  assert.deepEqual([v(con, "ahorro"), v(con, "normal"), v(con, "rapido")], [60, 70, 80]);
  const sin = tr("nacional");
  assert.deepEqual([v(sin, "ahorro"), v(sin, "normal"), v(sin, "rapido")], [80, 90, 100]);
});

test("modos: la ciudad no cambia con Ahorro, Normal ni Rápido (regla urbana de siempre)", () => {
  for (const [t, esperado] of [
    [tr("urbana"), 50],                    // sin límite ni velocidad típica: 50 de fábrica
    [tr("urbana", 50, 40), 40],            // manda la velocidad típica si es menor
    [tr("urbana", 30, 40), 30],            // y el límite si es menor
    [tr("urbana", null, 6), 15],           // suelo de 15
  ]) {
    for (const modo of ["ahorro", "normal", "rapido"]) assert.equal(v(t, modo), esperado, `${modo} ${JSON.stringify(t)}`);
    assert.equal(v(t, "personalizado", 120), velocidadTramo(t, 120));
  }
});

test("Rápido sube 10 en autopista y nacional y no en urbana; Ahorro baja 10 en autopista y nacional y no en urbana", () => {
  const ref = { autopista: tr("autopista", 120), nacional: tr("nacional", 90), urbana: tr("urbana", 50, 50) };
  assert.equal(v(ref.autopista, "rapido") - v(ref.autopista, "normal"), 10);
  assert.equal(v(ref.nacional, "rapido") - v(ref.nacional, "normal"), 10);
  assert.equal(v(ref.urbana, "rapido") - v(ref.urbana, "normal"), 0);
  assert.equal(v(ref.autopista, "ahorro") - v(ref.autopista, "normal"), -10);
  assert.equal(v(ref.nacional, "ahorro") - v(ref.nacional, "normal"), -10);
  assert.equal(v(ref.urbana, "ahorro") - v(ref.urbana, "normal"), 0);
});

test("Personalizado hasta 120 km/h = el crucero con tope de hoy (velocidadTramo)", () => {
  for (const t of [tr("autopista"), tr("autopista", 100), tr("nacional"), tr("nacional", 70), tr("urbana", 50, 40), tr("urbana")]) {
    for (const crucero of [30, 80, 100, 110, 120]) {
      assert.equal(v(t, "personalizado", crucero), velocidadTramo(t, crucero), `${crucero} ${JSON.stringify(t)}`);
    }
  }
});

test("Personalizado por encima de 120: el exceso se suma a cada límite en autopista y nacional; la ciudad no cambia", () => {
  assert.equal(v(tr("autopista"), "personalizado", 130), 130);          // límite 120 + 10
  assert.equal(v(tr("autopista", 100), "personalizado", 130), 110);     // límite 100 + 10
  assert.equal(v(tr("nacional"), "personalizado", 130), 100);           // límite 90 + 10
  assert.equal(v(tr("autopista"), "personalizado", 150), 150);
  assert.equal(v(tr("nacional", 70), "personalizado", 140), 90);
  assert.equal(v(tr("urbana", 50, 40), "personalizado", 140), velocidadTramo(tr("urbana", 50, 40), 140));
  assert.equal(v(tr("urbana", 50, 60), "personalizado", 150), 50);
});

test("tr.v manda en todos los modos; modo desconocido y personalizado sin crucero fallan", () => {
  const fija = tr("autopista", 120, null, { v: 77 });
  for (const modo of ["ahorro", "normal", "rapido"]) assert.equal(v(fija, modo), 77);
  assert.equal(v(fija, "personalizado", 150), 77);
  assert.equal(velocidadModo(fija, { modo: "rapido", menos: 10 }), 77);
  assert.throws(() => v(tr("autopista"), "turbo"), /Modo de conducción desconocido/);
  assert.throws(() => v(tr("autopista"), "personalizado"), /necesita la velocidad de crucero/);
  assert.deepEqual(MODOS, ["ahorro", "normal", "rapido", "personalizado"]);
  assert.equal(velocidadModo(tr("autopista")), 120, "sin opciones, Normal");
});

test("`menos` (palanca «más despacio»): 10 km/h menos en autopista y nacional respecto del modo, no en ciudad, con suelo de 30", () => {
  const m = (t, modo, crucero) => velocidadModo(t, { modo, crucero, menos: 10 });
  assert.equal(m(tr("autopista"), "normal"), 110);
  assert.equal(m(tr("autopista"), "ahorro"), 100);
  assert.equal(m(tr("autopista"), "rapido"), 120);
  assert.equal(m(tr("nacional"), "rapido"), 90);
  assert.equal(m(tr("autopista"), "personalizado", 130), 120);
  assert.equal(m(tr("autopista"), "personalizado", 90), 80);
  assert.equal(m(tr("urbana", 50, 40), "normal"), 40);
  assert.equal(m(tr("nacional", 35), "normal"), 30, "no baja de 30");
  assert.equal(m(tr("nacional", 30), "normal"), 30);
});

// ------------------------------------------------------------------------------------------ simulación

const mixta = () => {
  // 20 km de autopista, 20 de nacional, 5 de ciudad, sin `v` fija
  const trozos = [["autopista", 20, 120], ["nacional", 20, 90], ["urbana", 5, 50]];
  const out = [];
  let km0 = 0;
  for (const [clase, km, lim] of trozos) {
    for (const t of tramosSinteticos(km, { clase })) out.push({ ...t, km0: km0 + t.km0, vLimite: lim, vEstimada: 45 });
    km0 += km;
  }
  return out;
};
const meteo = meteoFija({ T: 8, v: 0, d: 0, p: 0 });
const corre = (velocidad, extra = {}) => simular({ tramos: mixta(), P, velocidad, meteo, salidaMs: SAL, soc0: 100, masaKg: masa(P), ...extra });
const vs = (res) => [...new Set(res.filas.map((f) => f.v))].sort((a, b) => a - b);

test("simular con modo: velocidades por clase y el consumo sube de Ahorro a Rápido", () => {
  assert.deepEqual(vs(corre({ modo: "ahorro" })), [45, 80, 110]);
  assert.deepEqual(vs(corre({ modo: "normal" })), [45, 90, 120]);
  assert.deepEqual(vs(corre({ modo: "rapido" })), [45, 100, 130]);
  const [a, n, r] = ["ahorro", "normal", "rapido"].map((modo) => corre({ modo }).kwh100);
  assert.ok(a < n && n < r, `${a} < ${n} < ${r}`);
  assert.ok(corre({ modo: "ahorro" }).tCondH > corre({ modo: "rapido" }).tCondH);
});

test("simular: `crucero` suelto (como antes) = modo personalizado; personalizado 130 supera el límite", () => {
  const viejo = simular({ tramos: mixta(), P, crucero: 110, meteo, salidaMs: SAL, soc0: 100, masaKg: masa(P) });
  const nuevo = corre({ modo: "personalizado", crucero: 110 });
  assert.deepEqual(viejo.socNodo, nuevo.socNodo);
  assert.deepEqual(vs(corre({ modo: "personalizado", crucero: 130 })), [45, 100, 130]);   // = Rápido
  assert.deepEqual(corre({ modo: "personalizado", crucero: 130 }).socNodo, corre({ modo: "rapido" }).socNodo);
});

// ------------------------------------------------------------------------------------------ palanca «más despacio» con cada modo

const base = (extra = {}) => ({ tramos: tramosSinteticos(150, { dhTotal: 120, rumbo: 90 }), P, meteo: meteoFija({ T: 8, v: 12, d: 70 }), salidaMs: SAL, soc0: 30, masaKg: masa(P), ...extra });

test("palanca «más despacio»: con cada modo equivale a ir 10 km/h por debajo de la velocidad de ese modo", () => {
  // en una autopista de 120 km/h: cada modo con 10 menos = otro ajuste cuyo resultado se conoce por separado
  const casos = [
    [{ modo: "ahorro" }, { modo: "personalizado", crucero: 100 }],          // 110 → 100
    [{ modo: "normal" }, { modo: "personalizado", crucero: 110 }],          // 120 → 110
    [{ modo: "rapido" }, { modo: "normal" }],                               // 130 → 120
    [{ modo: "personalizado", crucero: 130 }, { modo: "normal" }],          // 130 → 120
    [{ modo: "personalizado", crucero: 100 }, { modo: "personalizado", crucero: 90 }],
  ];
  for (const [modo, equivalente] of casos) {
    const r = evaluarTrayecto(base({ velocidad: modo }));
    assert.equal(r.veredicto, "necesaria", JSON.stringify(modo));
    const ref = evaluarTrayecto(base({ velocidad: equivalente }));
    assert.equal(r.palancas.masDespacio.menos, 10);
    assert.ok(Math.abs(r.palancas.masDespacio.socMinCentral - ref.central.socMin) < 1e-9, JSON.stringify(modo));
    assert.ok(Math.abs(r.palancas.masDespacio.socMinAdverso - ref.adverso.socMin) < 1e-9, JSON.stringify(modo));
    assert.ok(r.palancas.masDespacio.socMinCentral > r.central.socMin);
  }
});

test("la palanca se escribe con lo que hace, sea cual sea el modo", () => {
  const r = evaluarTrayecto(base({ velocidad: { modo: "rapido" } }));
  const t = { id: "ida", de: { nombre: "A" }, a: { nombre: "B" }, salidaMs: SAL, km: 150, evaluacion: r, meteoFuente: "prevision", avisos: [] };
  const x = textosTrayecto(t);
  assert.match(sn(x.palancas.at(-1)), /^Yendo 10 km\/h más despacio en autovía y carretera, (llegas con \d+ %|no llegas, te faltaría \d+ %) \(/);
});

// ------------------------------------------------------------------------------------------ entrada de calcularViaje

const A = { lat: 43.2627, lon: -2.9349, nombre: "Bilbao" };
const B = { lat: 42.3407, lon: -3.7048, nombre: "Burgos" };
const SALIDA = instanteMadrid("2026-11-28T08:00");
const AHORA = Date.UTC(2026, 10, 27, 12, 0);
const entrada = (extra = {}) => ({ origen: A, destino: B, idaYVuelta: false, salidaMs: SALIDA, soc0: 95, ocupantes: 0, equipajeKg: 50, minimo: 0, factorConsumo: 1, ...extra });

test("normalizarEntrada: sin nada, Normal; un crucero suelto, Personalizado; el crucero solo se valida si es Personalizado", () => {
  const sin = normalizarEntrada(entrada(), AHORA);
  assert.equal(sin.modo, "normal");
  assert.equal(sin.crucero, null);
  const viejo = normalizarEntrada(entrada({ crucero: 110 }), AHORA);
  assert.equal(viejo.modo, "personalizado");
  assert.equal(viejo.crucero, 110);
  for (const modo of ["ahorro", "normal", "rapido"]) {
    const e = normalizarEntrada(entrada({ modo, crucero: 0 }), AHORA);   // un crucero absurdo no estorba fuera de Personalizado
    assert.equal(e.modo, modo);
    assert.equal(e.crucero, null);
  }
  assert.throws(() => normalizarEntrada(entrada({ modo: "personalizado", crucero: 0 }), AHORA), (e) => e instanceof ErrorCalculo && /crucero/.test(e.mensaje));
  assert.throws(() => normalizarEntrada(entrada({ modo: "personalizado" }), AHORA), (e) => e instanceof ErrorCalculo && /crucero/.test(e.mensaje));
  assert.throws(() => normalizarEntrada(entrada({ modo: "turbo" }), AHORA), (e) => e instanceof ErrorCalculo && /Modo de conducción/.test(e.mensaje));
  assert.equal(normalizarEntrada(entrada({ modo: "personalizado", crucero: 150 }), AHORA).crucero, 150);
  assert.throws(() => normalizarEntrada(entrada({ modo: "personalizado", crucero: 151 }), AHORA), /crucero/);
});

function falsas() {
  const obtenerTrayecto = async () => ({ tramos: mixta(), km: 45, puntos: [[0, 0], [1, 1]], sinLimiteKm: 0, avisos: [] });
  const obtenerMeteo = async () => meteoFija({ T: 8 });
  return { P, obtenerTrayecto, obtenerMeteo, ahoraMs: AHORA, cache: null };
}

test("calcularViaje usa el modo elegido (velocidades por tramo) y el trayecto lleva su reparto por vía", async () => {
  const por = {};
  for (const modo of ["ahorro", "normal", "rapido"]) {
    const viaje = await calcularViaje(entrada({ modo }), falsas());
    por[modo] = viaje.trayectos[0].evaluacion.central;
    assert.equal(viaje.entrada.modo, modo);
  }
  assert.deepEqual(vs(por.ahorro), [45, 80, 110]);
  assert.deepEqual(vs(por.rapido), [45, 100, 130]);
  const viaje = await calcularViaje(entrada({ crucero: 110 }), falsas());
  assert.equal(viaje.entrada.modo, "personalizado");
  assert.deepEqual(vs(viaje.trayectos[0].evaluacion.central), [45, 90, 110]);
  assert.equal(sn(textosTrayecto(viaje.trayectos[0]).reparto), "20 km de autovía · 20 de carretera · 5 de ciudad");
});

// ------------------------------------------------------------------------------------------ guardado del formulario

const CAMPOS = ["bateria", "modo", "crucero"];
const OPC = { campos: CAMPOS, minFecha: "2026-11-27" };

test("formulario: guarda el modo, y el crucero solo si es Personalizado", () => {
  const gp = guardadoDeFormulario({ valores: { bateria: "90", modo: "personalizado", crucero: "110" } });
  assert.deepEqual(gp.valores, { bateria: "90", modo: "personalizado", crucero: "110" });
  const gn = guardadoDeFormulario({ valores: { bateria: "90", modo: "rapido", crucero: "110" } });
  assert.deepEqual(gn.valores, { bateria: "90", modo: "rapido" });
  assert.deepEqual(leerGuardado(JSON.parse(JSON.stringify(gp)), OPC).valores, { bateria: "90", modo: "personalizado", crucero: "110" });
  assert.deepEqual(leerGuardado(JSON.parse(JSON.stringify(gn)), OPC).valores, { bateria: "90", modo: "rapido" });
});

test("formulario antiguo con solo `crucero`: se restaura como Personalizado con ese valor", () => {
  const viejo = { v: 1, valores: { bateria: "80", crucero: "115" } };
  assert.deepEqual(leerGuardado(viejo, OPC).valores, { bateria: "80", modo: "personalizado", crucero: "115" });
  // sin crucero ni modo no se inventa nada (queda el Normal por defecto de la página)
  assert.deepEqual(leerGuardado({ v: 1, valores: { bateria: "80" } }, OPC).valores, { bateria: "80" });
  // un modo desconocido se descarta; si había crucero, es el formulario de antes
  assert.deepEqual(leerGuardado({ v: 1, valores: { modo: "turbo", crucero: "100" } }, OPC).valores, { modo: "personalizado", crucero: "100" });
  assert.deepEqual(leerGuardado({ v: 1, valores: { modo: "turbo" } }, OPC).valores, {});
});

// ------------------------------------------------------------------------------------------ línea de órdenes

test("CLI: --modo y --crucero (que implica Personalizado); sin ninguno, Normal", () => {
  const base = ["--origen", "43.26,-2.93", "--destino", "42.34,-3.70", "--salida", "2026-12-01 08:00"];
  const ent = (...extra) => entradaDeArgumentos(leerArgumentos([...base, ...extra]));
  const sin = ent();
  assert.equal(sin.modo, "normal");
  assert.equal(sin.crucero, null);
  for (const modo of ["ahorro", "normal", "rapido"]) assert.equal(ent("--modo", modo).modo, modo);
  assert.equal(ent("--modo", "RAPIDO").modo, "rapido");
  const c = ent("--crucero", "110");
  assert.equal(c.modo, "personalizado");
  assert.equal(c.crucero, 110);
  assert.equal(ent("--modo", "personalizado", "--crucero", "130").crucero, 130);
  assert.throws(() => ent("--modo", "ahorro", "--crucero", "110"), /no se combina/);
  assert.throws(() => ent("--modo", "personalizado"), /necesita --crucero/);
  assert.throws(() => ent("--modo", "turbo"), /--modo/);
  assert.throws(() => ent("--crucero", "rápido"), /no es un número/);
  assert.deepEqual(modoDeArgumentos({}), { modo: "normal", crucero: null });
  // la entrada que sale vale para calcularViaje
  assert.equal(normalizarEntrada({ ...sin, salidaMs: SALIDA }, AHORA).modo, "normal");
});

// ------------------------------------------------------------------------------------------ reparto por tipo de vía

test("repartoVia: «312 km de autovía · 41 de carretera · 9 de ciudad», sin las clases con 0 km", () => {
  const ruta = (...trozos) => trozos.flatMap(([clase, km]) => tramosSinteticos(km, { clase }));
  assert.equal(sn(repartoVia(ruta(["autopista", 312], ["nacional", 41], ["urbana", 9]))), "312 km de autovía · 41 de carretera · 9 de ciudad");
  assert.equal(sn(repartoVia(ruta(["autopista", 100], ["urbana", 4]))), "100 km de autovía · 4 de ciudad");
  assert.equal(sn(repartoVia(ruta(["nacional", 60]))), "60 km de carretera");
  assert.equal(sn(repartoVia(ruta(["urbana", 3], ["nacional", 12]))), "12 km de carretera · 3 de ciudad", "el orden es siempre autovía, carretera, ciudad");
  assert.equal(repartoVia(ruta(["autopista", 100], ["urbana", 0.3])).includes("ciudad"), false, "menos de medio km no sale como «0»");
  assert.equal(sn(repartoVia(ruta(["urbana", 0.3]))), "menos de 1 km");
  assert.equal(repartoVia([]), "");
  assert.equal(repartoVia(undefined), "");
  assert.ok(repartoVia(ruta(["autopista", 1300])).startsWith("1.300"), "con separador de miles");
});

test("repartoVia: la suma de los km redondeados es el total del trayecto ± el redondeo", () => {
  const tramos = mixta();
  const total = tramos.reduce((s, t) => s + t.L, 0) / 1000;
  const cifras = [...sn(repartoVia(tramos)).matchAll(/(\d[\d.]*)(?: km)? de /g)].map((m) => Number(m[1].replace(".", "")));
  assert.equal(cifras.length, 3);
  assert.ok(Math.abs(cifras.reduce((a, b) => a + b, 0) - total) <= 1.5, `${cifras} vs ${total}`);
  // decimales que no cuadran solos: 10,4 + 10,4 + 10,4 = 31,2 → 10 + 10 + 10 = 30 (dentro del ± del redondeo)
  const raros = [["autopista", 10.4], ["nacional", 10.4], ["urbana", 10.4]].flatMap(([clase, km]) => tramosSinteticos(km, { clase }));
  assert.equal(sn(repartoVia(raros)), "10 km de autovía · 10 de carretera · 10 de ciudad");
});

test("textosTrayecto lleva el reparto; textoModo rotula cada modo con lo que hace", () => {
  const tramos = mixta();
  const r = evaluarTrayecto(base({ tramos, soc0: 95, velocidad: { modo: "normal" } }));
  const t = { id: "ida", de: { nombre: "A" }, a: { nombre: "B" }, salidaMs: SAL, km: 45, tramos, evaluacion: r, meteoFuente: "prevision", avisos: [] };
  assert.equal(sn(textosTrayecto(t).reparto), "20 km de autovía · 20 de carretera · 5 de ciudad");
  assert.equal(sn(textoModo({ modo: "ahorro" })), "Ahorro (10 km/h por debajo del límite en autovía y carretera)");
  assert.equal(sn(textoModo({ modo: "normal" })), "Normal (al límite)");
  assert.match(textoModo({ modo: "rapido" }), /10 km\/h por encima del límite en autovía y carretera/);
  assert.equal(sn(textoModo({ modo: "personalizado", crucero: 110 })), "Personalizado (crucero a 110 km/h, con tope en el límite)");
  assert.match(textoModo({ modo: "personalizado", crucero: 130 }), /superando el límite en todas las vías salvo ciudad/);
});
