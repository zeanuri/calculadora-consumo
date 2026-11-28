// Meteorología del trayecto: previsión Open-Meteo (hasta 15 días), normales de 10 años y meteo manual.
// JavaScript puro con módulos ES; corre en Node ≥ 24 y en el navegador. Contrato en docs/CONTRATO.md.
//
// HORA. Las series se piden con `timeformat=unixtime`: Open-Meteo devuelve instantes UTC y no hay que
// interpretar ninguna hora local. Motivo (medido el 27-nov-2026): con `timezone=Europe/Madrid` y formato
// ISO, la API etiqueta TODA la respuesta con un único desfase fijo (`utc_offset_seconds`, hoy +1 h) y no
// el de cada día: una serie de julio de 2025 llega con +1 h en vez de +2 h, y la de un día de cambio de
// hora trae 24 etiquetas «02:00…» sin la hora que falta ni la repetida. Leer esas etiquetas como hora de
// Madrid desplaza la meteo una hora. Intl con la zona Europe/Madrid solo se usa para lo que sí es hora de
// Madrid: la fecha y la hora local de un instante (claves de las normales) y la hora que teclea el usuario
// (`instanteMadrid`). Nunca la zona del ordenador.

import { ZONA, DIAS_PREVISION, DECIMALES_METEO, URL, redondeo, coord } from "./contrato.js";

export const KM_METEO = 25;
export const ANIOS_NORMALES = 10;

const HORA_MS = 3_600_000;
const DIA_MS = 86_400_000;
const HOURLY = "temperature_2m,wind_speed_10m,wind_direction_10m,precipitation";
const VARIABLES = ["temperature_2m", "wind_speed_10m", "wind_direction_10m", "precipitation"];
const ESPERAS_MS = [1000, 2000, 4000, 8000, 16000]; // reintentos ante 429 y 5xx (600 peticiones/minuto)
const TIEMPO_MAX_MS = 20_000;
const T_DEFECTO = 10; // °C cuando falta el dato (como el prototipo Python)

// --------------------------------------------------------------------------- errores

function errorMeteo(mensaje) {
  const e = new Error(mensaje);
  e.mensaje = mensaje;
  e.servicio = "meteo";
  return e;
}

const MSG = {
  red: "No se pudo contactar con el servicio de meteorología (Open-Meteo). Comprueba la conexión e inténtalo de nuevo.",
  saturado: "El servicio de meteorología (Open-Meteo) está saturado. Espera un minuto e inténtalo de nuevo.",
  limite: "Open-Meteo ha alcanzado su límite de peticiones por hora o por día. Inténtalo más tarde.",
  formato: "Open-Meteo ha devuelto una respuesta que no se entiende. Inténtalo de nuevo más tarde.",
  pasado: "La hora de salida ya ha pasado: elige una hora a partir de ahora.",
  sinFetch: "Este navegador no puede consultar la meteorología (falta fetch).",
  sinTramos: "No hay ruta para consultar la meteorología.",
};

// --------------------------------------------------------------------------- hora de Madrid (Intl)

let _formato;
function formato() {
  _formato ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONA, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  return _formato;
}

