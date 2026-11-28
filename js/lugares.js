// Lugares de la Calculadora de Consumo: sugerencias (Photon), búsqueda precisa (Nominatim),
// dirección de un punto del mapa y favoritos en localStorage. Corre en el navegador y en Node ≥ 24.
// Contrato: docs/CONTRATO.md § Lugares.
//
// USO JUSTO (obligación de la página, no de este módulo):
//  · sugerir() (Photon) se llama mientras se escribe, con una pausa de ~300 ms tras la última tecla
//    y cancelando la petición anterior (opción `signal`).
//  · buscar() y describir() (Nominatim) NUNCA se llaman mientras se escribe: solo al pulsar «Buscar»
//    o Intro (buscar) y al soltar la chincheta (describir). Nominatim prohíbe el autocompletado.
//    Aun así el módulo impone una cola interna: como mucho una petición por segundo (buscar y
//    describir comparten la misma cola), por si la página se equivoca.
//  · En el navegador, `fetch` envía solo el Referer de la página; Nominatim lo acepta. En Node
//    (grabaciones, pruebas en vivo) hay que pasar un fetch con un User-Agent propio.

import { PREFIJO, URL as SERVICIOS } from "./contrato.js";

// ---------------------------------------------------------------- constantes

/** Caja de la España peninsular (Photon: minLon,minLat,maxLon,maxLat). Deja fuera Canarias, Ceuta y Melilla. */
export const CAJA = { oeste: -9.6, sur: 35.95, este: 3.5, norte: 43.9 };
/** Baleares (Mallorca, Ibiza y Formentera caen dentro de CAJA): se descartan por coordenadas además de por el nombre de la región. */
const CAJA_BALEARES = { oeste: 1.0, sur: 38.4, este: 4.6, norte: 40.3 };

export const MIN_LETRAS = 3;
export const MAX_RESULTADOS = 5;
export const INTERVALO_NOMINATIM_MS = 1100; // 1 petición por segundo y un 10 % de margen
export const CLAVE_FAVORITOS = PREFIJO + "favoritos:v1";
export const MAX_FAVORITOS = 200;
const MAX_NOMBRE = 80;
const MAX_DETALLE = 200;
const MAX_FICHERO = 1_000_000; // bytes de texto que aceptamos al importar
const APP = "calculadora-consumo";

// ---------------------------------------------------------------- utilidades de texto

const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const letras = (s) => (String(s).match(/\p{L}/gu) ?? []).length;

/**
 * Nombres bilingües de OSM («Castellano / Euskera», «Donostia / San Sebastián»): nos quedamos con la
 * PRIMERA parte. En OSM va primero la forma oficial del municipio y la segunda es la traducción, así que la
 * primera basta para identificar el sitio, y el nombre completo alarga las filas de la lista (p. ej.
 * «Gran vía Don Diego López de Haro / On Diego Lopez Haroko kale nagusia»).
 * Solo se corta por « / » con espacios a ambos lados (la convención de OSM): «Bar/Restaurante X» o
 * «Basurto-Ospitalea/Hospital» se dejan enteros. Tampoco por « - »: «Córdoba - Catedral de Burgos» es un nombre.
 */
export function primeraParte(texto) {
  const s = String(texto ?? "").trim();
  const partes = s.split(/\s+\/\s+/);
  if (partes.length > 1 && partes.every((p) => letras(p) >= MIN_LETRAS)) return partes[0].trim();
  return s;
}

const abreviarCalle = (s) => s.replace(/^calle\s+/i, "C/ ");

const CAPITALES = new Set([
  "a coruna", "la coruna", "albacete", "alicante", "alacant", "almeria", "avila", "badajoz", "barcelona", "bilbao",
  "burgos", "caceres", "cadiz", "castellon de la plana", "castello de la plana", "ciudad real", "cordoba", "cuenca",
  "girona", "gerona", "granada", "guadalajara", "donostia", "san sebastian", "huelva", "huesca", "jaen", "leon",
  "lleida", "lerida", "logrono", "lugo", "madrid", "malaga", "murcia", "ourense", "orense", "oviedo", "palencia",
  "pamplona", "iruna", "pontevedra", "salamanca", "santander", "segovia", "sevilla", "soria", "tarragona", "teruel",
  "toledo", "valencia", "valladolid", "vitoria", "vitoria-gasteiz", "gasteiz", "zamora", "zaragoza",
]);

