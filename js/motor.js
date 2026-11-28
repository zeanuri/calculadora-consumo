// Motor de cálculo de la Calculadora de Consumo: misma física, línea a línea, que simular() de
// calculadora.py (ver docs/CONTRATO.md § Motor). Sin red, sin DOM, sin dependencias.
import { LIMITE_SIN_DATO, TRAMO_M, redondeo } from "./contrato.js";

export const G = 9.81;

// vehiculo.json ({ clave: { valor, unidad, fuente, ... } }) → P plano { clave: valor }, como cargar_vehiculo() de Python
export function parametros(json) {
  const P = {};
  for (const [k, v] of Object.entries(json)) if (!k.startsWith("_")) P[k] = v.valor;
  return P;
}

// Masa total: el peso en vacío ya incluye 75 kg de conductor (EV Database); se suman los ocupantes extra y el equipaje.
export function masa(P, ocupantesExtra = 0, equipajeKg = 50) {
  const m = P.masa_vacio + P.peso_ocupante * ocupantesExtra + equipajeKg;
  if (m > P.masa_maxima) {
    throw new Error(`Masa de ${m} kg: supera la máxima autorizada del coche (${P.masa_maxima} kg).`);
  }
  return m;
}

export function densidadAire(h, tC) {
  const p = 101325.0 * (1 - 2.2557e-5 * h) ** 5.2559;
  return p / (287.05 * (tC + 273.15));
}

// Componente del viento en contra (positiva = de cara). `desdeDeg` = de dónde SOPLA el viento.
export function vientoEnContraKmh(vKmh, desdeDeg, rumboDeg) {
  return vKmh * Math.cos(((desdeDeg - rumboDeg) * Math.PI) / 180);
}

// Velocidad de crucero con tope (decisión del usuario): ver CONTRATO § Velocidad de cada tramo
export function velocidadTramo(tr, crucero) {
  if (tr.v != null) return tr.v;
  const limite = tr.vLimite ?? LIMITE_SIN_DATO[tr.clase];
  if (tr.clase === "urbana") return Math.max(15, Math.min(crucero, limite, tr.vEstimada ?? limite));
  return Math.min(crucero, limite);
}

// Modos de conducción (decisión del usuario, 28-nov): ver CONTRATO § Velocidad de cada tramo.
//   ahorro = límite − 10 · normal = límite · rapido = límite + 10 (los dos, solo en autopista y nacional)
//   personalizado = el crucero del usuario con tope en el límite (velocidadTramo) y, si pasa de 120, el exceso se suma como
//   margen sobre cada límite (crucero 130 → 130 donde el límite es 120, 110 donde es 100). Los tramos urbanos no cambian de modo.
export const MODOS = ["ahorro", "normal", "rapido", "personalizado"];
export const MARGEN_KMH = 10;
export const CRUCERO_SIN_MARGEN = 120; // hasta aquí «personalizado» no supera ningún límite
const AJUSTE_MODO = { ahorro: -MARGEN_KMH, normal: 0, rapido: MARGEN_KMH };
const VEL_MIN_PALANCA = 30; // la palanca «más despacio» no baja un tramo por debajo de 30 km/h

/**
 * Velocidad de un tramo según el modo. `menos` (km/h, solo la palanca «más despacio» del veredicto) resta esa cantidad en
 * cada tramo de autopista y nacional, sin bajar de 30 km/h. `tr.v`, si existe, manda sobre todo (casos de paridad).
 * Con modo "personalizado", `menos` 0 y crucero ≤ 120 da exactamente `velocidadTramo(tr, crucero)`.
 */
