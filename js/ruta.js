// Ruta de la Calculadora de Consumo: Valhalla (ruta y atributos de cada arista), Open-Meteo Elevation
// (altitud: Valhalla /height, con Open-Meteo de reserva), troceo en tramos de 250 m y caché de ruta. Forma de salida en docs/CONTRATO.md § Ruta.
// Corre igual en el navegador y en Node ≥ 24; sin dependencias.

import {
  TRAMO_M, PREFIJO, URL, DECIMALES_EXTREMOS, DECIMALES_RUTA, ZONA_EXTREMOS_M,
  coord, redondeo,
} from "./contrato.js";

export const PAUSA_VALHALLA_MS = 1100;   // Valhalla público: 1 petición por segundo como mucho
export const PAUSA_ALTITUD_MS = 250;     // entre lotes de altitud
export const LOTE_ALTITUD = 100;         // con 101 puntos Open-Meteo devuelve 400
export const LOTE_ALTURA = 5000;         // puntos por petición a Valhalla /height
export const AVISO_RESERVA = "Altitud de reserva (Open-Meteo): el servicio de altura de Valhalla no ha respondido bien; "
  + "el desnivel puede ser algo menos preciso";
export const MAX_RUTAS_CACHE = 10;
export const MAX_POR = 2;                // puntos intermedios («Pasando por») como mucho
// Límites del servidor público de Valhalla (FOSSGIS), medidos el 28-nov-2026; fuentes y tabla en docs/CONTRATO.md § Ruta.
export const MAX_RUTA_LINEA_KM = 1500;   // /route: suma de las distancias en línea recta entre los puntos (error 154)
export const MAX_EDGE_WALK_KM = 1000;    // /trace_attributes con edge_walk: distancia de la forma (error 154)
export const MAX_MAP_SNAP_KM = 200;      // /trace_attributes con map_snap: distancia de la forma (error 154)
export const MAX_FORMA_PUNTOS = 16000;   // /trace_attributes: puntos de la forma (error 153)
export const TROZO_KM = 150;             // trozos de la forma cuando no cabe entera (bajo el límite de map_snap, con holgura)
const MARGEN_MAP_SNAP = 0.95;            // map_snap de la forma entera solo si queda holgada bajo su límite (si no, por trozos)
const ESPERAS_REINTENTO = [2000, 5000, 15000];   // 5xx y fallos de red
const ESPERAS_429 = [5000, 15000, 45000];        // 429 (Open-Meteo limita por minuto)
const RADIO_TIERRA_M = 6371008.8;

// ------------------------------------------------------------------------------------------ errores

export class ErrorRuta extends Error {
  constructor(mensaje, servicio, causa) {
    super(mensaje);
    this.name = "ErrorRuta";
    this.mensaje = mensaje;   // castellano, para el usuario
    this.servicio = servicio; // "valhalla" | "altitud"
    if (causa !== undefined) this.causa = causa;
  }
}

// ------------------------------------------------------------------------------------------ geometría

export function haversineM(a, b) {
  const rad = Math.PI / 180;
  const p1 = a[0] * rad, p2 = b[0] * rad;
  const dp = p2 - p1, dl = (b[1] - a[1]) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * RADIO_TIERRA_M * Math.asin(Math.sqrt(h));
}

export function rumboGrados(a, b) {
  const rad = Math.PI / 180;
  const p1 = a[0] * rad, p2 = b[0] * rad, dl = (b[1] - a[1]) * rad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

// Polyline codificada (Google; Valhalla usa precisión 6) → [[lat, lon], ...]
export function decodificarPolyline(texto, precision = 6) {
  const factor = 10 ** precision;
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const siguiente = () => {
    let resultado = 0, desplaza = 0, b;
    do {
      if (i >= texto.length) throw new Error("polyline truncada");
      b = texto.charCodeAt(i++) - 63;
      resultado += (b & 0x1f) * 2 ** desplaza;   // sin operadores de 32 bits: aguanta valores grandes
      desplaza += 5;
    } while (b >= 0x20);
    return resultado % 2 === 1 ? -(resultado + 1) / 2 : resultado / 2;
  };
  while (i < texto.length) {
    lat += siguiente();
    lon += siguiente();
    out.push([lat / factor, lon / factor]);
  }
  return out;
}

// [[lat, lon], ...] → polyline codificada (inversa de decodificarPolyline)
export function codificarPolyline(pts, precision = 6) {
  const factor = 10 ** precision;
  let lat0 = 0, lon0 = 0, out = "";
  const numero = (v) => {
    let x = v < 0 ? -v * 2 - 1 : v * 2;
    let t = "";
    while (x >= 0x20) { t += String.fromCharCode((0x20 | (x % 32)) + 63); x = Math.floor(x / 32); }
    return t + String.fromCharCode(x + 63);
  };
  for (const [la, lo] of pts) {
    const a = Math.round(la * factor), b = Math.round(lo * factor);
    out += numero(a - lat0) + numero(b - lon0);
    lat0 = a; lon0 = b;
  }
  return out;
}

export function distanciasAcumuladas(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversineM(pts[i - 1], pts[i]));
  return cum;
}

// Nodos cada `paso` m a lo largo de la ruta (interpolación lineal en lat/lon); el último cae en el final.
export function remuestrear(pts, cum, paso = TRAMO_M) {
  const total = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(total / paso));
  const nodos = [];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const d = Math.min(i * paso, total);
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j];
    const f = seg > 0 ? (d - cum[j]) / seg : 0;
    nodos.push({
      d,
      lat: pts[j][0] + f * (pts[j + 1][0] - pts[j][0]),
      lon: pts[j][1] + f * (pts[j + 1][1] - pts[j][1]),
    });
  }
  return nodos;
}