const PROVINCIAS = new Set([
  "a coruna", "la coruna", "coruna", "lugo", "ourense", "orense", "pontevedra", "asturias", "cantabria", "bizkaia",
  "vizcaya", "gipuzkoa", "guipuzcoa", "araba", "alava", "navarra", "nafarroa", "la rioja", "huesca", "zaragoza",
  "teruel", "lleida", "lerida", "girona", "gerona", "barcelona", "tarragona", "castellon", "castello", "valencia",
  "alicante", "alacant", "murcia", "almeria", "granada", "jaen", "malaga", "cordoba", "sevilla", "huelva", "cadiz",
  "badajoz", "caceres", "toledo", "ciudad real", "cuenca", "guadalajara", "albacete", "madrid", "segovia", "avila",
  "salamanca", "zamora", "valladolid", "palencia", "burgos", "leon", "soria",
]);

// ---------------------------------------------------------------- errores y geografía

function fallo(mensaje, servicio) {
  const e = new Error(mensaje);
  e.mensaje = mensaje;
  if (servicio) e.servicio = servicio;
  return e;
}

const finito = (x) => typeof x === "number" && Number.isFinite(x);
const dentro = (c, lat, lon) => lat >= c.sur && lat <= c.norte && lon >= c.oeste && lon <= c.este;

/** ¿Cae el punto en la España peninsular (sin Baleares, Canarias, Ceuta ni Melilla)? Comprobación por coordenadas. */
export function enEspanaPeninsular(lat, lon) {
  return finito(lat) && finito(lon) && dentro(CAJA, lat, lon) && !dentro(CAJA_BALEARES, lat, lon);
}

const REGION_EXCLUIDA = /balear|canarias|canary|ceuta|melilla/;
const ISO_EXCLUIDOS = new Set(["ES-IB", "ES-CN", "ES-CE", "ES-ML"]);

function sinTexto(texto) {
  return sinTildes(texto).replace(/\s+/g, " ");
}

// ---------------------------------------------------------------- composición de un resultado

/**
 * Arma { nombre, detalle } legibles.
 *  nombre  = nombre del sitio; si no tiene, «calle número»; si tampoco, la localidad.
 *  detalle = «calle y número · localidad», con la provincia entre paréntesis solo si la localidad
 *            no es capital de provincia (Burgos se reconoce sola; «Arcos de la Llana (Burgos)», no).
 */
function armar({ nombre, calle, numero, localidad, provincias = [], comunidad, lat, lon, fuente }) {
  nombre = primeraParte(nombre);
  calle = abreviarCalle(primeraParte(calle));
  numero = String(numero ?? "").trim();
  localidad = primeraParte(localidad);
  comunidad = primeraParte(comunidad);
  const provincia = provincias.map(primeraParte).find((p) => PROVINCIAS.has(sinTildes(p))) ?? "";
  const calleNum = calle ? (numero ? `${calle} ${numero}` : calle) : "";
  const nom = nombre || calleNum || localidad || provincia || comunidad;
  if (!nom || !finito(lat) || !finito(lon)) return null;

  const mismo = (a, b) => sinTildes(a) === sinTildes(b);
  const partes = [];
  if (calleNum && !mismo(calleNum, nom)) partes.push(calleNum);
  if (localidad && !mismo(localidad, nom)) {
    const aclaracion = CAPITALES.has(sinTildes(localidad)) ? "" : provincia || comunidad;
    partes.push(aclaracion && !mismo(aclaracion, localidad) ? `${localidad} (${aclaracion})` : localidad);
  }
  if (partes.length === 0) {
    const resto = [provincia, comunidad].find((x) => x && !mismo(x, nom));
    if (resto) partes.push(resto);
  }
  return { nombre: nom, detalle: partes.join(" · "), lat, lon, fuente };
}