export function velocidadModo(tr, { modo = "normal", crucero, menos = 0 } = {}) {
  if (!MODOS.includes(modo)) throw new Error(`Modo de conducción desconocido: ${modo}`);
  if (modo === "personalizado" && !Number.isFinite(crucero)) throw new Error("El modo personalizado necesita la velocidad de crucero.");
  if (tr.v != null) return tr.v;
  if (tr.clase === "urbana") return velocidadTramo(tr, modo === "personalizado" ? crucero : Infinity);
  let v;
  if (modo === "personalizado") v = velocidadTramo(tr, crucero) + Math.max(0, crucero - CRUCERO_SIN_MARGEN);
  else v = Math.max(15, (tr.vLimite ?? LIMITE_SIN_DATO[tr.clase]) + AJUSTE_MODO[modo]);
  return menos > 0 && v > VEL_MIN_PALANCA ? Math.max(VEL_MIN_PALANCA, v - menos) : v;
}

// Ruta sintética recta para pruebas: pendiente uniforme dhTotal/km, altitud desde alt0. `v` opcional fija la velocidad.
export function tramosSinteticos(km, { clase = "autopista", alt0 = 0, dhTotal = 0, rumbo = 0, vEstimada = 100, v } = {}) {
  const n = Math.max(1, redondeo((km * 1000) / TRAMO_M, 0));
  const L = (km * 1000) / n;
  const dh = dhTotal / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const tr = {
      km0: (i * L) / 1000, L, dh, alt: alt0 + dh * (i + 0.5), rumbo, clase,
      vLimite: null, vEstimada, lat: 40.0, lon: -3.0, via: "sintética",
    };
    if (v !== undefined) tr.v = v;
    out.push(tr);
  }
  return out;
}

// Meteo constante (pruebas y modo manual): mismo contrato que las de meteo.js
export function meteoFija({ T = 15, v = 0, d = 0, p = 0 } = {}) {
  const w = { T, v, d, p };
  return { fuente: "manual", orientativo: false, avisos: [], en: () => w };
}