// Media móvil centrada (~1 km) sobre la altitud de los nodos.
export function suavizar(z, ventanaM = 1000, paso = TRAMO_M) {
  const h = Math.max(1, redondeo(ventanaM / paso / 2));
  const n = z.length;
  return z.map((_, i) => {
    const a = Math.max(0, i - h), b = Math.min(n, i + h + 1);
    let s = 0;
    for (let k = a; k < b; k++) s += z[k];
    return s / (b - a);
  });
}

function mediana(v) {
  const o = [...v].sort((x, y) => x - y);
  const m = o.length >> 1;
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
}

// ------------------------------------------------------------------------------------------ atributos de Valhalla

// Límite legal en km/h, o null si es desconocido o «sin límite» (ausente, 0, 255, "unlimited", texto...)
export function limiteValido(v) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v < 255 ? v : null;
}

// Regla del contrato (CONTRATO.md § Tramo)
export function clasificar(roadClass, limite) {
  if (roadClass === "motorway" || roadClass === "trunk") return "autopista";
  if ((limite !== null && limite !== undefined && limite <= 50)
    || ["residential", "service_other", "unclassified", "living_street"].includes(roadClass)) return "urbana";
  return "nacional";
}

const RE_REF = /^(AP|[A-Z]{1,3})[- ]?\d/;

// Referencia de la vía (A-8, BI-637, N-1...) si la hay entre los nombres; si no, el primer nombre.
export function viaDeNombres(names) {
  if (!Array.isArray(names) || !names.length) return "—";
  const ref = names.find((s) => typeof s === "string" && RE_REF.test(s) && s.length <= 10);
  return String(ref ?? names[0]).replace(/;/g, "/");
}

// edges de trace_attributes + acumulada de la forma → aristas con posición en m
export function prepararAristas(edges, cum) {
  const ult = cum.length - 1;
  return edges.map((e) => ({
    a: cum[Math.min(e.begin_shape_index, ult)],
    b: cum[Math.min(e.end_shape_index, ult)],
    limite: limiteValido(e.speed_limit),
    vel: typeof e.speed === "number" && e.speed > 0 ? e.speed : null,
    roadClass: e.road_class,
    uso: e.use,
    via: viaDeNombres(e.names),
  }));
}

// Tramos de 250 m a partir de nodos, altitud por nodo (sin suavizar) y aristas.
export function construirTramos(nodos, altitudes, aristas) {
  const z = suavizar(altitudes);
  const n = nodos.length - 1;
  const ult = aristas.length - 1;

  // por tramo: arista dominante (la que más metros cubre) y velocidad estimada media (ponderada por metros)
  const info = [];
  const vmed = [];
  let e = 0;
  for (let i = 0; i < n; i++) {
    const d0 = nodos[i].d, d1 = nodos[i + 1].d;
    while (e < ult && aristas[e].b <= d0) e++;
    let mejor = null, mejorM = -1, sv = 0, mv = 0;
    for (let k = e; k <= ult && aristas[k].a < d1; k++) {
      const m = Math.min(aristas[k].b, d1) - Math.max(aristas[k].a, d0);
      if (m <= 0) continue;
      if (m > mejorM) { mejor = aristas[k]; mejorM = m; }
      if (aristas[k].vel !== null) { sv += m * aristas[k].vel; mv += m; }
    }
    info.push(mejor ?? aristas[Math.min(e, ult)]);
    vmed.push(mv > 0 ? sv / mv : null);
  }
  // mediana de 5 tramos (quita parpadeos de rampas y glorietas); solo con los datos que hay
  const vest = vmed.map((_, i) => {
    const v = vmed.slice(Math.max(0, i - 2), i + 3).filter((x) => x !== null);
    return v.length ? mediana(v) : null;
  });

  const tramos = [];
  for (let i = 0; i < n; i++) {
    const L = nodos[i + 1].d - nodos[i].d;
    const ar = info[i];
    const clase = clasificar(ar.roadClass, ar.limite);
    let dh = z[i + 1] - z[i];
    if (clase === "autopista") dh = Math.max(-0.07 * L, Math.min(0.07 * L, dh));
    const a = Math.max(0, i - 2), b = Math.min(n, i + 3);
    tramos.push({
      km0: nodos[i].d / 1000,
      L,
      dh,
      alt: (z[i] + z[i + 1]) / 2,
      rumbo: rumboGrados([nodos[a].lat, nodos[a].lon], [nodos[b].lat, nodos[b].lon]),
      clase,
      vLimite: ar.limite,
      vEstimada: vest[i],
      lat: (nodos[i].lat + nodos[i + 1].lat) / 2,
      lon: (nodos[i].lon + nodos[i + 1].lon) / 2,
      via: ar.via,
    });
  }
  return tramos;
}

// ------------------------------------------------------------------------------------------ privacidad y altitud

// La altitud se pide cada 500 m (nodos pares y el último) y los nodos intermedios se interpolan; los tramos
// siguen siendo de 250 m. Cada altitud pedida se guarda por celda de 3 decimales (~100 m) en una caché
// compartida entre trayectos, así que antes de pedir se mira qué celdas de la propia ruta ya tienen altitud
// (la vuelta de un viaje reutiliza casi todo lo de la ida) y solo se pide lo que deja huecos de más de 500 m.

export const GAP_ALTITUD_M = 2 * TRAMO_M;
export const MAX_CELDAS_ALTITUD = 20000;
export const TOLERANCIA_GAP = 1.3;
const CLAVE_ALTITUD = `${PREFIJO}altitud:v1`;