/** Fecha y hora de Madrid de un instante: { anio, mes, dia, hora, min, seg }. */
export function partesMadrid(ms) {
  const o = {};
  for (const p of formato().formatToParts(ms)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { anio: o.year, mes: o.month, dia: o.day, hora: o.hour, min: o.minute, seg: o.second };
}

/**
 * Instante (ms UTC) de una hora de pared de Madrid, dada como «AAAA-MM-DDTHH:MM» o como
 * { anio, mes, dia, hora = 0, min = 0 }.
 *  - Hora que no existe (salto de primavera, 02:xx del último domingo de marzo): se corre hacia delante,
 *    como Temporal «compatible» (02:30 → 03:30 de verano).
 *  - Hora repetida (otoño, 02:xx del último domingo de octubre): la primera (verano); con
 *    `{ segunda: true }`, la segunda (invierno).
 */
export function instanteMadrid(f, { segunda = false } = {}) {
  let a, m, d, h, mi;
  if (typeof f === "string") {
    const r = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(f);
    if (!r) throw errorMeteo(`Fecha u hora no válida: «${f}».`);
    [a, m, d, h, mi] = [+r[1], +r[2], +r[3], +(r[4] ?? 0), +(r[5] ?? 0)];
  } else {
    ({ anio: a, mes: m, dia: d, hora: h = 0, min: mi = 0 } = f);
  }
  const base = Date.UTC(a, m - 1, d, h, mi);
  const u = new Date(base);
  if (u.getUTCMonth() !== m - 1 || u.getUTCDate() !== d || h > 23 || mi > 59) {
    throw errorMeteo(`Fecha u hora no válida: ${a}-${m}-${d} ${h}:${mi}.`);
  }
  // Madrid va a +1 h (invierno) o +2 h (verano): la hora de pared tomada como UTC menos ese desfase
  const candidatos = [base - 2 * HORA_MS, base - HORA_MS].filter((c) => {
    const p = partesMadrid(c);
    return p.anio === a && p.mes === m && p.dia === d && p.hora === h && p.min === mi;
  });
  if (!candidatos.length) return base - HORA_MS;
  return segunda ? candidatos[candidatos.length - 1] : candidatos[0];
}

/** Redondeo a la hora más cercana (media hora hacia arriba), como `redondea_hora` del prototipo. */
function redondeaHora(ms) {
  return Math.floor((ms + HORA_MS / 2) / HORA_MS) * HORA_MS;
}

function texto2(n) {
  return String(n).padStart(2, "0");
}

function etiquetaMadrid(ms) {
  const p = partesMadrid(ms);
  return `${texto2(p.dia)}/${texto2(p.mes)} ${texto2(p.hora)}:00`;
}

// --------------------------------------------------------------------------- puntos de muestreo

/** Puntos cada ~25 km sobre los tramos; coordenadas ya a 2 decimales. */
export function puntosMeteo(tramos, cadaKm = KM_METEO) {
  if (!Array.isArray(tramos) || !tramos.length) throw errorMeteo(MSG.sinTramos);
  const ult = tramos[tramos.length - 1];
  const total = ult.km0 + ult.L / 1000;
  const n = Math.max(1, redondeo(total / cadaKm));
  const out = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const km = Math.min(k * cadaKm, total);
    while (j < tramos.length - 1 && tramos[j].km0 + tramos[j].L / 1000 < km) j++;
    const { lat, lon } = tramos[j];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw errorMeteo(MSG.sinTramos);
    out.push({ km, lat: redondeo(lat, DECIMALES_METEO), lon: redondeo(lon, DECIMALES_METEO) });
  }
  return out;
}

/** Ubicaciones distintas (puntos que redondean a la misma coordenada se piden una sola vez). */
function ubicaciones(puntos) {
  const porClave = new Map();
  const lista = [];
  for (const p of puntos) {
    const clave = `${coord(p.lat, DECIMALES_METEO)},${coord(p.lon, DECIMALES_METEO)}`;
    if (!porClave.has(clave)) {
      porClave.set(clave, lista.length);
      lista.push({ lat: p.lat, lon: p.lon });
    }
    p.ubic = porClave.get(clave);
  }
  return lista;
}

function listaCoords(ubic) {
  return {
    la: ubic.map((u) => coord(u.lat, DECIMALES_METEO)).join(","),
    lo: ubic.map((u) => coord(u.lon, DECIMALES_METEO)).join(","),
  };
}

// --------------------------------------------------------------------------- URLs

export function urlPrevision(ubic) {
  const { la, lo } = listaCoords(ubic);
  return `${URL.prevision}?latitude=${la}&longitude=${lo}&hourly=${HOURLY}` +
    `&timezone=${ZONA}&timeformat=unixtime&forecast_days=${DIAS_PREVISION + 1}`;
}

export function urlArchivo(ubic, inicio, fin) {
  const { la, lo } = listaCoords(ubic);
  return `${URL.archivo}?latitude=${la}&longitude=${lo}&start_date=${inicio}&end_date=${fin}` +
    `&hourly=${HOURLY}&timezone=${ZONA}&timeformat=unixtime`;
}

// --------------------------------------------------------------------------- red con reintentos

