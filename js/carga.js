// Planificación de la carga (parte 2): qué cargadores usar en un trayecto, cuánto cargar en cada uno y qué cuesta.
// Puro: sin DOM, sin red y sin fs. Contrato y decisiones del usuario en docs/CONTRATO.md § Carga (parte 2).
//
// Idea: la energía neta de cada tramo (`filas[i].e` del escenario adverso) no depende de la batería (solo el recorte a
// 100 % de `simular`), así que el trayecto se simula UNA vez y el % de batería con paradas se reconstruye sumando esas
// `e` (`socNodos` da lo mismo que `simular` sin paradas). En cada parada se carga «lo justo»: lo mínimo para llegar a la
// siguiente parada (o al destino) cumpliendo las reglas, sin pasar del tope (80 %; solo si nada cabe, 100 %).
import {
  MARGEN_RUTA, RADIO_CARGADOR_KM, RADIO_CARGA_DESTINO_KM, FACTOR_DESVIO, V_DESVIO_KMH, MIN_POR_PARADA, TOPE_CARGA, EFICIENCIA_CARGA, MAX_PARADAS, POTENCIA_MIN_KW,
} from "./contrato.js";

/** Cargador utilizable: potencia conocida de al menos POTENCIA_MIN_KW (50 kW). */
export const potenciaValida = (c) => typeof c?.potenciaKw === "number" && c.potenciaKw >= POTENCIA_MIN_KW;

const EPS = 1e-9;
const PASO_CARGA = 0.25; // % de batería por paso al integrar el tiempo de carga

// ------------------------------------------------------------------------------------------------ geometría y candidatos

/** Distancia en línea recta (haversine), en km. */
export function distanciaKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2
    + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Cargadores a ≤ RADIO_CARGADOR_KM en línea recta del centro de algún tramo, sin mirar la forma de pago.
 * → [{ cargador, id, idx, km, distanciaKm, desvioKm }] ordenados por posición. `idx` = índice del tramo más cercano (la
 * batería en ese punto es el nodo `idx`), `km` = su `km0`, `desvioKm` = 2 × FACTOR_DESVIO × distancia en línea recta.
 */
export function cercanos(tramos, cargadores) {
  const out = [];
  for (const c of (cargadores ?? []).filter(potenciaValida)) {
    let idx = -1;
    let mejor = Infinity;
    for (let i = 0; i < tramos.length; i++) {
      const d = distanciaKm(c.lat, c.lon, tramos[i].lat, tramos[i].lon);
      if (d < mejor) { mejor = d; idx = i; }
    }
    if (idx >= 0 && mejor <= RADIO_CARGADOR_KM) {
      out.push({ cargador: c, id: c.id, idx, km: tramos[idx].km0, distanciaKm: mejor, desvioKm: 2 * FACTOR_DESVIO * mejor });
    }
  }
  return out.sort((a, b) => a.idx - b.idx || a.id.localeCompare(b.id));
}

/** Precio (€/kWh con IVA) de un cargador con una forma de pago, o null si esa forma no vale ahí o no se conoce. */
export function precioDe(cargador, pago) {
  const p = cargador?.precios?.[pago];
  return typeof p === "number" && Number.isFinite(p) && p > 0 ? p : null;
}

/** Candidatos de un trayecto (`{ tramos }`) para una forma de pago: los cercanos con precio para ella. Añade `precio`. */
export function candidatos(trayecto, cargadores, pago) {
  return cercanos(trayecto.tramos, cargadores)
    .map((c) => ({ ...c, precio: precioDe(c.cargador, pago) }))
    .filter((c) => c.precio !== null);
}

// ------------------------------------------------------------------------------------------------ batería y carga

/**
 * % de batería en cada nodo (n + 1 valores) sin paradas, reconstruido de la energía neta `e` (kWh por tramo) con el mismo
 * recorte a la batería llena que `simular`. Con las `e` de un escenario da exactamente su `socNodo`.
 */