// Celda de ~100 m (3 decimales) de un punto: clave de la caché de altitud
export function celda(lat, lon) {
  return `${coord(lat, DECIMALES_EXTREMOS)},${coord(lon, DECIMALES_EXTREMOS)}`;
}

// Qué se pide para un nodo: 3 decimales si está a ≤ 2 km de origen o destino (por la ruta o en línea recta), 4 si no.
// Los puntos intermedios (`por`) cuentan como extremos: a ≤ 2 km en línea recta de cualquiera de ellos, 3 decimales.
export function peticionNodo(nd, total, origen, destino, por = []) {
  const cerca = nd.d <= ZONA_EXTREMOS_M || total - nd.d <= ZONA_EXTREMOS_M
    || haversineM([nd.lat, nd.lon], [origen.lat, origen.lon]) <= ZONA_EXTREMOS_M
    || haversineM([nd.lat, nd.lon], [destino.lat, destino.lon]) <= ZONA_EXTREMOS_M
    || por.some((q) => haversineM([nd.lat, nd.lon], [q.lat, q.lon]) <= ZONA_EXTREMOS_M);
  const dec = cerca ? DECIMALES_EXTREMOS : DECIMALES_RUTA;
  return { celda: celda(nd.lat, nd.lon), texto: `${coord(nd.lat, dec)},${coord(nd.lon, dec)}`, cerca };
}

// Celda con altitud en la caché para un punto: la suya o, si no, la vecina (de las 8) más cercana. Las dos
// calzadas de una autopista, o la ida y la vuelta por calles paralelas, caen en celdas contiguas de ~100 m,
// y el modelo de terreno de Open-Meteo tiene 90 m de resolución: una celda vecina da la misma altitud.
export function buscarCelda(lat, lon, cel) {
  const propia = celda(lat, lon);
  if (cel.has(propia)) return propia;
  const k = Math.cos((lat * Math.PI) / 180);
  let mejor = null, dm = Infinity;
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      if (!di && !dj) continue;
      const clave = celda(lat + di * 0.001, lon + dj * 0.001);
      if (!cel.has(clave)) continue;
      const [a, b] = clave.split(",").map(Number);
      const dd = (a - lat) ** 2 + ((b - lon) * k) ** 2;
      if (dd < dm) { dm = dd; mejor = clave; }
    }
  }
  return mejor;
}

// Muestras de altitud ya conocidas a lo largo de la forma: una por cada tramo contiguo de puntos de la ruta
// que cae en la misma celda con altitud en la caché (la propia o la vecina), situada en el punto medio de ese
// tramo. [{ d, z }] ordenadas por d.
export function muestrasDeCache(pts, cum, cel) {
  const claves = pts.map((p) => buscarCelda(p[0], p[1], cel));
  const out = [];
  for (let j = 0; j < pts.length;) {
    let f = j;
    while (f + 1 < pts.length && claves[f + 1] === claves[j]) f++;
    if (claves[j] !== null) out.push({ d: (cum[j] + cum[f]) / 2, z: cel.get(claves[j]) });
    j = f + 1;
  }
  return out;
}

// Índices de los nodos cuya altitud hay que pedir: los suficientes para que entre dos muestras conocidas
// (de la caché o pedidas) no pasen más de `gap` m, siempre sobre nodos pares y el último, y con muestra a
// ≤ gap/4 de cada extremo. Sin caché son los nodos pares y el último.
export function elegirNodos(nodos, muestras, gap = GAP_ALTITUD_M) {
  const n = nodos.length - 1, total = nodos[n].d, mitad = gap / 4;
  const cand = [];
  for (let i = 0; i <= n; i++) if (i % 2 === 0 || i === n) cand.push(i);
  const elegidos = [];
  let ultimo = -Infinity;
  const pedirUno = (limite) => {
    let mejor = null;
    for (const i of cand) { if (nodos[i].d <= limite + 1e-9) mejor = i; else break; }
    if (mejor === null || nodos[mejor].d <= ultimo) { ultimo = limite; return; }   // no debería ocurrir; evita un bucle
    elegidos.push(mejor);
    ultimo = nodos[mejor].d;
  };
  const hasta = (pos, tol = 1) => { while (ultimo + gap * tol < pos) pedirUno(ultimo + gap); };
  let k = 0;
  if (muestras.length && muestras[0].d <= mitad) { ultimo = muestras[0].d; k = 1; } else pedirUno(0);
  for (; k < muestras.length; k++) {
    if (muestras[k].d <= ultimo) continue;
    hasta(muestras[k].d, TOLERANCIA_GAP);   // entre muestras de la caché se tolera algo más de 500 m
    ultimo = muestras[k].d;
  }
  hasta(total);
  if (ultimo < total - mitad) pedirUno(total);
  return [...new Set(elegidos)].sort((x, y) => x - y);
}

// Qué pedir de verdad: los nodos elegidos cuya celda no tiene altitud, una petición por celda, en lotes de ≤ 100.
export function planAltitud(nodos, indices, origen, destino, cel, por = []) {
  const total = nodos[nodos.length - 1].d;
  const vistas = new Set(), pedir = [];
  for (const i of indices) {
    const p = peticionNodo(nodos[i], total, origen, destino, por);
    if (cel.has(p.celda) || vistas.has(p.celda)) continue;
    vistas.add(p.celda);
    pedir.push(p);
  }
  const lotes = [];
  for (let k = 0; k < pedir.length; k += LOTE_ALTITUD) lotes.push(pedir.slice(k, k + LOTE_ALTITUD));
  return { indices, pedir, lotes };
}