// `velocidad` = { modo, crucero, menos } (ver velocidadModo); sin él se usa `crucero` como modo personalizado (paridad con el Python).
export function simular({ tramos, P, crucero, velocidad, meteo, salidaMs, soc0, masaKg, dT = 0, dVientoKmh = 0, factorConsumo = 1 }) {
  const vel = velocidad ?? { modo: "personalizado", crucero };
  const m = masaKg ?? masa(P);
  const bat = P.bateria_util;
  const f = factorConsumo;
  let kwh = (soc0 / 100.0) * bat;
  let tCond = 0.0;
  const socNodo = [soc0];
  const filas = [];
  const tot = { aero: 0.0, rodadura: 0.0, pendiente: 0.0, electronica: 0.0, clima: 0.0, frio_bateria: 0.0 };
  let regen = 0.0, trac = 0.0, sube = 0.0, baja = 0.0;

  for (const tr of tramos) {
    const eta = salidaMs + tCond * 1000;
    const kmMid = tr.km0 + tr.L / 2000;
    const w = meteo.en(kmMid, eta);
    const T = w.T + dT;
    const hw = vientoEnContraKmh(w.v, w.d, tr.rumbo) + dVientoKmh;
    const vKmh = velocidadModo(tr, vel);
    const v = vKmh / 3.6;
    const L = tr.L;
    const t = L / v;
    const rho = densidadAire(tr.alt, T);
    const vAire = v + (P.viento_factor_altura * hw) / 3.6;
    const crr = P.crr * (w.p >= P.lluvia_umbral_mm_h ? P.lluvia_factor_crr : 1.0);
    const th = Math.atan2(tr.dh, L);
    const pAero = 0.5 * rho * P.cda * vAire * Math.abs(vAire) * v;
    const pRod = crr * m * G * Math.cos(th) * v;
    const pPen = m * G * Math.sin(th) * v;
    const pW = pAero + pRod + pPen;
    let eAe, eRo, ePe, eFr;
    if (pW > 0) {
      const ef = 1.0 / P.eta_traccion;
      const cf = 1.0 + (P.k_bat_frio * Math.max(0.0, P.bat_frio_t_ref - T)) / P.bat_frio_escala;
      eAe = (pAero * t * ef) / 3.6e6;
      eRo = (pRod * t * ef) / 3.6e6;
      ePe = (pPen * t * ef) / 3.6e6;
      eFr = ((pW * t * ef) / 3.6e6) * (cf - 1.0);
      trac += ((pW * t * ef) / 3.6e6) * cf * f;
    } else {
      eAe = (pAero * t * P.eta_regen) / 3.6e6;
      eRo = (pRod * t * P.eta_regen) / 3.6e6;
      ePe = (pPen * t * P.eta_regen) / 3.6e6;
      eFr = 0.0;
      regen += (-pW * t * P.eta_regen) / 3.6e6;
    }
    const pCal = Math.min(P.calef_cap_kw, P.k_calef * Math.max(0.0, P.calef_t_ref - T));
    const pAir = Math.min(P.aire_cap_kw, P.k_aire * Math.max(0.0, T - P.aire_t_ref));
    const h = t / 3600;
    const eEle = P.aux_base_kw * h;
    const eCli = (pCal + pAir) * h;
    // factorConsumo (usuario, 27-nov) multiplica lo que se gasta: tracción, electrónica y clima.
    // La recuperación en bajada no se multiplica (un coche que gasta más no recupera más).
    const fm = pW > 0 ? f : 1;
    const cAe = eAe * fm, cRo = eRo * fm, cPe = ePe * fm, cFr = eFr * fm, cEle = eEle * f, cCli = eCli * f;
    const e = cAe + cRo + cPe + cFr + cEle + cCli;
    tot.aero += cAe;
    tot.rodadura += cRo;
    tot.pendiente += cPe;
    tot.frio_bateria += cFr;
    tot.electronica += cEle;
    tot.clima += cCli;
    kwh = Math.min(bat, kwh - e);
    tCond += t;
    sube += Math.max(0.0, tr.dh);
    baja += Math.max(0.0, -tr.dh);
    socNodo.push((kwh / bat) * 100);
    filas.push({ e, T, hw, v: vKmh, lluvia: w.p, viento: w.v, vientoDesde: w.d, rumbo: tr.rumbo, alt: tr.alt });
  }

  const ultimo = tramos[tramos.length - 1];
  const km = ultimo.km0 + ultimo.L / 1000;
  let eTot = 0;
  for (const fila of filas) eTot += fila.e;
  let iMin = 0;
  for (let k = 1; k < socNodo.length; k++) if (socNodo[k] < socNodo[iMin]) iMin = k;
  const kmNodo = tramos.map((tr) => tr.km0);
  kmNodo.push(km);
  const tCondH = tCond / 3600;
  return {
    km, tCondH, kwh: eTot, kwh100: (eTot / km) * 100, velMedia: km / tCondH,
    socFin: socNodo[socNodo.length - 1], socMin: socNodo[iMin], kmSocMin: kmNodo[iMin],
    desglose: tot, regenKwh: regen, traccionKwh: trac, subidaM: sube, bajadaM: baja,
    socNodo, kmNodo, filas, salidaMs, llegadaMs: salidaMs + tCond * 1000,
  };
}

// Primer km en que la batería baja de `umbral` % (null si no baja)
export function cruceSoc(res, umbral) {
  const s = res.socNodo, k = res.kmNodo;
  for (let i = 1; i < s.length; i++) {
    if (s[i] < umbral && umbral <= s[i - 1]) {
      const fr = (s[i - 1] - umbral) / (s[i - 1] - s[i]);
      return k[i - 1] + fr * (k[i] - k[i - 1]);
    }
  }
  return s[0] < umbral ? k[0] : null;
}

// kWh/100 km en la batería sobre una recta llana sintética (pruebas y calibración)
export function consumoLlano(P, vKmh, T, { alt = 0, km = 100, clase = "autopista", masaKg, vientoKmh = 0, desde = 0, rumbo = 0, lluvia = 0 } = {}) {
  const tramos = tramosSinteticos(km, { clase, alt0: alt, rumbo, v: vKmh });
  const r = simular({
    tramos, P, crucero: vKmh, meteo: meteoFija({ T, v: vientoKmh, d: desde, p: lluvia }),
    salidaMs: Date.UTC(2026, 11, 1, 8, 0), soc0: 100, masaKg: masaKg ?? masa(P),
  });
  return r.kwh100;
}