export function socNodos(e, bateria, soc0) {
  let kwh = (soc0 / 100) * bateria;
  const out = [soc0];
  for (const x of e) {
    kwh = Math.min(bateria, kwh - x);
    out.push((kwh / bateria) * 100);
  }
  return out;
}

/** Puntos de la curva ordenados: acepta el JSON de datos/curva_carga.json ({ puntos }) o la lista [[%, kW]...]. */
export function puntosCurva(curva) {
  const p = Array.isArray(curva) ? curva : curva?.puntos;
  if (!Array.isArray(p) || p.length < 2) throw new Error("La curva de carga no es válida.");
  return p.map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0]);
}

/** kW que entrega el cargador con la batería al `pct` %: la curva interpolada, con tope en la potencia del cargador (null = sin tope). */
export function potenciaCarga(puntos, potenciaKw, pct) {
  const x = Math.min(Math.max(pct, puntos[0][0]), puntos[puntos.length - 1][0]);
  let k = 1;
  while (k < puntos.length - 1 && puntos[k][0] < x) k++;
  const [x0, y0] = puntos[k - 1];
  const [x1, y1] = puntos[k];
  const kw = x1 === x0 ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  return potenciaKw == null ? kw : Math.min(kw, potenciaKw);
}

/**
 * Minutos para cargar de `desde` % a `hasta` %: integral de (Δ% × batería útil / 100) / (EFICIENCIA_CARGA × P(%)) en pasos
 * de 0,25 %, con P el kW que entrega el cargador en ese % (curva con tope en el cargador).
 */
export function minutosCarga({ curva, bateria, potenciaKw = null, desde, hasta }) {
  if (!(hasta > desde)) return 0;
  const puntos = puntosCurva(curva);
  const pasos = Math.max(1, Math.ceil((hasta - desde) / PASO_CARGA - 1e-9));
  const dp = (hasta - desde) / pasos;
  let horas = 0;
  for (let k = 0; k < pasos; k++) {
    const kw = potenciaCarga(puntos, potenciaKw, desde + (k + 0.5) * dp);
    if (!(kw > 0)) throw new Error("La curva de carga tiene una potencia que no es positiva.");
    horas += ((dp * bateria) / 100) / (EFICIENCIA_CARGA * kw);
  }
  return horas * 60;
}

const centimos = (x) => Math.round(x * 100 + 1e-9) / 100;

// ------------------------------------------------------------------------------------------------ contexto de un trayecto

/**
 * Prepara un trayecto: la energía por tramo, los candidatos y las funciones de arista (tramo entre dos puntos de parada).
 * Nodos del grafo: 0 = salida, 1..m = candidatos (por posición), m + 1 = destino.
 */