// Altitud de cada nodo por interpolación lineal (a lo largo de la ruta) entre las muestras; constante fuera de ellas.
export function interpolarAltitud(nodos, muestras) {
  const m = [...muestras].sort((x, y) => x.d - y.d);
  let j = 0;
  return nodos.map((nd) => {
    if (m.length === 1 || nd.d <= m[0].d) return m[0].z;
    if (nd.d >= m[m.length - 1].d) return m[m.length - 1].z;
    while (j < m.length - 2 && m[j + 1].d < nd.d) j++;
    const a = m[j], b = m[j + 1];
    return a.z + (b.d > a.d ? (nd.d - a.d) / (b.d - a.d) : 0) * (b.z - a.z);
  });
}

// ---- caché de altitud por celda: memoria (la más antigua primero) + localStorage `calcConsumo:altitud:v1`
const celdas = new Map();
let almacenAltitud = null;     // almacén del que ya se cargó la caché
let altitudSucia = false;      // hay celdas nuevas sin escribir

export function celdasAltitud() {
  return [...celdas.keys()];
}

function anotarCelda(clave, z) {
  if (celdas.has(clave)) return;
  celdas.set(clave, z);
  altitudSucia = true;
  while (celdas.size > MAX_CELDAS_ALTITUD) celdas.delete(celdas.keys().next().value);
}

function cargarAltitud(alm) {
  if (alm && alm !== almacenAltitud) {
    try {
      const o = JSON.parse(alm.getItem(CLAVE_ALTITUD) ?? "null");
      if (o && o.v === 1 && Array.isArray(o.c)) {
        for (const [k, z] of o.c) if (typeof k === "string" && Number.isFinite(z) && !celdas.has(k)) celdas.set(k, z);
        while (celdas.size > MAX_CELDAS_ALTITUD) celdas.delete(celdas.keys().next().value);
      }
    } catch { /* almacén ilegible: se parte de la memoria */ }
    almacenAltitud = alm;
  }
  return celdas;
}

function persistirAltitud(alm) {
  if (!alm || !altitudSucia) return;
  try {
    try {
      alm.setItem(CLAVE_ALTITUD, JSON.stringify({ v: 1, c: [...celdas] }));
    } catch {
      // cuota llena: se tira la mitad más antigua y se reintenta una vez
      const mantener = [...celdas].slice(Math.floor(celdas.size / 2));
      celdas.clear();
      for (const [k, z] of mantener) celdas.set(k, z);
      alm.setItem(CLAVE_ALTITUD, JSON.stringify({ v: 1, c: mantener }));
    }
    altitudSucia = false;
  } catch { /* sin persistencia: queda la memoria */ }
}

// Para pruebas y para sembrar la caché: [[celda, altitud], ...] (no pisa las que ya hay)
export function anotarAltitudes(pares, cache) {
  const alm = almacen(cache);
  cargarAltitud(alm);
  for (const [k, z] of pares) anotarCelda(k, z);
  persistirAltitud(alm);
}

// ------------------------------------------------------------------------------------------ red

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
let ultimaValhalla = 0;

function senalTiempo(ms) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(ms) : undefined;
}

export const MENSAJE_LIMITE_RUTA = `El servicio público de rutas no calcula trayectos tan largos: la suma de las distancias en línea recta entre origen, puntos intermedios y destino no puede pasar de ${MAX_RUTA_LINEA_KM} km. Acorta el viaje o quita algún punto intermedio.`;

const miles = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/**
 * Comprueba ANTES de llamar a Valhalla que el recorrido cabe en el límite del servidor público (1.500 km de suma en línea recta
 * entre origen, puntos intermedios y destino). Sin puntos intermedios no se llega nunca (España mide unos 1.000 km en línea recta).
 * → los km medidos; si no cabe, ErrorRuta en castellano.
 */
export function comprobarLimiteRuta(origen, por, destino) {
  const puntos = [origen, ...por, destino].map((p) => [p.lat, p.lon]);
  let m = 0;
  for (let i = 1; i < puntos.length; i++) m += haversineM(puntos[i - 1], puntos[i]);
  const km = m / 1000;
  if (km > MAX_RUTA_LINEA_KM * 0.995) {
    throw new ErrorRuta(`El servicio público de rutas no calcula trayectos tan largos: este suma unos ${miles(km)} km en línea recta entre origen, `
      + `puntos intermedios y destino, y el límite es de ${miles(MAX_RUTA_LINEA_KM)} km. Acorta el viaje o quita algún punto intermedio.`, "valhalla");
  }
  return km;
}

function mensajeValhalla(status, cuerpo) {
  const codigo = cuerpo && typeof cuerpo === "object" ? cuerpo.error_code : undefined;
  if (codigo === 171) return "No hay una carretera transitable cerca del origen o del destino. Prueba con otro punto.";
  if (codigo === 170 || codigo === 442 || codigo === 443) {
    return "No hay ruta por carretera entre esos dos puntos (¿hay un ferri o una isla por medio?).";
  }
  if (codigo === 154) return MENSAJE_LIMITE_RUTA;
  const detalle = cuerpo && typeof cuerpo === "object" && cuerpo.error ? ` (${cuerpo.error})` : "";
  return `El servicio de rutas no ha podido calcular el trayecto${detalle}.`;
}