const esperarReal = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedirJson(url, ctx) {
  let ultimo = errorMeteo(MSG.red);
  for (let i = 0; i <= ESPERAS_MS.length; i++) {
    let espera = ESPERAS_MS[i];
    ctx.peticiones++;
    let res = null;
    try {
      const opciones = typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? { signal: AbortSignal.timeout(TIEMPO_MAX_MS) } : {};
      res = await ctx.fetch(url, opciones);
    } catch {
      ultimo = errorMeteo(MSG.red);
    }
    if (res) {
      if (res.ok) {
        try {
          return await res.json();
        } catch {
          throw errorMeteo(MSG.formato);
        }
      }
      const cuerpo = await res.json().catch(() => null);
      const razon = typeof cuerpo?.reason === "string" ? cuerpo.reason : "";
      if (res.status === 429 && /daily|hourly/i.test(razon)) throw errorMeteo(MSG.limite);
      if (res.status === 429 || res.status >= 500) {
        ultimo = errorMeteo(res.status === 429 ? MSG.saturado
          : `El servicio de meteorología (Open-Meteo) no responde (error ${res.status}). Inténtalo de nuevo más tarde.`);
        const ra = Number(res.headers?.get?.("retry-after"));
        if (Number.isFinite(ra) && ra > 0) espera = Math.max(espera ?? 0, Math.min(ra * 1000, 30_000));
      } else {
        throw errorMeteo(`Open-Meteo ha rechazado la petición${razon ? ` (${razon})` : ` (error ${res.status})`}.`);
      }
    }
    if (i < ESPERAS_MS.length) await ctx.esperar(espera);
  }
  throw ultimo;
}

/** Respuesta de Open-Meteo → un elemento por ubicación enviada (con una sola ubicación llega un objeto). */
function porUbicacion(j, n) {
  if (j && j.error) throw errorMeteo(`Open-Meteo ha rechazado la petición${j.reason ? ` (${j.reason})` : ""}.`);
  const lista = Array.isArray(j) ? j : [j];
  if (lista.length !== n) throw errorMeteo(MSG.formato);
  return lista.map((r) => {
    const h = r?.hourly;
    if (!h || !Array.isArray(h.time) || !h.time.every((t) => typeof t === "number")) throw errorMeteo(MSG.formato);
    for (const v of VARIABLES) if (!Array.isArray(h[v]) || h[v].length !== h.time.length) throw errorMeteo(MSG.formato);
    return h;
  });
}

const vacio = (x) => x === null || x === undefined || !Number.isFinite(x);

// --------------------------------------------------------------------------- objeto meteo

/** Base común: punto más cercano al km, avisos de una sola vez. */
function crearMeteo({ fuente, orientativo, puntos, avisos, valorEn, extra = {} }) {
  const emitidos = new Set(avisos);
  const meteo = {
    fuente, orientativo, avisos, puntos, ...extra,
    /** Aviso que se añade una sola vez por objeto. */
    avisar(clave, texto) {
      if (emitidos.has(clave)) return;
      emitidos.add(clave);
      avisos.push(texto);
    },
    en(kmMitad, instanteMs) {
      let mejor = 0;
      let dist = Infinity;
      for (let i = 0; i < puntos.length; i++) {
        const d = Math.abs(puntos[i].km - kmMitad);
        if (d < dist) { dist = d; mejor = i; }
      }
      return valorEn(puntos[mejor].ubic, redondeaHora(instanteMs), meteo);
    },
  };
  return meteo;
}

const AVISO_NULOS = "La meteorología trae datos vacíos en alguna hora del viaje; se usan 10 °C y 0 en viento y lluvia.";

// --------------------------------------------------------------------------- previsión

function indiceMasCercano(t, h) {
  let lo = 0;
  let hi = t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < h) lo = mid + 1; else hi = mid;
  }
  if (lo > 0 && Math.abs(t[lo - 1] - h) <= Math.abs(t[lo] - h)) return lo - 1;
  return lo;
}

