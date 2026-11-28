// Elegir coche en la ficha «Mi coche» (decisión del usuario, 28-nov): Marca → Modelo → Versión → Año, con selectores encadenados de un listado cerrado de eléctricos de
// batería matriculados en España desde 2020 (datos/vehiculos_es.json, que genera tools/matriculaciones.mjs desde los microdatos de matriculaciones de la DGT).
// Funciones puras, sin DOM ni red: la página (app.js) las usa con sus campos. Ver docs/CONTRATO.md § Mi coche.
import { factorDeConsumo, ajusteDeFactorViejo, AJUSTE_DEFECTO } from "./coche.js";
import { numeroCorto } from "./vista.js";

/** Atribución obligatoria de los datos de la lista (DGT) y de la batería y carga aproximadas (Open EV Data, MIT): el pie de la página. */
export const ATRIBUCION_DGT = "Vehículos matriculados: DGT (microdatos de matriculaciones)";
export const ATRIBUCION_OPEN_EV = "Open EV Data (github.com/KilowattApp/open-ev-data), MIT";

/** Minúsculas, sin acentos y con los espacios normalizados: la clave con la que se comparan dos textos de marca, modelo o versión. */
export const normalizar = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** Marca + modelo + versión normalizados (sin el año): cuándo dos entradas de tools/coches.mjs (Open EV Data) son el mismo coche. */
export const claveCoche = (c) => [c.marca, c.modelo, c.version].map(normalizar).join("|");