// Una petición con ritmo (Valhalla), reintentos con espera creciente (429, 5xx, red) y errores en castellano.
async function pedir(servicio, url, init, { fetch, esperar }) {
  let ultimo = null;
  for (let intento = 0; ; intento++) {
    if (servicio === "valhalla") {
      const falta = PAUSA_VALHALLA_MS - (Date.now() - ultimaValhalla);
      if (falta > 0) await esperar(falta);
      ultimaValhalla = Date.now();
    }
    let res = null, causa = null;
    try {
      res = await fetch(url, { ...init, signal: senalTiempo(servicio === "valhalla" ? 90000 : 30000) });
    } catch (err) {
      causa = err;
    }
    if (res && res.ok) {
      try {
        return JSON.parse(await res.text());
      } catch (err) {
        causa = err;
        res = null;
      }
    }
    if (res) {
      if (res.status !== 429 && res.status < 500) {
        // error definitivo del cliente (400...): no se reintenta
        let cuerpo = null;
        try { cuerpo = JSON.parse(await res.text()); } catch { /* sin cuerpo útil */ }
        throw new ErrorRuta(
          servicio === "valhalla"
            ? mensajeValhalla(res.status, cuerpo)
            : "El servicio de altitud no ha aceptado la petición.",
          servicio, { status: res.status, cuerpo });
      }
      ultimo = { status: res.status, retryAfter: Number(res.headers?.get?.("retry-after")) };
    } else {
      ultimo = { status: 0, causa };
    }
    const tabla = ultimo.status === 429 ? ESPERAS_429 : ESPERAS_REINTENTO;
    if (intento >= tabla.length) break;
    let espera = tabla[intento];
    if (ultimo.status === 429 && ultimo.retryAfter > 0) espera = Math.min(Math.max(espera, ultimo.retryAfter * 1000), 60000);
    await esperar(espera);
  }
  const nombre = servicio === "valhalla" ? "de rutas (Valhalla)" : "de altitud (Open-Meteo)";
  const mensaje = ultimo.status === 429
    ? `El servicio ${nombre} está saturado (demasiadas peticiones). Espera un minuto y vuelve a probar.`
    : `El servicio ${nombre} no responde ahora mismo. Inténtalo de nuevo en unos minutos.`;
  throw new ErrorRuta(mensaje, servicio, ultimo);
}

async function pedirValhalla(ruta, cuerpo, ctx) {
  return pedir("valhalla", URL.valhalla + ruta,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) }, ctx);
}

const ATRIBUTOS = [
  "edge.speed_limit", "edge.speed", "edge.road_class", "edge.use", "edge.names", "edge.length",
  "edge.begin_shape_index", "edge.end_shape_index", "shape",
];

// trace_attributes de una forma con un método de casado (edge_walk | map_snap)
function pedirTraza(forma, metodo, ctx) {
  return pedirValhalla("/trace_attributes", {
    encoded_polyline: forma,
    costing: "auto",
    costing_options: { auto: { use_ferry: 0 } },
    units: "kilometers",
    shape_match: metodo,
    filters: { attributes: ATRIBUTOS, action: "include" },
  }, ctx);
}

const esFalloDeForma = (err) => err instanceof ErrorRuta && err.causa?.status === 400;
const cabe = (km, puntos, limiteKm, margen = 1) => km <= limiteKm * margen && puntos <= MAX_FORMA_PUNTOS;

// Un trozo: edge_walk (exige que la forma sea exactamente la del grafo); si da 400, map_snap la ajusta
async function trazaDeTrozo(forma, metodoDeEntrada, ctx) {
  try {
    return await pedirTraza(forma, metodoDeEntrada, ctx);
  } catch (err) {
    if (!esFalloDeForma(err) || metodoDeEntrada !== "edge_walk") throw err;
    return pedirTraza(forma, "map_snap", ctx);
  }
}

/**
 * Atributos de las aristas de una forma que no cabe entera en trace_attributes (más de 1.000 km, más de 16.000 puntos) o que edge_walk
 * no casa (típico con un punto «through»: la ruta da una vuelta a la manzana y pasa dos veces por el mismo sitio). Se piden por trozos
 * de ≤ TROZO_KM km, uno detrás de otro: edge_walk y, si un trozo no casa, map_snap de ese trozo (cabe en sus 200 km).
 * Unión sin duplicar: cada trozo, salvo el último, pierde su última arista (puede venir cortada) y el siguiente empieza donde esa arista
 * empezaba, en un nodo del grafo; las posiciones begin/end_shape_index se reindexan sobre la forma unida.
 * → { edges, shape } con la misma forma que la respuesta de trace_attributes.
 */
export async function atributosPorTrozos(pts, ctx) {
  const cum = distanciasAcumuladas(pts);
  const ultimo = pts.length - 1;
  const forma = [], edges = [];
  let inicio = pts[0], dInicio = 0, desde = Math.min(1, ultimo);
  for (let guarda = 0; guarda < 2000; guarda++) {
    let hasta = desde;
    while (hasta < ultimo && cum[hasta + 1] - dInicio <= TROZO_KM * 1000) hasta++;
    const esUltimo = hasta >= ultimo;
    const r = await trazaDeTrozo(codificarPolyline([inicio, ...pts.slice(desde, hasta + 1)]), "edge_walk", ctx);
    if (!Array.isArray(r?.edges) || !r.edges.length || typeof r.shape !== "string") {
      throw new ErrorRuta("El servicio de rutas no ha devuelto los límites de velocidad del trayecto.", "valhalla", r);
    }
    const cs = decodificarPolyline(r.shape);
    const dcs = distanciasAcumuladas(cs);
    let corte = cs.length - 1, guardadas = r.edges;
    if (!esUltimo && r.edges.length >= 2) {
      const c = r.edges[r.edges.length - 1].begin_shape_index;
      // la unión avanza: el nodo de corte queda por delante del inicio del trozo
      if (c >= 1 && c < cs.length && dInicio + dcs[c] > dInicio + 1) { corte = c; guardadas = r.edges.slice(0, -1); }
    }
    const base = forma.length ? forma.length - 1 : 0;
    forma.push(...(forma.length ? cs.slice(1, corte + 1) : cs.slice(0, corte + 1)));
    for (const e of guardadas) edges.push({ ...e, begin_shape_index: e.begin_shape_index + base, end_shape_index: e.end_shape_index + base });
    if (esUltimo) break;
    // el trozo siguiente empieza en el nodo de corte y sigue por los vértices de la forma original que quedan por delante
    dInicio += dcs[corte];
    inicio = cs[corte];
    desde = cum.findIndex((d, i) => i > 0 && d > dInicio + 0.5);
    if (desde < 0) desde = ultimo;
  }
  return { edges, shape: codificarPolyline(forma) };
}