function sinDuplicados(lista) {
  const vistos = new Set();
  return lista.filter((r) => {
    const clave = `${sinTildes(r.nombre)}|${r.lat.toFixed(3)}|${r.lon.toFixed(3)}`;
    if (vistos.has(clave)) return false;
    vistos.add(clave);
    return true;
  });
}

// ---------------------------------------------------------------- Photon (sugerencias mientras se escribe)

function desdePhoton(f) {
  const p = f?.properties ?? {};
  const [lon, lat] = f?.geometry?.coordinates ?? [];
  if (p.countrycode !== "ES" || !enEspanaPeninsular(lat, lon)) return null;
  if (REGION_EXCLUIDA.test(sinTexto(p.state)) || REGION_EXCLUIDA.test(sinTexto(p.county))) return null;
  return armar({
    nombre: p.name,
    calle: p.street,
    numero: p.housenumber,
    localidad: p.city ?? p.locality ?? p.district ?? p.county,
    provincias: [p.county],
    comunidad: p.state,
    lat,
    lon,
    fuente: "photon",
  });
}

function textoValido(texto) {
  const t = String(texto ?? "").trim();
  return (t.match(/[\p{L}\p{N}]/gu) ?? []).length >= MIN_LETRAS ? t : null;
}

async function pedir(url, { fetch, signal, servicio, nombreServicio }) {
  let r;
  try {
    r = await fetch(url, signal ? { signal } : undefined);
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw fallo(`No se ha podido contactar con el buscador de direcciones (${nombreServicio}). Revisa la conexión e inténtalo de nuevo.`, servicio);
  }
  if (!r.ok) {
    const msg = r.status === 429
      ? `El buscador de direcciones (${nombreServicio}) pide esperar un poco. Inténtalo de nuevo en un minuto.`
      : `El buscador de direcciones (${nombreServicio}) ha respondido con un error (${r.status}).`;
    throw fallo(msg, servicio);
  }
  try {
    return await r.json();
  } catch {
    throw fallo(`El buscador de direcciones (${nombreServicio}) ha dado una respuesta que no se entiende.`, servicio);
  }
}

/**
 * Sugerencias mientras se escribe. Opciones: fetch, sesgo { lat, lon } (prioriza lo cercano; típico:
 * la posición de origen), signal (AbortSignal para cancelar la petición anterior).
 * Menos de 3 caracteres → [] sin llamar a la red.
 */
export async function sugerir(texto, { fetch = globalThis.fetch, sesgo, signal } = {}) {
  const q = textoValido(texto);
  if (!q) return [];
  const params = new URLSearchParams({
    q,
    limit: "8",
    bbox: [CAJA.oeste, CAJA.sur, CAJA.este, CAJA.norte].join(","),
  });
  if (sesgo && finito(sesgo.lat) && finito(sesgo.lon)) {
    params.set("lat", String(sesgo.lat));
    params.set("lon", String(sesgo.lon));
    params.set("location_bias_scale", "0.3");
  }
  const datos = await pedir(`${SERVICIOS.photon}?${params}`, { fetch, signal, servicio: "photon", nombreServicio: "Photon" });
  const lista = (datos?.features ?? []).map(desdePhoton).filter(Boolean);
  return sinDuplicados(lista).slice(0, MAX_RESULTADOS);
}

// ---------------------------------------------------------------- Nominatim (búsqueda precisa y dirección de un punto)

function datosNominatim(r) {
  const a = r?.address ?? {};
  if (a.country_code !== "es") return null;
  if (ISO_EXCLUIDOS.has(a["ISO3166-2-lvl4"]) || REGION_EXCLUIDA.test(sinTexto(a.state)) || REGION_EXCLUIDA.test(sinTexto(a.province))) return null;
  return {
    calle: a.road ?? a.pedestrian ?? a.square ?? a.footway ?? a.path ?? a.cycleway,
    numero: a.house_number,
    localidad: a.city ?? a.town ?? a.village ?? a.municipality ?? a.hamlet ?? a.suburb,
    provincias: [a.province, a.county],
    comunidad: a.state,
  };
}