const slug = (s) => normalizar(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** El id de un grupo de la lista: marca, modelo, kW, autonomía y consumo («toyota-c-hr-167-605-134»). No se guarda en el JSON: sale de sus campos. */
export const idGrupo = (g) => `${slug(g.marca)}-${slug(g.modelo)}-${g.kw}-${g.km ?? "x"}-${g.wh ?? "x"}`;

// Tracción: «4x4» para AWD o doble motor, «4x2» para delantera o trasera; si no se sabe, null (no se adivina).
const RE_4X4 = /(?:^|[^a-z0-9])(?:awd|4wd|4x4|4matic\+?|quattro|xdrive|4motion|e-?4orce|dual motor)(?![a-z0-9])/;
const RE_4X2 = /(?:^|[^a-z0-9])(?:rwd|fwd|2wd|4x2|[se]drive\d*)(?![a-z0-9])/;
/** La tracción que dice un texto («Long Range AWD» → «4x4», «Long Range 2WD» → «4x2», «IX1 EDRIVE20» → «4x2»); null si no dice ninguna o dice las dos. */
export function traccionDeTexto(texto) {
  const t = normalizar(texto);
  const a = RE_4X4.test(t), b = RE_4X2.test(t);
  if (a === b) return null;
  return a ? "4x4" : "4x2";
}

/** Etiqueta técnica de un grupo: «4x4 · 250 kW · 510 km» (sin tracción si no se sabe; sin autonomía si falta). */
export function etiquetaTecnica(g) {
  const km = g.km == null ? null : g.kmMax != null && g.kmMax !== g.km ? `${numeroCorto(g.km)}–${numeroCorto(g.kmMax)} km` : `${numeroCorto(g.km)} km`;
  return [g.traccion, g.kwRango ? null : `${numeroCorto(g.kw)} kW`, km].filter(Boolean).join(" · ");
}

/**
 * Los años de venta de una versión, para la etiqueta del selector: «2021–2023»; «2021» si es uno solo; «desde 2026» si el último año con datos es `anioFinal`
 * (el año de `datosHasta` del JSON: sigue a la venta). Vacío si no hay años.
 */
export function textoAnios(anios, anioFinal = null) {
  if (!Array.isArray(anios) || !anios.length) return "";
  const primero = Math.min(...anios), ultimo = Math.max(...anios);
  if (anioFinal != null && ultimo >= anioFinal) return `desde ${primero}`;
  return primero === ultimo ? String(primero) : `${primero}–${ultimo}`;
}

/**
 * Índice del listado cerrado (`vehiculos` de datos/vehiculos_es.json). Todo se compara sin mayúsculas ni acentos; lo que se ofrece al usuario es la grafía del fichero.
 * `anioFinal`: el último año con datos (el de `datosHasta`), para el «desde AAAA» de las versiones; `idsFusionados`: id viejo → id nuevo de los grupos que la herramienta juntó
 * (una ficha guardada con un id viejo sigue valiendo; si el id es también el de un grupo vivo, manda el vivo).
 * → { marcas(), modelos(marca), anios(marca, modelo), versiones(marca, modelo, anio?), grupo(id), buscar(marca, modelo, id) }
 */
export function indexarVehiculos(vehiculos, { anioFinal = null, idsFusionados = {} } = {}) {
  const marcas = new Map();
  const porId = new Map();
  for (const v of Array.isArray(vehiculos) ? vehiculos : []) {
    if (!v?.marca || !v?.modelo || !Number.isFinite(v.kw) || !Array.isArray(v.anios) || !v.anios.length) continue;
    const g = { ...v, id: idGrupo(v) };
    if (porId.has(g.id)) continue; // un id repetido no se ofrece dos veces (el informe de la herramienta lo avisa)
    porId.set(g.id, g);
    const km = normalizar(g.marca), kmo = normalizar(g.modelo);
    if (!marcas.has(km)) marcas.set(km, { nombre: g.marca, modelos: new Map() });
    const m = marcas.get(km);
    if (!m.modelos.has(kmo)) m.modelos.set(kmo, { nombre: g.modelo, grupos: [] });
    m.modelos.get(kmo).grupos.push(g);
  }
  const ordenar = (a, b) => a.localeCompare(b, "es", { sensitivity: "base", numeric: true });
  const modelosDe = (marca) => marcas.get(normalizar(marca))?.modelos;
  return {
    /** Marcas, en orden alfabético. */
    marcas: () => [...marcas.values()].map((m) => m.nombre).sort(ordenar),
    /** Modelos de una marca (vacío si no se conoce). */
    modelos: (marca) => [...(modelosDe(marca)?.values() ?? [])].map((m) => m.nombre).sort(ordenar),
    /** Los años de matriculación de un modelo (la unión de los de sus versiones), del más reciente al más antiguo. */
    anios(marca, modelo) {
      const m = modelosDe(marca)?.get(normalizar(modelo));
      return m ? [...new Set(m.grupos.flatMap((g) => g.anios))].sort((a, b) => b - a) : [];
    },
    /**
     * Versiones de un modelo: [{ id, etiqueta, etiquetaAnios, grupo }]. `etiqueta` es lo que se guarda en la ficha; `etiquetaAnios` es lo que se ve en el selector, con los años de
     * venta detrás («· 2021–2023», «· desde 2026»). Con `anio`, solo las versiones con matriculaciones ese año. Con nombre comercial propio, ese nombre («Electric 250 · 77 kWh · 4x2»); si no, la etiqueta técnica
     * («4x4 · 250 kW · 510 km»). Dos del mismo modelo con la misma etiqueta se distinguen por el consumo WLTP («· 138 Wh/km»), y si aun así coinciden, por las matriculaciones.
     */
    versiones(marca, modelo, anio = null) {
      const m = modelosDe(marca)?.get(normalizar(modelo));
      if (!m) return [];
      const base = m.grupos.filter((g) => anio == null || g.anios.includes(Number(anio))).map((g) => ({ id: g.id, grupo: g, etiqueta: g.version ?? etiquetaTecnica(g) }));
      const cuenta = (campo) => base.reduce((c, x) => c.set(x.etiqueta, (c.get(x.etiqueta) ?? 0) + 1), new Map());
      let c = cuenta();
      for (const x of base) if (c.get(x.etiqueta) > 1) x.etiqueta += ` · ${x.grupo.wh != null ? `${numeroCorto(x.grupo.wh)} Wh/km` : "consumo sin dato"}`;
      c = cuenta();
      for (const x of base) if (c.get(x.etiqueta) > 1) x.etiqueta += ` · ${numeroCorto(x.grupo.n)} matric.`;
      for (const x of base) x.etiquetaAnios = [x.etiqueta, textoAnios(x.grupo.anios, anioFinal)].filter(Boolean).join(" · ");
      return base.sort((a, b) => a.grupo.kw - b.grupo.kw || (a.grupo.km ?? 0) - (b.grupo.km ?? 0) || (a.grupo.wh ?? 0) - (b.grupo.wh ?? 0) || ordenar(a.etiqueta, b.etiqueta));
    },
    /** El grupo con ese id (vivo, o viejo de un grupo juntado), o null. */
    grupo: (id) => porId.get(id) ?? porId.get(idsFusionados?.[id]) ?? null,
    /** El grupo de ese modelo con ese id, o null (el id tiene que ser de esa marca y ese modelo). */
    buscar(marca, modelo, id) {
      const g = porId.get(id) ?? porId.get(idsFusionados?.[id]);
      return g && normalizar(g.marca) === normalizar(marca) && normalizar(g.modelo) === normalizar(modelo) ? g : null;
    },
  };
}

/**
 * Lo que rellena un grupo en la ficha: { bateriaKwh, cargaMaxKw (null = sin dato: el usuario la escribe), factor (null = sin consumo), version, texto }.
 * `texto` dice de dónde sale cada cosa: dato propio, factor de la DGT, aproximado de Open EV Data o «escríbela tú».
 */
export function datosDeGrupo(g) {
  const factor = factorDeConsumo(g.wh);
  const bateriaKwh = Number.isFinite(g.bateriaKwh) ? g.bateriaKwh : null;
  const cargaMaxKw = Number.isFinite(g.cargaMaxKw) ? g.cargaMaxKw : null;
  const partes = [];
  const delFactor = factor != null ? `Factor ${numeroCorto(factor)} por el consumo WLTP ${g.fuenteWltp ? "del fabricante" : "de la DGT"} (${numeroCorto(g.wh)} Wh/km).` : "Factor sin dato: escríbelo tú.";
  if (g.origen === "propio") {
    partes.push(`Datos propios revisados${g.fecha ? ` (${g.fecha})` : ""}: batería ${numeroCorto(bateriaKwh)} kWh${cargaMaxKw != null ? ` y carga ${numeroCorto(cargaMaxKw)} kW` : ""}.`);
    if (cargaMaxKw == null) partes.push("Potencia de carga sin dato: escríbela tú.");
  } else if (bateriaKwh != null) {
    partes.push(`Batería ${numeroCorto(bateriaKwh)} kWh${cargaMaxKw != null ? ` y carga ${numeroCorto(cargaMaxKw)} kW` : ""} aproximadas, de Open EV Data: compruébalas.`);
    if (cargaMaxKw == null) partes.push("Potencia de carga sin dato: escríbela tú.");
  } else {
    partes.push("Batería y potencia de carga sin dato: escríbelas tú.");
  }
  partes.push(delFactor);
  return { bateriaKwh, cargaMaxKw, factor, version: g.version ?? etiquetaTecnica(g), texto: partes.join(" ") };
}

/** Los acabados que admite un grupo (lista cerrada de datos/coches_propios.json: p. ej. ["Advance"]); [] si no tiene (el campo no se ofrece). */
export const acabadosDeGrupo = (g) => (Array.isArray(g?.acabados) ? g.acabados.filter((a) => typeof a === "string" && a.trim()) : []);
/** El acabado si sigue en la lista de ese grupo; si no (ficha de antes, acabado retirado, grupo sin acabados), "" = «Sin indicar». */
export const acabadoVigente = (g, acabado) => (typeof acabado === "string" && acabadosDeGrupo(g).includes(acabado) ? acabado : "");

/**
 * El grupo del listado al que corresponde una ficha, o null: la ficha tiene que llevar el `id` de un grupo que sigue en el listado y que coincide con su marca y su modelo.
 * Las fichas de antes (texto libre, sin `id`), las de un grupo que ya no está (el listado se regenera) y la ausencia de listado no valen: hay que volver a elegir el coche.
 */
export function grupoDeFicha(indice, coche) {
  return indice && coche?.id ? indice.buscar(coche.marca, coche.modelo, coche.id) : null;
}

/**
 * La ficha guardada con el factor de consumo de la lista (el del coche, que ahora es de solo lectura: el consumo WLTP del grupo ÷ 134). Una ficha de antes (`v` distinto de 2) guardaba
 * un factor escrito a mano: su ajuste es ese factor ÷ el del coche redondeado a un valor de la lista (×1 si no sale uno); una ficha nueva (`v: 2`) conserva su ajuste.
 * `guardada` es lo que había en el almacén. Sin factor en el grupo, la ficha queda como está.
 */
export function conFactorDeLista(coche, guardada, grupo) {
  const factor = datosDeGrupo(grupo).factor;
  if (factor == null) return coche;
  const { ajuste: _viejo, ...resto } = coche;
  const ajuste = guardada?.v === 2 ? (coche.ajuste ?? AJUSTE_DEFECTO) : ajusteDeFactorViejo(guardada?.factor, factor);
  return { ...resto, factor, ...(ajuste !== AJUSTE_DEFECTO ? { ajuste } : {}) };
}