function preparar({ tramos, adverso, soc0, cargadores, curva, pago, minimo = 0, P, cargaDestino }, { destino = false } = {}) {
  if (!tramos?.length || !adverso?.filas?.length) throw new Error("Faltan los tramos del trayecto.");
  const bat = P.bateria_util;
  const e = adverso.filas.map((f) => f.e);
  const n = e.length;
  const kmTotal = adverso.km;
  const kwhKm = Math.max(0, adverso.kwh / kmTotal); // consumo medio del trayecto en el escenario adverso (kWh/km)
  const todos = cercanos(tramos, cargadores);
  const deRuta = todos.map((c) => ({ ...c, precio: precioDe(c.cargador, pago) })).filter((c) => c.precio !== null);
  // Carga en el destino (solo la vuelta): cargadores a ≤ RADIO_CARGA_DESTINO_KM del origen de este trayecto, con precio para el pago.
  // Van los primeros (nodos 1..k), con posición 0 y clave `destino:<id>`: así una misma estación puede ser también parada de ruta.
  const deDestino = destino && cargaDestino
    ? (cargadores ?? [])
      .map((c) => ({ c, d: distanciaKm(c.lat, c.lon, cargaDestino.lat, cargaDestino.lon), precio: precioDe(c, pago) }))
      .filter((x) => x.d <= RADIO_CARGA_DESTINO_KM && x.precio !== null && potenciaValida(x.c))
      .sort((x, y) => x.d - y.d || x.c.id.localeCompare(y.c.id))
      .map(({ c, d, precio }) => ({ cargador: c, id: `destino:${c.id}`, idx: 0, km: 0, distanciaKm: d, desvioKm: 2 * FACTOR_DESVIO * d, precio, enDestino: true }))
    : [];
  const cands = [...deDestino, ...deRuta];
  const m = cands.length;
  const modoDestino = destino && cargaDestino != null;
  const esDestino = (a) => a >= 1 && a <= m && cands[a - 1].enDestino === true;
  const DEST = m + 1;
  const W = m + 2;
  const mitadKwh = (a) => (cands[a - 1].desvioKm / 2) * kwhKm; // energía de media vuelta de desvío
  const idxDe = (a) => (a === 0 ? 0 : a === DEST ? n : cands[a - 1].idx);

  // simula del nodo i al j desde `kwh0` (ya con el desvío de ida descontado) y descuenta `post` kWh al final
  function simTramo(i, j, kwh0, post) {
    let kwh = kwh0;
    let min = (kwh / bat) * 100;
    for (let k = i; k < j; k++) {
      kwh = Math.min(bat, kwh - e[k]);
      const s = (kwh / bat) * 100;
      if (s < min) min = s;
    }
    const fin = ((kwh - post) / bat) * 100;
    return { min: Math.min(min, fin), fin };
  }
  const cumple = (r, req) => r.min >= MARGEN_RUTA - EPS && r.fin >= req - EPS;

  // % con el que hay que salir del nodo `a` (tras la media vuelta de desvío) para llegar al `b` cumpliendo las reglas; null si ni con 100 %
  function salidaNecesaria(a, b, req) {
    const i = idxDe(a);
    const j = idxDe(b);
    const pre = a >= 1 ? mitadKwh(a) : 0;
    const post = b <= m ? mitadKwh(b) : 0;
    let c = 0;
    let maxC = 0;
    for (let k = i; k < j; k++) { c += e[k]; if (c > maxC) maxC = c; }
    // sin recorte a 100 %: s ≥ 10 + (pre + maxC), s ≥ req + (pre + post + c); el recorte solo puede empeorarlo
    const s0 = Math.max(MARGEN_RUTA + ((pre + maxC) / bat) * 100, req + ((pre + post + c) / bat) * 100);
    const prueba = (s) => simTramo(i, j, (s / 100) * bat - pre, post);
    if (s0 > 100 + EPS) return null;
    if (cumple(prueba(s0), req)) return s0;
    if (!cumple(prueba(100), req)) return null;
    let lo = s0;
    let hi = 100;
    for (let it = 0; it < 60; it++) {
      const mid = (lo + hi) / 2;
      if (cumple(prueba(mid), req)) hi = mid; else lo = mid;
    }
    return hi;
  }

  const aristas = new Map();
  /** Tramo de a a b: { out (% con el que se sale de a), arr (% al llegar a b, tras media vuelta de desvío) } o null si no cabe. */
  function aristaBruta(a, b) {
    if (a >= b) return null;
    if (b <= m && cands[b - 1].enDestino) {
      // Carga en el destino: solo como primera parada. Excepción al margen del 10 %: se llega con la salida menos la media vuelta de
      // desvío, recortado a 0; si con eso quedara por debajo de 0, no vale.
      if (a !== 0) return null;
      const arr = soc0 - (mitadKwh(b) / bat) * 100;
      return arr >= -EPS ? { out: soc0, arr: Math.max(0, arr) } : null;
    }
    if (a === 0 && modoDestino) return null; // en este modo todo plan empieza por una carga en el destino
    if (a >= 1 && b <= m && !esDestino(a) && cands[a - 1].idx >= cands[b - 1].idx) return null; // posiciones estrictamente crecientes
    const req = b === DEST ? Math.max(minimo, MARGEN_RUTA) : MARGEN_RUTA;
    const i = idxDe(a);
    const j = idxDe(b);
    const post = b <= m ? mitadKwh(b) : 0;
    if (a === 0) {
      const r = simTramo(i, j, (soc0 / 100) * bat, post);
      return cumple(r, req) ? { out: soc0, arr: r.fin } : null;
    }
    const s = salidaNecesaria(a, b, req);
    if (s === null) return null;
    return { out: s, arr: simTramo(i, j, (s / 100) * bat - mitadKwh(a), post).fin };
  }
  function arista(a, b, tope) {
    const k = a * W + b;
    if (!aristas.has(k)) aristas.set(k, aristaBruta(a, b));
    const r = aristas.get(k);
    return r && (a === 0 || r.out <= tope + EPS) ? r : null;
  }

  const cargas = new Map();
  const minutosDe = (b, desde, hasta) => {
    const k = `${b}|${desde.toFixed(9)}|${hasta.toFixed(9)}`;
    if (!cargas.has(k)) cargas.set(k, minutosCarga({ curva, bateria: bat, potenciaKw: cands[b - 1].cargador.potenciaKw ?? null, desde, hasta }));
    return cargas.get(k);
  };
  const desvioMin = (b) => (cands[b - 1].desvioKm / V_DESVIO_KMH) * 60;
  /** Minutos que cuesta la parada b llegando con `arr` % y saliendo con `out` %: cargar + desvío + gestión. */
  // A igualdad de minutos gana lo más barato: se suma el precio con un peso (1 € = 0,000001 min) que solo desempata
  const eurosParada = (b, arr, out) => (((out - arr) * bat) / 100 / EFICIENCIA_CARGA) * cands[b - 1].precio;
  const minutosParada = (b, arr, out) => minutosDe(b, arr, out) + desvioMin(b) + MIN_POR_PARADA;
  const costeParada = (b, arr, out) => minutosParada(b, arr, out) + 1e-6 * eurosParada(b, arr, out);

  return {
    e, bat, n, m, W, DEST, cands, todos, deRuta, deDestino, kwhKm, kmTotal, minimo, soc0, pago, arista, minutosDe, desvioMin, costeParada,
    minutosConducir: adverso.tCondH * 60,
  };
}