async function pedirAtributos(formaCodificada, ctx) {
  const pts = decodificarPolyline(formaCodificada);
  const km = distanciasAcumuladas(pts)[pts.length - 1] / 1000;
  // Lo de siempre: un edge_walk de la forma entera (hasta 1.000 km y 16.000 puntos). Si el servidor aun así la rechaza (400), se sigue más abajo.
  if (cabe(km, pts.length, MAX_EDGE_WALK_KM)) {
    try {
      return await pedirTraza(formaCodificada, "edge_walk", ctx);
    } catch (err) {
      if (!esFalloDeForma(err)) throw err;
      // edge_walk no la casa. Con una forma de ≤ 200 km, map_snap la ajusta entera (como antes)
      if (cabe(km, pts.length, MAX_MAP_SNAP_KM, MARGEN_MAP_SNAP)) {
        try {
          return await pedirTraza(formaCodificada, "map_snap", ctx);
        } catch (err2) {
          if (!esFalloDeForma(err2)) throw err2;
        }
      }
    }
  }
  return atributosPorTrozos(pts, ctx);
}

// Altitud de todos los nodos de 250 m con Valhalla /height (una petición; lotes de 5.000 si hiciera falta).
// Misma privacidad que con Open-Meteo: 3 decimales a ≤ 2 km de los extremos y de los puntos intermedios, 4 en el resto, sin repetidos.
// Respuesta con otra longitud o con valores nulos o absurdos: ErrorRuta (el llamador cae a la reserva).
async function altitudesValhalla(nodos, origen, destino, ctx) {
  const total = nodos[nodos.length - 1].d;
  const textos = nodos.map((nd) => peticionNodo(nd, total, origen, destino, ctx.por).texto);
  const unicos = [...new Set(textos)];
  const alturas = new Map();
  for (let k = 0; k < unicos.length; k += LOTE_ALTURA) {
    const lote = unicos.slice(k, k + LOTE_ALTURA);
    const j = await pedirValhalla("/height", {
      shape: lote.map((t) => { const [la, lo] = t.split(","); return { lat: Number(la), lon: Number(lo) }; }),
    }, ctx);
    const h = j && j.height;
    if (!Array.isArray(h) || h.length !== lote.length) {
      throw new ErrorRuta("Valhalla ha devuelto una altura con otro número de puntos.", "valhalla", j);
    }
    if (!h.every((v) => typeof v === "number" && Number.isFinite(v) && v > -500)) {
      throw new ErrorRuta("Valhalla no tiene altura para algún punto de la ruta.", "valhalla", j);
    }
    lote.forEach((t, i) => alturas.set(t, h[i]));
  }
  return textos.map((t) => alturas.get(t));
}

// Reserva: Open-Meteo cada 500 m con caché por celda, el resto interpolado. → { z, faltan }
async function altitudesOpenMeteo(nodos, pts, cum, origen, destino, alm, ctx) {
  const cel = cargarAltitud(alm);
  const conocidas = muestrasDeCache(pts, cum, cel);
  const indices = elegirNodos(nodos, conocidas);
  const plan = planAltitud(nodos, indices, origen, destino, cel, ctx.por);
  let faltan;
  try {
    faltan = await pedirAltitudes(plan, ctx);
  } finally {
    persistirAltitud(alm);   // también si falla a mitad: lo ya obtenido no se pierde
  }
  const muestras = [...conocidas];
  for (const i of indices) {
    const zc = cel.get(celda(nodos[i].lat, nodos[i].lon));
    if (zc !== undefined) muestras.push({ d: nodos[i].d, z: zc });
  }
  if (!muestras.length) throw new ErrorRuta("El servicio de altitud no tiene datos de esta zona.", "altitud");
  return { z: interpolarAltitud(nodos, muestras), faltan };
}

// Pide los lotes del plan y anota cada altitud en la caché por celda; devuelve cuántos puntos vinieron sin dato.
async function pedirAltitudes(plan, ctx) {
  let faltan = 0;
  for (let i = 0; i < plan.lotes.length; i++) {
    if (i > 0) await ctx.esperar(PAUSA_ALTITUD_MS);
    const lote = plan.lotes[i];
    const lats = lote.map((p) => p.texto.split(",")[0]).join(",");
    const lons = lote.map((p) => p.texto.split(",")[1]).join(",");
    const j = await pedir("altitud", `${URL.altitud}?latitude=${lats}&longitude=${lons}`, { method: "GET" }, ctx);
    const el = j && j.elevation;
    if (!Array.isArray(el) || el.length !== lote.length) {
      throw new ErrorRuta("El servicio de altitud ha devuelto una respuesta inesperada.", "altitud", j);
    }
    lote.forEach((p, k) => {
      if (Number.isFinite(el[k])) anotarCelda(p.celda, el[k]); else faltan++;
    });
  }
  return faltan;
}

// ------------------------------------------------------------------------------------------ caché