async function previsionOpenMeteo(puntos, ubic, ctx) {
  const hs = porUbicacion(await pedirJson(urlPrevision(ubic), ctx), ubic.length);
  const series = hs.map((h) => {
    if (!h.time.length) throw errorMeteo(MSG.formato);
    const t = h.time.map((s) => s * 1000);
    const nul = h.time.map((_, i) => VARIABLES.some((v) => vacio(h[v][i])));
    return {
      t, nul,
      T: h.temperature_2m.map((x) => (vacio(x) ? T_DEFECTO : x)),
      v: h.wind_speed_10m.map((x) => (vacio(x) ? 0 : x)),
      d: h.wind_direction_10m.map((x) => (vacio(x) ? 0 : x)),
      p: h.precipitation.map((x) => (vacio(x) ? 0 : x)),
    };
  });
  return crearMeteo({
    fuente: "prevision", orientativo: false, puntos, avisos: [],
    valorEn(u, h, meteo) {
      const s = series[u];
      if (h < s.t[0] || h > s.t[s.t.length - 1]) {
        meteo.avisar("fuera", `La hora ${etiquetaMadrid(h)} queda fuera de la previsión disponible; se usa la hora más cercana.`);
      }
      const i = indiceMasCercano(s.t, h);
      if (s.nul[i]) meteo.avisar("nulos", AVISO_NULOS);
      return { T: s.T[i], v: s.v[i], d: s.d[i], p: s.p[i] };
    },
  });
}

// --------------------------------------------------------------------------- normales

const fechaIso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Mismo día y mes en otro año; el 29 de febrero, en año no bisiesto, pasa a 28 (como el prototipo). */
function mismoDia(anio, mes, dia) {
  const t = Date.UTC(anio, mes - 1, dia);
  return new Date(t).getUTCMonth() === mes - 1 ? t : Date.UTC(anio, 1, 28);
}

async function normalesOpenMeteo(puntos, ubic, salidaMs, ctx) {
  const s = partesMadrid(salidaMs);
  const diaSalida = Date.UTC(s.anio, s.mes - 1, s.dia);
  const acum = ubic.map(() => new Map()); // clave k*24+hora (hora de pared de Madrid) → acumulado
  const años = [];
  for (let a = s.anio - ANIOS_NORMALES; a < s.anio; a++) años.push(a);

  // Un año por petición, todas las ubicaciones juntas, EN SERIE: con 5-10 a la vez Open-Meteo responde
  // 429 «Too many concurrent requests» (medido el 27-nov-2026); en serie, 10 peticiones de 41 puntos
  // tardan ~1,4 s. Se pide un día antes (d0-1) porque la API etiqueta con un desfase fijo y la primera
  // hora de Madrid del día d0 puede caer en el día anterior.
  const respuestas = [];
  for (const a of años) {
    const d0 = mismoDia(a, s.mes, s.dia);
    const j = await pedirJson(urlArchivo(ubic, fechaIso(d0 - DIA_MS), fechaIso(d0 + 2 * DIA_MS)), ctx);
    respuestas.push({ d0, hs: porUbicacion(j, ubic.length) });
  }

  for (const { d0, hs } of respuestas) {
    // Clave de cada muestra: fecha y hora de pared de Madrid de su instante (igual en todas las ubicaciones)
    const claves = hs[0].time.map((seg) => {
      const p = partesMadrid(seg * 1000);
      const k = Math.round((Date.UTC(p.anio, p.mes - 1, p.dia) - d0) / DIA_MS);
      return k < 0 || k > 2 ? null : k * 24 + p.hora;
    });
    hs.forEach((h, u) => {
      if (h.time.length !== claves.length) throw errorMeteo(MSG.formato);
      claves.forEach((clave, i) => {
        if (clave === null) return;
        const nul = VARIABLES.some((v) => vacio(h[v][i]));
        const v = vacio(h.wind_speed_10m[i]) ? 0 : h.wind_speed_10m[i];
        const d = vacio(h.wind_direction_10m[i]) ? 0 : h.wind_direction_10m[i];
        let a = acum[u].get(clave);
        if (!a) acum[u].set(clave, (a = { n: 0, T: 0, ux: 0, uy: 0, p: 0, nul: false }));
        a.n++;
        a.T += vacio(h.temperature_2m[i]) ? T_DEFECTO : h.temperature_2m[i];
        a.ux += -v * Math.sin((d * Math.PI) / 180); // componente hacia el este
        a.uy += -v * Math.cos((d * Math.PI) / 180); // componente hacia el norte
        a.p += vacio(h.precipitation[i]) ? 0 : h.precipitation[i];
        a.nul ||= nul;
      });
    });
  }

  // Media sobre las muestras presentes de cada clave (un cambio de hora deja 9 u 11 en alguna hora)
  const series = acum.map((m) => {
    const claves = [...m.keys()].sort((x, y) => x - y);
    if (!claves.length) throw errorMeteo(MSG.formato);
    const val = new Map();
    for (const c of claves) {
      const a = m.get(c);
      const ux = a.ux / a.n;
      const uy = a.uy / a.n;
      const vel = Math.hypot(ux, uy);
      const desde = vel > 1e-9 ? (((Math.atan2(-ux, -uy) * 180) / Math.PI) + 360) % 360 : 0;
      val.set(c, { T: a.T / a.n, v: vel, d: desde, p: a.p / a.n, nul: a.nul });
    }
    return { claves, val };
  });

  const cacheLocal = new Map();
  const local = (h) => {
    let l = cacheLocal.get(h);
    if (!l) {
      const p = partesMadrid(h);
      l = { dia: Date.UTC(p.anio, p.mes - 1, p.dia), hora: p.hora };
      cacheLocal.set(h, l);
    }
    return l;
  };

  return crearMeteo({
    fuente: "normal", orientativo: true, puntos,
    avisos: [`Más de ${DIAS_PREVISION} días: media de los últimos ${ANIOS_NORMALES} años, orientativa`],
    valorEn(u, h, meteo) {
      const l = local(h);
      const kReal = Math.round((l.dia - diaSalida) / DIA_MS);
      const k = Math.min(Math.max(kReal, 0), 2);
      let clave = k * 24 + l.hora;
      const ser = series[u];
      if (k !== kReal) {
        meteo.avisar("fuera", "Una parte del viaje queda fuera de los tres días de normales históricas; se usa la hora más cercana.");
      }
      if (!ser.val.has(clave)) {
        meteo.avisar("fuera", `La hora ${etiquetaMadrid(h)} no está en las normales históricas; se usa la hora más cercana.`);
        let mejor = ser.claves[0];
        for (const c of ser.claves) if (Math.abs(c - clave) < Math.abs(mejor - clave)) mejor = c;
        clave = mejor;
      }
      const r = ser.val.get(clave);
      if (r.nul) meteo.avisar("nulos", AVISO_NULOS);
      return { T: r.T, v: r.v, d: r.d, p: r.p };
    },
  });
}