// ------------------------------------------------------------------------------------------------ plan

function planVacio(ctx, sinPlan) {
  return {
    paradas: [], llegadaPct: null, minutosConducir: ctx.minutosConducir, minutosCargar: 0, minutosDesvio: 0, minutosGestion: 0,
    minutosTotal: ctx.minutosConducir, euros: 0, topeUsado: null, sinPlan, salidaPct: ctx.soc0, kmTotal: ctx.kmTotal,
  };
}

/** Plan de una secuencia de candidatos (índices de ctx.cands, 1..m) con un tope de carga, o null si no cumple las reglas. */
function evaluar(ctx, seq, tope) {
  const nodos = [0, ...seq, ctx.DEST];
  const paradas = [];
  let minutosCargar = 0;
  let minutosDesvio = 0;
  let euros = 0;
  let llegadaPct = null;
  for (let t = 1; t < nodos.length; t++) {
    const entra = ctx.arista(nodos[t - 1], nodos[t], tope);
    if (!entra) return null;
    if (t === nodos.length - 1) { llegadaPct = entra.arr; break; }
    const b = nodos[t];
    const sale = ctx.arista(b, nodos[t + 1], tope);
    if (!sale) return null;
    if (sale.out <= entra.arr + EPS) return null; // parada sin nada que cargar: sobra
    const c = ctx.cands[b - 1];
    const kwhBateria = ((sale.out - entra.arr) * ctx.bat) / 100;
    const kwhFacturados = kwhBateria / EFICIENCIA_CARGA;
    const minCarga = ctx.minutosDe(b, entra.arr, sale.out);
    const minDesvio = ctx.desvioMin(b);
    const e = centimos(kwhFacturados * c.precio);
    minutosCargar += minCarga;
    minutosDesvio += minDesvio;
    euros += e;
    paradas.push({
      cargador: c.cargador, id: c.id, enDestino: c.enDestino === true, km: c.km, desvioKm: c.desvioKm, distanciaKm: c.distanciaKm, precio: c.precio,
      llegaPct: entra.arr, salePct: sale.out, sobre80: sale.out > TOPE_CARGA + EPS,
      kwhBateria, kwhFacturados, minutosCarga: minCarga, minutosDesvio: minDesvio, euros: e,
    });
  }
  const minutosGestion = MIN_POR_PARADA * paradas.length;
  return {
    paradas, llegadaPct, minutosConducir: ctx.minutosConducir, minutosCargar, minutosDesvio, minutosGestion,
    minutosTotal: ctx.minutosConducir + minutosDesvio + minutosCargar + minutosGestion,
    euros: centimos(euros), topeUsado: tope, salidaPct: ctx.soc0, kmTotal: ctx.kmTotal, cargaDestino: paradas[0]?.enDestino === true,
  };
}