function desdeNominatim(r) {
  const d = datosNominatim(r);
  const lat = Number(r?.lat);
  const lon = Number(r?.lon);
  if (!d || !enEspanaPeninsular(lat, lon)) return null;
  return armar({ ...d, nombre: r.name, lat, lon, fuente: "nominatim" });
}

/**
 * Cliente de Nominatim con cola interna: como mucho una petición por intervalo (≥ 1 s), pase lo que pase
 * con quien llame. `ahora` y `dormir` son inyectables para las pruebas.
 */
export function crearNominatim({
  ahora = () => Date.now(),
  dormir = (ms) => new Promise((res) => setTimeout(res, ms)),
  intervaloMs = INTERVALO_NOMINATIM_MS,
} = {}) {
  let cola = Promise.resolve();
  let ultimo = -Infinity;

  function turno(tarea) {
    const p = cola.then(async () => {
      const espera = ultimo + intervaloMs - ahora();
      if (espera > 0) await dormir(espera);
      ultimo = ahora();
      return tarea();
    });
    cola = p.catch(() => {});
    return p;
  }

  /** Búsqueda precisa. Solo tras pulsar «Buscar» o Intro; nunca mientras se escribe. */
  async function buscar(texto, { fetch = globalThis.fetch, signal } = {}) {
    const q = textoValido(texto);
    if (!q) return [];
    const params = new URLSearchParams({
      q,
      format: "jsonv2",
      countrycodes: "es",
      "accept-language": "es",
      addressdetails: "1",
      limit: "10",
    });
    const datos = await turno(() => pedir(`${SERVICIOS.nominatim}?${params}`, { fetch, signal, servicio: "nominatim", nombreServicio: "Nominatim" }));
    const lista = (Array.isArray(datos) ? datos : []).map(desdeNominatim).filter(Boolean);
    return sinDuplicados(lista).slice(0, MAX_RESULTADOS);
  }

  /**
   * Dirección de un punto marcado en el mapa → { nombre, detalle, lat, lon, fuente } con lat/lon = el punto
   * recibido, o null si no hay dirección o cae fuera de la España peninsular (sin llamar a la red si es lo segundo).
   * Por defecto manda el punto con 5 decimales (~1 m) y pide el portal (zoom 18): la dirección es la del
   * punto marcado. Privacidad: `aproximado: true` manda 3 decimales (~100 m, como la ruta) y pide solo la
   * calle (zoom 17); como el punto se redondea, la calle puede ser la vecina (ver las pruebas). La página
   * decide cuál usa (p. ej. aproximado para «Casa»). Se llama al soltar la chincheta, no mientras se arrastra.
   */
  async function describir(lat, lon, { fetch = globalThis.fetch, signal, aproximado = false } = {}) {
    if (!enEspanaPeninsular(lat, lon)) return null;
    const dec = aproximado ? 3 : 5;
    const params = new URLSearchParams({
      lat: lat.toFixed(dec),
      lon: lon.toFixed(dec),
      format: "jsonv2",
      "accept-language": "es",
      addressdetails: "1",
      zoom: aproximado ? "17" : "18",
    });
    const url = `${SERVICIOS.nominatim.replace(/\/search$/, "/reverse")}?${params}`;
    const dato = await turno(() => pedir(url, { fetch, signal, servicio: "nominatim", nombreServicio: "Nominatim" }));
    const d = dato && !dato.error ? datosNominatim(dato) : null;
    if (!d) return null;
    const l = armar({ ...d, nombre: "Punto marcado en el mapa", lat, lon, fuente: "nominatim" });
    return l && l.detalle ? l : null;
  }

  return { buscar, describir };
}

const porDefecto = crearNominatim();
/** Búsqueda precisa de Nominatim, con la cola global del módulo. Ver `crearNominatim`. */
export const buscar = porDefecto.buscar;
/** Dirección de un punto del mapa (Nominatim reverse), con la cola global del módulo. */
export const describir = porDefecto.describir;

// ---------------------------------------------------------------- favoritos