// --------------------------------------------------------------------------- API pública

/**
 * Meteo de UN trayecto: la fuente se elige por su hora de salida.
 *  - salida antes de la hora en curso → Error;
 *  - hasta ahora + 15 días → previsión Open-Meteo (1 petición);
 *  - más tarde → normales de los 10 años anteriores (10 peticiones, una por año).
 * Los avisos «hora fuera de la serie» y «datos vacíos» aparecen al consultar `en()`, es decir,
 * después de simular: léase `meteo.avisos` al terminar.
 */
export async function obtenerMeteo(tramos, salidaMs, { fetch = globalThis.fetch, ahoraMs = Date.now(), esperar = esperarReal } = {}) {
  if (!Number.isFinite(salidaMs)) throw errorMeteo("Falta la hora de salida.");
  if (salidaMs < Math.floor(ahoraMs / HORA_MS) * HORA_MS) throw errorMeteo(MSG.pasado);
  if (typeof fetch !== "function") throw errorMeteo(MSG.sinFetch);
  const puntos = puntosMeteo(tramos);
  const ubic = ubicaciones(puntos);
  const ctx = { fetch, esperar, peticiones: 0 };
  const meteo = salidaMs <= ahoraMs + DIAS_PREVISION * DIA_MS
    ? await previsionOpenMeteo(puntos, ubic, ctx)
    : await normalesOpenMeteo(puntos, ubic, salidaMs, ctx);
  meteo.peticiones = ctx.peticiones;
  return meteo;
}

/** Meteo fija para todo el trayecto (temperatura, viento km/h, de dónde sopla en grados, lluvia mm/h). */
export function meteoManual({ T, v = 0, d = 0, p = 0 } = {}) {
  for (const [nombre, x] of Object.entries({ T, v, d, p })) {
    if (typeof x !== "number" || !Number.isFinite(x)) throw errorMeteo(`Meteo manual: falta un valor numérico para «${nombre}».`);
  }
  const w = Object.freeze({ T, v, d, p });
  return { fuente: "manual", orientativo: false, avisos: [], en: () => w };
}