const memoria = new Map();   // clave → resultado (la más antigua primero)
let ultimoT = 0;
const ahora = () => (ultimoT = Math.max(Date.now(), ultimoT + 1));   // estrictamente creciente: sin empates al podar

export function vaciarCacheMemoria() {
  memoria.clear();
  celdas.clear();
  almacenAltitud = null;
  altitudSucia = false;
}

// Con puntos intermedios la clave los incluye, en orden: otros puntos, otra ruta. Sin ellos es la de siempre.
export function claveRuta(origen, destino, por = []) {
  const c = (p) => `${coord(p.lat, DECIMALES_EXTREMOS)},${coord(p.lon, DECIMALES_EXTREMOS)}`;
  return [origen, ...por, destino].map(c).join(">");
}

function almacen(cache) {
  if (cache === null || cache === false) return null;
  if (cache) return cache;
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;   // acceso denegado (ventana privada, datos bloqueados...)
  }
}

const r = (x, n) => Math.round(x * 10 ** n) / 10 ** n;

// Forma compacta para localStorage: arrays con decimales de sobra para el cálculo
function serializar(res) {
  const vias = [...new Set(res.tramos.map((t) => t.via))];
  const clases = ["autopista", "nacional", "urbana"];
  return JSON.stringify({
    v: 1, t: ahora(), km: res.km, sinLimiteKm: res.sinLimiteKm, avisos: res.avisos, vias,
    puntos: res.puntos.map(([a, b]) => [r(a, 5), r(b, 5)]),
    tramos: res.tramos.map((t) => [r(t.km0, 3), r(t.L, 2), r(t.dh, 3), r(t.alt, 2), r(t.rumbo, 2),
      clases.indexOf(t.clase), t.vLimite, t.vEstimada === null ? null : r(t.vEstimada, 1),
      r(t.lat, 5), r(t.lon, 5), vias.indexOf(t.via)]),
  });
}

function deserializar(texto) {
  const o = JSON.parse(texto);
  if (o.v !== 1) return null;
  const clases = ["autopista", "nacional", "urbana"];
  return {
    tramos: o.tramos.map(([km0, L, dh, alt, rumbo, c, vLimite, vEstimada, lat, lon, v]) => (
      { km0, L, dh, alt, rumbo, clase: clases[c], vLimite, vEstimada, lat, lon, via: o.vias[v] })),
    km: o.km, puntos: o.puntos, sinLimiteKm: o.sinLimiteKm, avisos: o.avisos,
  };
}

function leerCache(clave, alm) {
  if (memoria.has(clave)) return structuredClone(memoria.get(clave));
  if (!alm) return null;
  try {
    const t = alm.getItem(`${PREFIJO}ruta:${clave}`);
    const res = t ? deserializar(t) : null;
    if (res) memoria.set(clave, res);
    return res ? structuredClone(res) : null;
  } catch {
    return null;
  }
}

function claves(alm) {
  const out = [];
  for (let i = 0; i < alm.length; i++) {
    const k = alm.key(i);
    if (k && k.startsWith(`${PREFIJO}ruta:`)) out.push(k);
  }
  return out;
}

function guardarCache(clave, res, alm) {
  memoria.set(clave, structuredClone(res));
  while (memoria.size > MAX_RUTAS_CACHE) memoria.delete(memoria.keys().next().value);
  if (!alm) return;
  const instante = (k) => { try { return JSON.parse(alm.getItem(k)).t ?? 0; } catch { return 0; } };
  const podar = (hueco) => {
    const ks = claves(alm).filter((k) => k !== `${PREFIJO}ruta:${clave}`).sort((a, b) => instante(a) - instante(b));
    while (ks.length > hueco) alm.removeItem(ks.shift());
    return ks;
  };
  try {
    podar(MAX_RUTAS_CACHE - 1);
    const texto = serializar(res);
    try {
      alm.setItem(`${PREFIJO}ruta:${clave}`, texto);
    } catch {
      // cuota llena: se tira la ruta más antigua y se reintenta una vez
      podar(0);
      alm.setItem(`${PREFIJO}ruta:${clave}`, texto);
    }
  } catch {
    /* sin persistencia: queda la memoria */
  }
}

// ------------------------------------------------------------------------------------------ API

const CODIGOS_SIN_RUTA = new Set([170, 171, 442, 443]);   // sin ruta o sin carretera cerca (el 154, ruta demasiado larga, no es culpa de un punto: mensajeValhalla)