function validarFavorito(f) {
  if (!f || typeof f !== "object") return "no tiene la forma de un lugar";
  const nombre = typeof f.nombre === "string" ? f.nombre.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!nombre) return "le falta el nombre";
  if (nombre.length > MAX_NOMBRE) return `el nombre pasa de ${MAX_NOMBRE} letras`;
  const detalle = typeof f.detalle === "string" ? f.detalle.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (f.detalle != null && typeof f.detalle !== "string") return "el detalle no es texto";
  if (detalle.length > MAX_DETALLE) return `el detalle pasa de ${MAX_DETALLE} letras`;
  if (!finito(f.lat) || !finito(f.lon)) return "las coordenadas no son números";
  if (!enEspanaPeninsular(f.lat, f.lon)) return "las coordenadas caen fuera de la España peninsular (¿latitud y longitud cambiadas?)";
  return { nombre, detalle, lat: f.lat, lon: f.lon };
}

const claveDuplicado = (f) => `${sinTildes(f.nombre)}|${f.lat.toFixed(6)}|${f.lon.toFixed(6)}`;

function idNuevo() {
  if (globalThis.crypto?.randomUUID) return "f" + globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  return "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/**
 * Favoritos en localStorage (clave `calcConsumo:favoritos:v1`). `almacen` es inyectable (por defecto
 * globalThis.localStorage, resuelto en cada llamada). Las coordenadas se guardan a precisión completa:
 * el redondeo de privacidad lo hace el módulo de ruta.
 */
export function crearFavoritos({ almacen, generarId = idNuevo, ahora = () => new Date() } = {}) {
  const guardado = () => {
    try {
      return almacen ?? globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };

  function leer() {
    try {
      const crudo = guardado()?.getItem(CLAVE_FAVORITOS);
      if (!crudo) return [];
      const d = JSON.parse(crudo);
      if (!Array.isArray(d?.favoritos)) return [];
      return d.favoritos.filter((f) => f && typeof f.id === "string" && typeof validarFavorito(f) === "object");
    } catch {
      return [];
    }
  }

  function escribir(lista) {
    const a = guardado();
    if (!a) throw fallo("Este navegador no deja guardar favoritos (almacenamiento bloqueado). Prueba fuera de la navegación privada.");
    try {
      a.setItem(CLAVE_FAVORITOS, JSON.stringify({ version: 1, favoritos: lista }));
    } catch {
      throw fallo("No se han podido guardar los favoritos: el navegador no tiene sitio o bloquea el almacenamiento.");
    }
  }

  const copia = (f) => ({ id: f.id, nombre: f.nombre, detalle: f.detalle, lat: f.lat, lon: f.lon });

  const api = {
    /** Todos los favoritos, en orden de alta. */
    listar() {
      return leer().map(copia);
    },

    /** Guarda un lugar y devuelve su id. Si ya hay uno con el mismo nombre y coordenadas, devuelve el de ese. */
    guardar({ nombre, detalle = "", lat, lon } = {}) {
      const v = validarFavorito({ nombre, detalle, lat, lon });
      if (typeof v === "string") throw fallo(`No se puede guardar el favorito: ${v}.`);
      const lista = leer();
      const igual = lista.find((f) => claveDuplicado(f) === claveDuplicado(v));
      if (igual) return igual.id;
      if (lista.length >= MAX_FAVORITOS) throw fallo(`Hay ${MAX_FAVORITOS} favoritos, el máximo. Borra alguno antes de guardar otro.`);
      const id = generarId();
      lista.push({ id, ...v, creado: ahora().toISOString() });
      escribir(lista);
      return id;
    },

    renombrar(id, nombre) {
      const lista = leer();
      const f = lista.find((x) => x.id === id);
      if (!f) throw fallo("Ese favorito ya no existe.");
      const v = validarFavorito({ ...f, nombre });
      if (typeof v === "string") throw fallo(`No se puede cambiar el nombre: ${v}.`);
      f.nombre = v.nombre;
      escribir(lista);
      return copia(f);
    },

    /** true si existía y se ha borrado. */
    borrar(id) {
      const lista = leer();
      const resto = lista.filter((x) => x.id !== id);
      if (resto.length === lista.length) return false;
      escribir(resto);
      return true;
    },

    /** Copia de seguridad en texto JSON con versión (para guardarla como fichero). */
    exportar() {
      return JSON.stringify(
        { app: APP, tipo: "favoritos", version: 1, exportado: ahora().toISOString(), favoritos: leer().map(copia) },
        null,
        2,
      );
    },

    /**
     * Añade los favoritos de un texto exportado y devuelve cuántos ha añadido. Todo o nada: si una entrada
     * es inválida, no se añade ninguna y el error dice cuál es. No duplica (mismo nombre y coordenadas).
     * Lanza Error con `mensaje` en castellano si el fichero no es de esta aplicación.
     */
    importar(texto) {
      if (typeof texto !== "string" || !texto.trim()) throw fallo("El fichero está vacío.");
      if (texto.length > MAX_FICHERO) throw fallo("El fichero es demasiado grande para ser una copia de favoritos.");
      let d;
      try {
        d = JSON.parse(texto);
      } catch {
        throw fallo("Este fichero no es una copia de favoritos de la Calculadora de Consumo (no se puede leer como JSON).");
      }
      if (!d || typeof d !== "object" || d.app !== APP || d.tipo !== "favoritos" || !Array.isArray(d.favoritos)) {
        throw fallo("Este fichero no es una copia de favoritos de la Calculadora de Consumo.");
      }
      if (d.version !== 1) {
        throw fallo("Esta copia es de otra versión de la Calculadora de Consumo y no se puede leer. Actualiza la página o usa una copia más reciente.");
      }
      const lista = leer();
      const claves = new Set(lista.map(claveDuplicado));
      const ids = new Set(lista.map((f) => f.id));
      const nuevos = [];
      d.favoritos.forEach((f, i) => {
        const v = validarFavorito(f);
        if (typeof v === "string") throw fallo(`El favorito nº ${i + 1} del fichero no es válido: ${v}. No se ha importado nada.`);
        const k = claveDuplicado(v);
        if (claves.has(k)) return;
        claves.add(k);
        let id = typeof f.id === "string" && /^[\w-]{1,40}$/.test(f.id) && !ids.has(f.id) ? f.id : generarId();
        while (ids.has(id)) id = generarId();
        ids.add(id);
        nuevos.push({ id, ...v, creado: typeof f.creado === "string" ? f.creado : ahora().toISOString() });
      });
      if (lista.length + nuevos.length > MAX_FAVORITOS) throw fallo(`La importación pasaría de ${MAX_FAVORITOS} favoritos. No se ha importado nada.`);
      if (nuevos.length) escribir([...lista, ...nuevos]);
      return nuevos.length;
    },

    /**
     * Favoritos que casan con lo escrito (sin tildes ni mayúsculas; todas las palabras, en nombre o detalle),
     * los que empiezan por el texto primero. Texto vacío → todos. Para mostrarlos antes que las sugerencias.
     */
    filtrar(texto) {
      const palabras = sinTildes(texto).split(/\s+/).filter(Boolean);
      const todos = leer().map(copia);
      if (palabras.length === 0) return todos;
      const puntuado = [];
      todos.forEach((f, orden) => {
        const nom = sinTildes(f.nombre);
        const pajar = `${nom} ${sinTildes(f.detalle)}`;
        if (!palabras.every((p) => pajar.includes(p))) return;
        const rango = nom.startsWith(palabras[0]) ? 0 : palabras.every((p) => nom.includes(p)) ? 1 : 2;
        puntuado.push({ f, rango, orden });
      });
      return puntuado.sort((a, b) => a.rango - b.rango || a.orden - b.orden).map((x) => x.f);
    },
  };
  return api;
}

/** Favoritos del navegador (localStorage). */
export const favoritos = crearFavoritos();
/** Los mismos métodos, sueltos, para quien prefiera `import { listar, guardar } from "./lugares.js"`. */
export const { listar, guardar, renombrar, borrar, exportar, importar } = favoritos;

/** Atajo: favoritos que casan con el texto (ver `filtrar`). */
export function filtrarFavoritos(texto) {
  return favoritos.filtrar(texto);
}