/** Búsqueda: menos paradas y, a igualdad, menos minutos (desvío + cargar + 5 min por parada) y, a igualdad de minutos, menos euros. Devuelve la secuencia o null. */
function buscar(ctx, tope) {
  const { m, W, DEST } = ctx;
  let capa = new Float64Array(W * W).fill(Infinity);
  for (let b = 1; b <= DEST; b++) if (ctx.arista(0, b, tope)) capa[b] = 0; // (salida → b), 0 paradas
  const padres = [];
  for (let k = 0; k <= MAX_PARADAS; k++) {
    let mejor = Infinity;
    let mejorA = -1;
    for (let a = 0; a <= m; a++) if (capa[a * W + DEST] < mejor - 1e-9) { mejor = capa[a * W + DEST]; mejorA = a; }
    if (mejorA >= 0) {
      const seq = [];
      let a = mejorA;
      let b = DEST;
      for (let kk = k; kk >= 1; kk--) { seq.push(a); const previo = padres[kk - 1][a * W + b]; b = a; a = previo; }
      return seq.reverse();
    }
    if (k === MAX_PARADAS) break;
    const sig = new Float64Array(W * W).fill(Infinity);
    const pad = new Int16Array(W * W).fill(-1);
    for (let a = 0; a <= m; a++) {
      for (let b = 1; b <= m; b++) {
        const coste = capa[a * W + b];
        if (coste === Infinity) continue;
        const entra = ctx.arista(a, b, tope);
        for (let c = b + 1; c <= DEST; c++) {
          const sale = ctx.arista(b, c, tope);
          if (!sale || sale.out <= entra.arr + EPS) continue;
          const total = coste + ctx.costeParada(b, entra.arr, sale.out);
          if (total < sig[b * W + c] - 1e-9) { sig[b * W + c] = total; pad[b * W + c] = a; }
        }
      }
    }
    padres.push(pad);
    capa = sig;
  }
  return null;
}

const posiciones = (ctx, ids) => {
  const seq = ids.map((id) => ctx.cands.findIndex((c) => c.id === id) + 1);
  return seq.every((x) => x > 0) ? seq : null;
};

/**
 * Plan de carga de UN trayecto con el escenario adverso.
 *   tramos     tramos del trayecto (con lat/lon y km0)
 *   adverso    Resultado de `simular` en el escenario adverso (`filas[i].e`, `km`, `kwh`, `tCondH`)
 *   soc0       % con el que sale (en la vuelta, el % con el que acaba el plan de la ida)
 *   cargadores datos/cargadores.json · curva datos/curva_carga.json · pago una clave de PAGOS
 *   minimo     «llegar con al menos» (al destino se llega con max(minimo, 10 %)) · P parámetros del coche (`bateria_util`)
 *   preferir   (opcional) ids de cargadores de un plan anterior: se mantienen si siguen cumpliendo las reglas
 *   cargaDestino (opcional, solo la vuelta) { lat, lon } del origen del trayecto: si no hay plan con las reglas normales, la primera
 *              parada es una carga en un cargador a ≤ 10 km (RADIO_CARGA_DESTINO_KM) de ese punto. Esa parada puede llegar por debajo del 10 % (no por debajo de 0 %).
 * Devuelve { paradas: [{ cargador, id, km, desvioKm, precio, enDestino, llegaPct, salePct, sobre80, kwhBateria, kwhFacturados,
 *   minutosCarga, minutosDesvio, euros }], llegadaPct, minutosConducir, minutosCargar, minutosDesvio, minutosGestion,
 *   minutosTotal, euros, topeUsado (80 | 100 | null), salidaPct, kmTotal, cargaDestino (true si la primera parada es la carga en el destino),
 *   sinPlan?, sinCargaDestino? (true si se pidió la carga en destino y no hay cargador a ≤ 10 km con precio) } con sinPlan
 *   "sin_cargadores" (ninguno a ≤ 3 km de la ruta) | "pago" (hay, pero ninguno vale con esa forma de pago) | "imposible".
 */