function nombresPor(por, indices) {
  const n = indices.map((i) => `«${por[i].nombre || `punto intermedio ${i + 1}`}»`);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} y ${n.at(-1)}` : n[0];
}

// Valhalla no dice qué punto de la lista falla (solo «no hay camino»): con un punto intermedio se nombra ese; con dos se
// prueba la ruta sin el segundo (una petición más) para señalar el primero o el segundo.
async function errorPorPunto(err, origen, destino, por, cuerpoBase, ctx) {
  const codigo = err.causa?.cuerpo?.error_code;
  if (!(err instanceof ErrorRuta) || err.servicio !== "valhalla" || !CODIGOS_SIN_RUTA.has(codigo)) return err;
  let culpables = por.map((_, i) => i);
  if (por.length === 2) {
    try {
      await pedirValhalla("/route", cuerpoBase([origen, { lat: por[0].lat, lon: por[0].lon, type: "through" }, destino]), ctx);
      culpables = [1];
    } catch (e) {
      if (e instanceof ErrorRuta && CODIGOS_SIN_RUTA.has(e.causa?.cuerpo?.error_code)) culpables = [0];
    }
  }
  const quien = nombresPor(por, culpables);
  const nuevo = new ErrorRuta(
    culpables.length > 1
      ? `No hay ruta por carretera que pase por ${quien} (o es demasiado larga). Prueba con otros puntos o quita alguno.`
      : `No hay ruta por carretera que pase por ${quien} (o es demasiado larga). Prueba con otro punto o quítalo.`,
    "valhalla", err.causa);
  nuevo.punto = culpables.length === 1 ? culpables[0] : null;
  return nuevo;
}

/**
 * Ruta por carretera entre dos puntos, troceada en tramos de 250 m con altitud, límites y clase de vía.
 * origen/destino: { lat, lon } sin redondear (el módulo redondea según «Privacidad» del contrato).
 * opciones: fetch (inyectable), cache (tipo Storage; por defecto localStorage si existe; null = sin persistencia),
 *           esperar (ms → Promise, inyectable para las pruebas),
 *           por: hasta 2 puntos intermedios [{ lat, lon, nombre? }] por los que pasa la ruta, en orden, sin parar
 *           (`through` de Valhalla). Con la misma privacidad que origen y destino.
 */
export async function obtenerTrayecto(origen, destino, { fetch = globalThis.fetch, cache, esperar = dormir, por = [] } = {}) {
  for (const [nombre, p] of [["origen", origen], ["destino", destino]]) {
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) {
      throw new ErrorRuta(`Falta el ${nombre} o sus coordenadas no son válidas.`, "valhalla");
    }
  }
  if (!Array.isArray(por)) por = [];
  if (por.length > MAX_POR) throw new ErrorRuta(`Como mucho ${MAX_POR} puntos intermedios.`, "valhalla");
  por.forEach((p, i) => {
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) {
      throw new ErrorRuta(`El punto intermedio ${i + 1} no tiene coordenadas válidas.`, "valhalla");
    }
  });
  comprobarLimiteRuta(origen, por, destino);   // antes de llamar: el límite del servidor, en castellano
  const alm = almacen(cache);
  const clave = claveRuta(origen, destino, por);
  const guardada = leerCache(clave, alm);
  if (guardada) return guardada;

  const ctx = { fetch, esperar, por };
  const loc = (p) => ({ lat: Number(coord(p.lat, DECIMALES_EXTREMOS)), lon: Number(coord(p.lon, DECIMALES_EXTREMOS)) });

  // 1. ruta
  const cuerpoRuta = (puntos) => ({
    locations: puntos,
    costing: "auto",
    costing_options: { auto: { use_ferry: 0 } },
    units: "kilometers",
  });
  const locaciones = [loc(origen), ...por.map((p) => ({ ...loc(p), type: "through" })), loc(destino)];
  let ruta;
  try {
    ruta = await pedirValhalla("/route", cuerpoRuta(locaciones), ctx);
  } catch (err) {
    if (!por.length) throw err;
    throw await errorPorPunto(err, loc(origen),
      loc(destino), por.map((p) => ({ ...loc(p), nombre: p.nombre })), cuerpoRuta, ctx);
  }
  // un punto «through» no parte la ruta en tramos: una sola etapa (si Valhalla diera más, se usaría media ruta)
  if (ruta?.trip?.legs?.length > 1) {
    throw new ErrorRuta("El servicio de rutas ha devuelto la ruta en varias etapas y no se puede usar.", "valhalla", ruta);
  }
  const leg = ruta?.trip?.legs?.[0];
  if (!leg || typeof leg.shape !== "string") {
    throw new ErrorRuta("El servicio de rutas ha devuelto una respuesta inesperada.", "valhalla", ruta);
  }
  if (ruta.trip.summary?.has_ferry) {
    throw new ErrorRuta("La ruta más razonable necesita un ferri y la calculadora solo admite rutas por carretera.", "valhalla");
  }

  // 2. atributos de cada arista (la forma de la respuesta es la que indexan las aristas)
  const atr = await pedirAtributos(leg.shape, ctx);
  if (!Array.isArray(atr?.edges) || !atr.edges.length) {
    throw new ErrorRuta("El servicio de rutas no ha devuelto los límites de velocidad del trayecto.", "valhalla", atr);
  }
  const pts = decodificarPolyline(typeof atr.shape === "string" ? atr.shape : leg.shape);
  const cum = distanciasAcumuladas(pts);
  const total = cum[cum.length - 1];
  if (!(total > 1)) throw new ErrorRuta("El origen y el destino son el mismo punto.", "valhalla");

  // 3. altitud: Valhalla /height con todos los nodos de 250 m; si falla, Open-Meteo (cada 500 m, caché por celda)
  const nodos = remuestrear(pts, cum);
  const avisos = [];
  let z, faltan = 0;
  try {
    z = await altitudesValhalla(nodos, origen, destino, ctx);
  } catch (err) {
    if (!(err instanceof ErrorRuta)) throw err;
    ({ z, faltan } = await altitudesOpenMeteo(nodos, pts, cum, origen, destino, alm, ctx));
    avisos.push(AVISO_RESERVA);
  }

  // 4. tramos
  const tramos = construirTramos(nodos, z, prepararAristas(atr.edges, cum));
  const sinLimiteKm = tramos.reduce((s, t) => s + (t.vLimite === null ? t.L : 0), 0) / 1000;
  if (Math.round(sinLimiteKm) >= 1) {
    avisos.push(`${Math.round(sinLimiteKm)} km sin límite de velocidad conocido: se usa el habitual de cada tipo de vía`);
  }
  if (faltan > 0) {
    avisos.push(`${faltan} puntos sin dato de altitud: se ha interpolado con los puntos vecinos`);
  }

  const resultado = { tramos, km: total / 1000, puntos: pts, sinLimiteKm, avisos };
  guardarCache(clave, resultado, alm);
  return structuredClone(resultado);
}