export function planificar(args) {
  const normal = planNormal(preparar(args), args);
  if (!normal.sinPlan || !args.cargaDestino) return normal;
  // La vuelta no tiene plan con las reglas normales: la primera parada es una carga en el destino (decisión del usuario, 28-nov)
  const ctx = preparar(args, { destino: true });
  if (!ctx.deDestino.length) return { ...normal, sinCargaDestino: true };
  const plan = buscarPlan(ctx, args.preferir);
  return plan ?? normal;
}

// Plan con las reglas normales: sin paradas si ya llega; si no, tope 80 % y, solo si nada cabe, 100 %
function planNormal(ctx, args) {
  if (ctx.arista(0, ctx.DEST, 100)) return evaluar(ctx, [], TOPE_CARGA);
  if (!ctx.todos.length) return planVacio(ctx, "sin_cargadores");
  if (!ctx.deRuta.length) return planVacio(ctx, "pago");
  return buscarPlan(ctx, args.preferir) ?? planVacio(ctx, "imposible");
}

function buscarPlan(ctx, preferir) {
  for (const tope of [TOPE_CARGA, 100]) {
    const preferida = preferir?.length ? posiciones(ctx, preferir) : null;
    const plan = (preferida && evaluar(ctx, preferida, tope)) || (() => { const s = buscar(ctx, tope); return s ? evaluar(ctx, s, tope) : null; })();
    if (plan) return plan;
  }
  return null;
}

/**
 * Sustituye la parada `indice` por otro cargador (`idNuevo`) y recalcula las cantidades de todas las paradas (lo justo en
 * cada una, con el mismo tope que el plan). Mismos `args` que `planificar`. Devuelve el plan nuevo o null si no cumple las reglas.
 */
export function cambiarParada(plan, indice, idNuevo, args) {
  if (!plan?.paradas?.[indice]) return null;
  const ctx = preparar(args, { destino: plan.cargaDestino });
  const ids = plan.paradas.map((p) => p.id);
  ids[indice] = idNuevo;
  const seq = posiciones(ctx, ids);
  return seq ? evaluar(ctx, seq, plan.topeUsado ?? TOPE_CARGA) : null;
}

/**
 * Cargadores que, en lugar de la parada `indice`, siguen dando un plan válido (mismo número de paradas y tope). Mismos `args`.
 * → [{ id, cargador, km, desvioKm, precio, plan }] por posición; el cargador actual no sale.
 */
export function alternativas(plan, indice, args) {
  if (!plan?.paradas?.[indice]) return [];
  const ctx = preparar(args, { destino: plan.cargaDestino });
  const ids = plan.paradas.map((p) => p.id);
  const tope = plan.topeUsado ?? TOPE_CARGA;
  const out = [];
  for (const c of ctx.cands) {
    if (ids.includes(c.id)) continue;
    const nuevo = ids.slice();
    nuevo[indice] = c.id;
    const seq = posiciones(ctx, nuevo);
    const p = seq && evaluar(ctx, seq, tope);
    if (p) out.push({ id: c.id, enDestino: c.enDestino === true, cargador: c.cargador, km: c.km, desvioKm: c.desvioKm, precio: c.precio, plan: p });
  }
  return out;
}
