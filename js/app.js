// La página: formulario, selectores de lugar con mapa, favoritos, estados de carga y fallo, y el resultado.
// El cálculo está en calculo.js y los textos en vista.js; aquí solo hay DOM.
// Privacidad: Photon solo mientras se escribe (con pausa y cancelación), Nominatim solo con «Buscar» o Intro y con
// «Ver su dirección»; marcar o arrastrar la chincheta no llama a ningún buscador.
import { PREFIJO } from "./contrato.js";
import { parametros, CRUCERO_SIN_MARGEN } from "./motor.js";
import { instanteMadrid, partesMadrid } from "./meteo.js";
import { calcularViaje } from "./calculo.js";
import { sugerir, buscar, describir, favoritos, filtrarFavoritos } from "./lugares.js";
import { crearMapa, mostrarRuta } from "./mapa.js";
import { MAX_POR } from "./ruta.js";
import { guardadoDeFormulario, leerGuardado, puntosPorDelFormulario } from "./formulario.js";
import { graficoSvg } from "./grafico.js";
import {
  textosTrayecto, tablaDetalle, definicionVeredicto, lineaPeso, leerNumero, numero, NOMBRE_TRAYECTO,
} from "./vista.js";

const CLAVE_FORMULARIO = `${PREFIJO}formulario:v1`;
const PAUSA_SUGERENCIAS_MS = 300;
const TIEMPO_MANUAL = { T: 10, v: 0, d: 0, p: 0 };

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const red = (url, init) => fetch(url, init);

/** Crea un elemento: h("div", { class, on<evento>, ...atributos }, ...hijos). Los textos nunca se interpretan como HTML. */
function h(etiqueta, props = {}, ...hijos) {
  const e = document.createElement(etiqueta);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  const anadir = (x) => {
    if (x === false || x === null || x === undefined) return;
    if (Array.isArray(x)) x.forEach(anadir);
    else e.append(x);
  };
  hijos.forEach(anadir);
  return e;
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------------ almacenamiento

function leerAlmacen(clave) {
  try {
    const t = globalThis.localStorage?.getItem(clave);
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
}
function escribirAlmacen(clave, valor) {
  try {
    globalThis.localStorage?.setItem(clave, JSON.stringify(valor));
  } catch { /* sin almacenamiento: la página funciona igual */ }
}

// ------------------------------------------------------------------------------------------------ selector de lugar

const letras = (t) => (String(t).match(/\p{L}|\p{N}/gu) ?? []).length;

// `corta`: cómo se nombra para los lectores de pantalla («origen»); `marca`: texto del marcador del mapa (puntos intermedios).
function crearLugar({ clave, etiqueta, corta = etiqueta.toLowerCase(), ejemplo, nombreDelMapa, sesgo, alCambiar, marca }) {
  const id = `lugar-${clave}`;
  let marcaActual = marca;
  let lugar = null;          // { nombre, detalle, lat, lon, origen: "busqueda" | "favorito" | "mapa" }
  let textoElegido = "";
  let mapa = null;
  let guardado = false;      // el punto actual ya es un favorito
  let claveFav = "";         // para no pisar lo que el usuario teclea en «Nombre del favorito»
  let pausa = null;
  let abortar = null;
  let opciones = [];
  let activo = -1;
  let turno = 0;             // las respuestas de una búsqueda antigua se descartan

  const input = h("input", {
    id, type: "text", role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": `${id}-lista`,
    "aria-describedby": `${id}-ayuda ${id}-estado`, autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    placeholder: ejemplo, enterkeyhint: "search",
  });
  const lista = h("ul", { id: `${id}-lista`, class: "lista-sugerencias", role: "listbox", "aria-label": `Sugerencias de ${corta}`, hidden: true });
  const botonBuscar = h("button", { type: "button", class: "boton", onclick: () => buscarPrecisa() }, "Buscar");
  const ayuda = h("p", { id: `${id}-ayuda`, class: "ayuda" },
    "Escribe un favorito, un sitio o una dirección de España. También puedes marcar el punto en el mapa sin escribir la dirección: así no se envía a ningún buscador, salvo que pidas ver su dirección.");
  const estado = h("p", { id: `${id}-estado`, class: "lugar-estado", role: "status" });
  const elegido = h("p", { class: "lugar-elegido", hidden: true });
  const botonMapa = h("button", { type: "button", class: "boton", onclick: () => alternarMapa() }, "Marcar en el mapa");
  const botonDireccion = h("button", { type: "button", class: "boton", hidden: true, onclick: () => verDireccion() }, "Ver su dirección");
  const caja = h("div", { class: "mapa-caja", role: "group", "aria-label": `Mapa del ${corta}` });
  const notaMapa = h("p", { class: "ayuda" }, "Pulsa en el mapa para marcar el punto, o arrastra la chincheta para afinar (portal, garaje, aparcamiento).");
  const bloqueMapa = h("div", { class: "lugar-mapa", hidden: true }, notaMapa, caja);
  const nombreFav = h("input", { id: `${id}-nombre-fav`, type: "text", placeholder: "Un nombre tuyo", maxlength: "80" });
  const botonFav = h("button", { type: "button", class: "boton", onclick: () => guardarFavorito() }, "Guardar como favorito");
  const bloqueFav = h("div", { class: "lugar-fav", hidden: true },
    h("div", { class: "campo" }, h("label", { for: `${id}-nombre-fav` }, "Nombre del favorito"), nombreFav), botonFav);

  const rotulo = h("label", { for: id }, etiqueta);
  const raiz = h("div", { class: "lugar" },
    rotulo,
    h("div", { class: "lugar-fila" }, h("div", { class: "combo" }, input, lista), botonBuscar),
    ayuda, estado, elegido,
    h("div", { class: "lugar-acciones" }, botonMapa, botonDireccion),
    bloqueMapa, bloqueFav);

  // ---- estado visible
  function decir(texto, error = false) {
    estado.textContent = texto ?? "";
    estado.classList.toggle("error", Boolean(error));
  }

  function refrescar() {
    elegido.hidden = !lugar;
    elegido.replaceChildren();
    if (lugar) {
      elegido.append(`✓ ${lugar.nombre}`);
      if (lugar.detalle) elegido.append(h("small", {}, lugar.detalle));
      else if (lugar.origen === "mapa") elegido.append(h("small", {}, `${lugar.lat.toFixed(5)}, ${lugar.lon.toFixed(5)}`));
    }
    botonDireccion.hidden = !(lugar && lugar.origen === "mapa" && !lugar.detalle);
    bloqueFav.hidden = !lugar || lugar.origen === "favorito" || guardado;
    botonMapa.textContent = bloqueMapa.hidden ? (lugar ? "Ver y ajustar en el mapa" : "Marcar en el mapa") : "Ocultar el mapa";
    const k = lugar ? `${lugar.lat},${lugar.lon},${lugar.nombre}` : "";
    if (k !== claveFav) {
      claveFav = k;
      nombreFav.value = lugar && lugar.origen !== "mapa" ? lugar.nombre : "";
    }
  }

  // ---- lista de sugerencias
  function abrirLista(abierta) {
    lista.hidden = !abierta;
    input.setAttribute("aria-expanded", String(abierta));
    if (!abierta) { input.removeAttribute("aria-activedescendant"); activo = -1; }
  }

  function marcarActivo(i) {
    activo = i;
    [...lista.querySelectorAll('[role="option"]')].forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
    if (i >= 0) {
      const li = $(`#${id}-op${i}`, lista);
      input.setAttribute("aria-activedescendant", `${id}-op${i}`);
      li?.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function pintar({ favs = [], res = [], cabRes = "Sugerencias mientras escribes", pista = false, vacio = "" }) {
    lista.replaceChildren();
    opciones = [];
    const cab = (t) => lista.append(h("li", { class: "cab", role: "presentation" }, t));
    const opcion = (l, esFav) => {
      const i = opciones.length;
      opciones.push({ l, esFav });
      lista.append(h("li", { id: `${id}-op${i}`, role: "option", "aria-selected": "false", onclick: () => elegir(l, esFav ? "favorito" : "busqueda") },
        h("span", { class: "nombre" }, `${esFav ? "★ " : ""}${l.nombre}`),
        l.detalle ? h("span", { class: "detalle" }, l.detalle) : null));
    };
    if (favs.length) { cab("Tus favoritos"); favs.forEach((f) => opcion(f, true)); }
    if (res.length) { cab(cabRes); res.forEach((r) => opcion(r, false)); }
    if (vacio) lista.append(h("li", { class: "pista", role: "presentation" }, vacio));
    if (pista) lista.append(h("li", { class: "pista", role: "presentation" }, "¿No está? Pulsa «Buscar» o Intro para una búsqueda más precisa."));
    abrirLista(lista.children.length > 0);
    marcarActivo(-1);
  }

  function alEscribir() {
    clearTimeout(pausa);
    abortar?.abort();
    const texto = input.value.trim();
    const favs = filtrarFavoritos(texto);
    const hay = letras(texto) >= 3;
    pintar({ favs, pista: hay });
    if (!hay) { decir(""); return; }
    const mio = ++turno;
    pausa = setTimeout(async () => {
      abortar = new AbortController();
      try {
        const res = await sugerir(texto, { fetch: red, sesgo: sesgo?.(), signal: abortar.signal });
        if (mio !== turno) return;
        decir("");
        pintar({ favs, res, pista: true, vacio: res.length ? "" : "Sin sugerencias en la España peninsular." });
      } catch (e) {
        if (e?.name === "AbortError" || mio !== turno) return;
        decir(e.mensaje ?? "No se han podido cargar las sugerencias.", true);
      }
    }, PAUSA_SUGERENCIAS_MS);
  }

  async function buscarPrecisa() {
    const texto = input.value.trim();
    if (letras(texto) < 3) { decir("Escribe al menos tres letras para buscar.", true); return; }
    clearTimeout(pausa);
    abortar?.abort();
    const mio = ++turno;
    decir("Buscando…");
    botonBuscar.disabled = true;
    try {
      const res = await buscar(texto, { fetch: red });
      if (mio !== turno) return;
      decir(res.length ? "" : "Sin resultados en la España peninsular. Prueba con otra forma de escribirlo o marca el punto en el mapa.");
      pintar({ favs: filtrarFavoritos(texto), res, cabRes: "Resultados de la búsqueda" });
    } catch (e) {
      if (mio === turno) decir(e.mensaje ?? "No se ha podido buscar.", true);
    } finally {
      botonBuscar.disabled = false;
      if (!lugar) input.focus(); // el clic en «Buscar» le quitó el foco: se devuelve al campo
    }
  }

  // ---- elegir y limpiar
  function elegir(l, origen) {
    turno++;
    clearTimeout(pausa);
    abortar?.abort();
    lugar = { nombre: l.nombre, detalle: l.detalle ?? "", lat: l.lat, lon: l.lon, origen };
    guardado = origen === "favorito";
    textoElegido = lugar.nombre;
    input.value = textoElegido;
    abrirLista(false);
    decir("");
    mostrarMapa();
    mapa.poner(l.lat, l.lon, { zoom: 16 });
    refrescar();
    alCambiar();
  }

  function limpiarElegido() {
    lugar = null;
    guardado = false;
    textoElegido = "";
    mapa?.quitar();
    refrescar();
    alCambiar();
  }

  // ---- mapa
  function mostrarMapa() {
    bloqueMapa.hidden = false;
    const nuevo = !mapa;
    if (nuevo) mapa = crearMapa(caja, { alMover: moverChincheta, marca: marcaActual });
    requestAnimationFrame(() => mapa.mapa.invalidateSize());
    // mapa recién creado (p. ej. un punto restaurado del formulario guardado): cerca del punto, no en toda la península
    if (lugar) mapa.poner(lugar.lat, lugar.lon, { zoom: nuevo || lugar.origen !== "mapa" ? 16 : mapa.mapa.getZoom() });
    refrescar();
  }
  function alternarMapa() {
    if (bloqueMapa.hidden) mostrarMapa();
    else { bloqueMapa.hidden = true; refrescar(); }
  }
  // Marcar o arrastrar: no se llama a ningún buscador
  function moverChincheta({ lat, lon }) {
    lugar = { nombre: nombreDelMapa, detalle: "", lat, lon, origen: "mapa" };
    guardado = false;
    textoElegido = lugar.nombre;
    input.value = textoElegido;
    abrirLista(false);
    decir("");
    refrescar();
    alCambiar();
  }

  async function verDireccion() {
    if (!lugar || lugar.origen !== "mapa") return;
    const { lat, lon } = lugar;
    decir("Buscando la dirección de ese punto…");
    botonDireccion.disabled = true;
    try {
      const d = await describir(lat, lon, { fetch: red });
      if (!lugar || lugar.lat !== lat || lugar.lon !== lon) return;
      if (d) { lugar.detalle = d.detalle; decir(""); } else decir("No hay una dirección conocida para ese punto.");
      refrescar();
      alCambiar();
    } catch (e) {
      decir(e.mensaje ?? "No se ha podido buscar la dirección.", true);
    } finally {
      botonDireccion.disabled = false;
    }
  }

  function guardarFavorito() {
    if (!lugar) return;
    const nombre = nombreFav.value.trim();
    if (!nombre) { decir("Ponle un nombre al favorito.", true); nombreFav.focus(); return; }
    try {
      favoritos.guardar({ nombre, detalle: lugar.detalle, lat: lugar.lat, lon: lugar.lon });
    } catch (e) {
      decir(e.mensaje ?? "No se ha podido guardar el favorito.", true);
      return;
    }
    lugar.nombre = nombre;
    textoElegido = nombre;
    input.value = nombre;
    guardado = true;
    refrescar();
    decir(`★ Guardado como favorito: ${nombre}.`);
    alCambiar();
    document.dispatchEvent(new CustomEvent("favoritos-cambiados"));
  }

  // ---- teclado y foco
  nombreFav.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); guardarFavorito(); } // Intro aquí guarda el favorito, no envía el formulario
  });
  input.addEventListener("input", () => {
    if (lugar && input.value !== textoElegido) limpiarElegido();
    alEscribir();
  });
  input.addEventListener("focus", () => {
    if (!lugar && !input.value.trim()) {
      const favs = filtrarFavoritos("");
      if (favs.length) pintar({ favs });
    }
  });
  input.addEventListener("blur", () => setTimeout(() => abrirLista(false), 150));
  lista.addEventListener("mousedown", (e) => e.preventDefault()); // que pulsar una opción no quite el foco antes de elegir
  input.addEventListener("keydown", (e) => {
    const abierta = !lista.hidden;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!abierta) alEscribir();
      else if (opciones.length) marcarActivo(Math.min(opciones.length - 1, activo + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (abierta && opciones.length) marcarActivo(Math.max(0, activo - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (abierta && activo >= 0) elegir(opciones[activo].l, opciones[activo].esFav ? "favorito" : "busqueda");
      else buscarPrecisa();
    } else if (e.key === "Escape" && abierta) {
      e.preventDefault();
      abrirLista(false);
    }
  });

  refrescar();
  return {
    raiz, input,
    obtener: () => lugar,
    restaurar(l) {
      if (!l) return;
      lugar = { nombre: l.nombre, detalle: l.detalle ?? "", lat: l.lat, lon: l.lon, origen: l.origen ?? "busqueda" };
      guardado = lugar.origen === "favorito";
      textoElegido = lugar.nombre;
      input.value = textoElegido;
      refrescar();
    },
    // Cambia el rótulo y el número del marcador (al quitar el primero de dos puntos, el segundo pasa a ser el 1)
    rotular(nuevaEtiqueta, nuevaCorta, nuevaMarca) {
      rotulo.textContent = nuevaEtiqueta;
      lista.setAttribute("aria-label", `Sugerencias de ${nuevaCorta}`);
      caja.setAttribute("aria-label", `Mapa del ${nuevaCorta}`);
      marcaActual = nuevaMarca;
      mapa?.marcar(nuevaMarca);
    },
    destruir() { clearTimeout(pausa); abortar?.abort(); mapa?.destruir(); mapa = null; },
    marcarError(texto) { input.setAttribute("aria-invalid", "true"); decir(texto, true); },
    quitarError() { input.removeAttribute("aria-invalid"); },
  };
}

// ------------------------------------------------------------------------------------------------ fechas y números

function fechaMadrid(ms) {
  const p = partesMadrid(ms);
  return `${p.anio}-${String(p.mes).padStart(2, "0")}-${String(p.dia).padStart(2, "0")}`;
}
const hoy = () => fechaMadrid(Date.now());

function sumarDias(fecha, dias) {
  const [a, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}


// ------------------------------------------------------------------------------------------------ resultado

function leyenda() {
  const rayita = (color, dash) => `<svg width="24" height="8" aria-hidden="true"><line x1="0" y1="4" x2="24" y2="4" stroke="${color}" stroke-width="3"${dash ? ` stroke-dasharray="${dash}"` : ""}/></svg>`;
  const ul = h("ul", { class: "leyenda" });
  ul.innerHTML = `<li>${rayita("#1D4ED8")}Tiempo previsto</li>`
    + `<li>${rayita("#C2410C", "5 3")}Con más frío y viento (−5 °C, +10 km/h de cara)</li>`
    + `<li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" fill="#E4E4DE"/></svg>Altitud</li>`;
  return ul;
}

function tarjeta(t, minimo) {
  const x = textosTrayecto(t, { minimo });
  return h("article", { class: `trayecto v-${x.veredicto}`, "aria-label": x.titulo },
    h("h3", { class: "t-titulo" }, x.titulo),
    h("p", { class: "t-distancia" }, x.distanciaTiempo),
    x.reparto ? h("p", { class: "t-reparto" }, x.reparto) : null,
    h("p", { class: "pastilla" }, x.etiqueta),
    h("p", { class: "t-principal" }, x.principal),
    x.secundaria ? h("p", { class: "t-secundaria" }, x.secundaria) : null,
    x.hueco ? h("p", { class: "t-hueco" }, x.hueco) : null,
    x.explicacion ? h("p", { class: "t-explicacion" }, x.explicacion) : null,
    x.palancas.length ? [
      h("p", { class: "t-palancas-titulo" }, "Para llegar con más margen"),
      h("ul", { class: "t-palancas" }, x.palancas.map((p) => h("li", {}, p))),
    ] : null,
    x.veredicto !== "sin_carga" ? h("div", { class: "t-plan" },
      h("button", { type: "button", class: "boton-oscuro", disabled: true }, "Planificar la carga"),
      h("small", {}, "(parte 2, próximamente)")) : null,
    h("p", { class: "t-fuente" }, x.fuente));
}

function listaAvisos(viaje) {
  const varios = viaje.trayectos.length > 1;
  const filas = [];
  for (const t of viaje.trayectos) for (const a of t.avisos) filas.push(varios ? `${NOMBRE_TRAYECTO[t.id]}: ${a}` : a);
  for (const a of viaje.avisos) filas.push(a);
  if (!filas.length) return null;
  return h("section", { class: "avisos", "aria-labelledby": "titulo-avisos" },
    h("h3", { id: "titulo-avisos" }, "Avisos"), h("ul", {}, filas.map((f) => h("li", {}, f))));
}

function tablaHtml(viaje) {
  const tabla = tablaDetalle(viaje.trayectos, { minimo: viaje.entrada.minimo });
  return h("section", { class: "detalle", "aria-labelledby": "titulo-detalle" },
    h("h3", { id: "titulo-detalle" }, "Detalle"),
    h("div", { class: "tabla-caja" },
      h("table", {},
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, h("span", { class: "solo-lectores" }, "Dato")), tabla.columnas.map((c) => h("th", { scope: "col" }, c)))),
        h("tbody", {}, tabla.filas.map((f) => h("tr", {}, h("th", { scope: "row" }, f.etiqueta), f.celdas.map((c, i) => h("td", { class: c.alerta ? "alerta" : "", "data-etiqueta": tabla.columnas[i] }, c.texto))))))),
    h("div", { class: "definicion" }, definicionVeredicto().map((p) => h("p", {}, p))));
}

// ------------------------------------------------------------------------------------------------ aplicación

async function iniciar() {
  const formulario = $("#formulario");
  const btnCalcular = $("#btn-calcular");
  const cajaErrores = $("#errores");
  const seccionResultado = $("#resultado");
  const progreso = $("#progreso");
  const contenido = $("#contenido-resultado");
  let P = null;
  let ultimaEntrada = null;
  let viajeActual = null;
  let observador = null;
  let mapaResultado = null;   // mapa de la ruta de la ida (solo si pasa por puntos intermedios)

  // ---- lugares
  let guardarPendiente = null;
  const programarGuardado = () => {
    clearTimeout(guardarPendiente);
    guardarPendiente = setTimeout(guardarFormulario, 400);
  };
  const origen = crearLugar({
    clave: "origen", etiqueta: "Origen", ejemplo: "Un favorito, un sitio o una dirección", nombreDelMapa: "Origen en el mapa",
    alCambiar: () => { origen.quitarError(); programarGuardado(); },
  });
  const destino = crearLugar({
    clave: "destino", etiqueta: "Destino", ejemplo: "Un favorito, un sitio o una dirección", nombreDelMapa: "Destino en el mapa",
    sesgo: () => { const o = origen.obtener(); return o ? { lat: o.lat, lon: o.lon } : undefined; },
    alCambiar: () => { destino.quitarError(); programarGuardado(); },
  });
  $("#slot-origen").replaceWith(origen.raiz);
  $("#slot-destino").replaceWith(destino.raiz);

  // ---- puntos intermedios («Pasando por»): hasta MAX_POR, solo en la ida, con «Solo ida» y con «Ida y vuelta»
  const contenedorPor = $("#intermedios");
  const filaPor = $(".fila-por");
  const btnPor = $("#anadir-intermedio");
  const camposPor = [];   // [{ lugar, caja }] en el orden de la ruta
  let contadorPor = 0;

  function rotularPor() {
    camposPor.forEach((c, i) => {
      const n = i + 1;
      const rotulo = camposPor.length > 1 ? `Pasando por ${n} (solo en la ida)` : "Pasando por (solo en la ida)";
      c.lugar.rotular(rotulo, `punto intermedio ${n}`, String(n));
      c.quitar.setAttribute("aria-label", `Quitar el punto intermedio ${n}`);
    });
    filaPor.hidden = camposPor.length >= MAX_POR;
  }

  function anadirPor(restaurado = null) {
    if (camposPor.length >= MAX_POR) return null;
    const lugar = crearLugar({
      clave: `por${++contadorPor}`, etiqueta: "Pasando por (solo en la ida)", corta: "punto intermedio", marca: "1",
      ejemplo: "Un favorito, un sitio o una dirección", nombreDelMapa: "Punto intermedio en el mapa",
      sesgo: () => { const o = origen.obtener(); return o ? { lat: o.lat, lon: o.lon } : undefined; },
      alCambiar: () => { lugar.quitarError(); programarGuardado(); },
    });
    const quitar = h("button", { type: "button", class: "enlace-boton peligro quitar-por", onclick: () => quitarPor(campo) }, "× Quitar");
    const caja = h("div", { class: "intermedio" }, lugar.raiz, quitar);
    const campo = { lugar, caja, quitar };
    camposPor.push(campo);
    contenedorPor.append(caja);
    if (restaurado) lugar.restaurar(restaurado);
    rotularPor();
    return campo;
  }

  function quitarPor(campo) {
    const i = camposPor.indexOf(campo);
    if (i < 0) return;
    campo.lugar.destruir();
    campo.caja.remove();
    camposPor.splice(i, 1);
    rotularPor();
    guardarFormulario();
    btnPor.focus();
  }

  btnPor.addEventListener("click", () => {
    const campo = anadirPor();
    campo?.lugar.input.focus();
    guardarFormulario();
  });

  // ---- parámetros del coche
  try {
    const r = await fetch("datos/vehiculo.json");
    if (!r.ok) throw new Error(String(r.status));
    P = parametros(await r.json());
  } catch {
    mostrarErrores(["No se han podido cargar los datos del coche (datos/vehiculo.json). Recarga la página."]);
    btnCalcular.disabled = true;
  }

  // ---- formulario: valores por defecto y guardado
  const campos = ["bateria", "modo", "crucero", "ocupantes", "equipaje", "minimo", "factor", "salida-fecha", "salida-hora", "vuelta-fecha", "vuelta-hora"];
  // «modo» es un grupo de radios: su valor es el del marcado
  const val = (id) => (id === "modo" ? formulario.querySelector('input[name="modo"]:checked')?.value ?? "normal" : $(`#${id}`).value);
  const poner = (id, v) => {
    if (id === "modo") { const r = $(`#modo-${v}`); if (r) r.checked = true; } else $(`#${id}`).value = v;
  };

  const minFecha = hoy();
  for (const id of ["salida-fecha", "vuelta-fecha"]) $(`#${id}`).min = minFecha;
  poner("salida-fecha", sumarDias(minFecha, 1));
  poner("salida-hora", "08:00");
  poner("vuelta-fecha", sumarDias(minFecha, 1));
  poner("vuelta-hora", "17:00");

  function actualizarTrayecto() {
    const conVuelta = $("#tr-idavuelta").checked;
    $("#grupo-vuelta").hidden = !conVuelta;
  }

  function guardarFormulario() {
    escribirAlmacen(CLAVE_FORMULARIO, guardadoDeFormulario({
      origen: origen.obtener(), destino: destino.obtener(),
      por: camposPor.map((c) => c.lugar.obtener()),
      idaYVuelta: $("#tr-idavuelta").checked,
      valores: Object.fromEntries(campos.map((id) => [id, val(id)])),
    }));
  }

  function restaurarFormulario() {
    const g = leerGuardado(leerAlmacen(CLAVE_FORMULARIO), { campos, minFecha });
    if (!g) return;
    if (g.origen) origen.restaurar(g.origen);
    if (g.destino) destino.restaurar(g.destino);
    for (const l of g.por) anadirPor(l);
    $("#tr-idavuelta").checked = g.idaYVuelta;
    $("#tr-ida").checked = !g.idaYVuelta;
    // una fecha ya pasada no se restaura (lo filtra leerGuardado): se queda la de mañana
    for (const [id, valor] of Object.entries(g.valores)) poner(id, valor);
    if (val("vuelta-fecha") < val("salida-fecha")) poner("vuelta-fecha", val("salida-fecha"));
  }
  restaurarFormulario();
  actualizarTrayecto();

  // El campo de crucero solo con «Personalizado»; el aviso, cuando el ajuste supera el límite (Rápido, o crucero por encima de 120)
  function actualizarModo() {
    const modo = val("modo");
    $("#campo-crucero").hidden = modo !== "personalizado";
    const crucero = leerNumero(val("crucero"));
    $("#aviso-rapido").hidden = !(modo === "rapido" || (modo === "personalizado" && crucero > CRUCERO_SIN_MARGEN));
  }
  actualizarModo();

  function actualizarPeso() {
    const o = leerNumero(val("ocupantes"));
    const e = leerNumero(val("equipaje"));
    const linea = $("#linea-peso");
    if (!P || o === null || e === null || Number.isNaN(o) || Number.isNaN(e) || o < 0 || e < 0 || !Number.isInteger(o)) {
      linea.textContent = "";
      return;
    }
    const total = P.masa_vacio + P.peso_ocupante * o + e;
    const sobra = total > P.masa_maxima;
    linea.textContent = sobra
      ? `Con ese peso (${numero(total)} kg) se supera la masa máxima autorizada del coche (${numero(P.masa_maxima)} kg).`
      : lineaPeso(total, P.peso_ocupante);
    linea.classList.toggle("error", sobra);
  }
  actualizarPeso();

  formulario.addEventListener("input", () => { programarGuardado(); actualizarModo(); });
  formulario.addEventListener("change", () => { actualizarModo(); guardarFormulario(); });
  for (const id of ["ocupantes", "equipaje"]) $(`#${id}`).addEventListener("input", actualizarPeso);
  for (const r of formulario.querySelectorAll('input[name="trayecto"]')) r.addEventListener("change", () => { actualizarTrayecto(); guardarFormulario(); });

  // ---- errores del formulario y estados
  function mostrarErrores(lista, foco) {
    cajaErrores.hidden = false;
    cajaErrores.replaceChildren(lista.length === 1 ? h("p", {}, lista[0]) : h("ul", {}, lista.map((t) => h("li", {}, t))));
    if (foco) foco.focus(); else cajaErrores.focus();
  }
  function ocultarErrores() {
    cajaErrores.hidden = true;
    cajaErrores.replaceChildren();
    for (const el of formulario.querySelectorAll('[aria-invalid="true"]')) el.removeAttribute("aria-invalid");
  }

  function marcar(id) { $(`#${id}`).setAttribute("aria-invalid", "true"); }

  function leerEntrada() {
    const errores = [];
    let primero = null;
    const falla = (texto, el) => { errores.push(texto); if (!primero && el) primero = el; };

    const o = origen.obtener();
    const d = destino.obtener();
    if (!o) { falla("Elige el origen de la lista de sugerencias o márcalo en el mapa.", origen.input); origen.input.setAttribute("aria-invalid", "true"); }
    if (!d) { falla("Elige el destino de la lista de sugerencias o márcalo en el mapa.", destino.input); destino.input.setAttribute("aria-invalid", "true"); }

    const { por, errores: porVacios } = puntosPorDelFormulario(camposPor.map((c) => c.lugar.obtener()));
    for (const i of porVacios) {
      falla(`Elige el punto intermedio ${i + 1} de la lista de sugerencias o márcalo en el mapa, o quítalo con «× Quitar».`, camposPor[i].lugar.input);
      camposPor[i].lugar.input.setAttribute("aria-invalid", "true");
    }

    const idaYVuelta = $("#tr-idavuelta").checked;
    const fechaHora = (idF, idH, nombre) => {
      if (!val(idF) || !val(idH)) { marcar(val(idF) ? idH : idF); falla(`Pon la fecha y la hora de ${nombre}.`, $(`#${val(idF) ? idH : idF}`)); return null; }
      return instanteMadrid(`${val(idF)}T${val(idH)}`);
    };
    const salidaMs = fechaHora("salida-fecha", "salida-hora", "salida");
    const vueltaMs = idaYVuelta ? fechaHora("vuelta-fecha", "vuelta-hora", "la vuelta") : null;

    const numero = (id, nombre, { vacio } = {}) => {
      const x = leerNumero(val(id));
      if (x === null && vacio !== undefined) return vacio;
      if (x === null || Number.isNaN(x)) { marcar(id); falla(`${nombre}: pon un número.`, $(`#${id}`)); return null; }
      return x;
    };
    const entrada = {
      origen: o, destino: d, por, idaYVuelta, salidaMs, vueltaMs,
      soc0: numero("bateria", "Batería al salir"),
      modo: val("modo"),
      crucero: val("modo") === "personalizado" ? numero("crucero", "Velocidad de crucero") : null,
      ocupantes: numero("ocupantes", "Ocupantes", { vacio: 0 }),
      equipajeKg: numero("equipaje", "Equipaje", { vacio: 0 }),
      minimo: numero("minimo", "Llegar con al menos", { vacio: 0 }),
      factorConsumo: numero("factor", "Factor de consumo", { vacio: 1 }),
    };
    return { entrada, errores, primero };
  }

  // ---- progreso
  function iniciarProgreso() {
    progreso.hidden = false;
    progreso.replaceChildren(h("p", {}, "Calculando…"), h("ol", {}));
  }
  function alProgreso({ texto }) {
    const ol = $("ol", progreso);
    if (!ol) return;
    const previo = ol.lastElementChild;
    if (previo) { previo.classList.remove("activo"); previo.classList.add("hecho"); }
    ol.append(h("li", { class: "activo" }, texto));
  }
  function terminarProgreso() {
    progreso.hidden = true;
    progreso.replaceChildren();
  }
  function ocupado(si) {
    btnCalcular.disabled = si;
    btnCalcular.textContent = si ? "Calculando…" : "Calcular";
    seccionResultado.setAttribute("aria-busy", String(si));
  }

  // ---- gráfico
  function dibujarGrafico() {
    const caja = $("#grafico-caja");
    if (!caja || !viajeActual) return;
    const ancho = Math.floor(caja.clientWidth) || 360;
    if (caja.dataset.ancho === String(ancho)) return;
    caja.dataset.ancho = String(ancho);
    caja.innerHTML = graficoSvg(viajeActual.trayectos, { ancho, minimo: viajeActual.entrada.minimo });
  }

  function soltarMapaResultado() {
    try { mapaResultado?.destruir(); } catch { /* ya no está */ }
    mapaResultado = null;
  }

  // Ruta de la ida con sus puntos: A (origen), 1 y 2 (pasando por) y B (destino)
  function mapaDeLaIda(ida) {
    if (!ida?.por?.length) return null;
    const marcas = [
      { lat: ida.de.lat, lon: ida.de.lon, texto: "A", titulo: ida.de.nombre },
      ...ida.por.map((p, i) => ({ lat: p.lat, lon: p.lon, texto: String(i + 1), titulo: p.nombre })),
      { lat: ida.a.lat, lon: ida.a.lon, texto: "B", titulo: ida.a.nombre },
    ];
    const caja = h("div", { id: "mapa-ruta-caja", class: "mapa-caja", role: "group", "aria-label": "Mapa de la ruta de ida" });
    return {
      marcas, caja,
      elemento: h("figure", { class: "mapa-ruta" },
        h("figcaption", {}, h("h3", {}, "Ruta de la ida"),
          h("p", { class: "ayuda" }, marcas.map((m) => `${m.texto} ${m.titulo}`).join(" · "))),
        caja),
    };
  }

  function pintarResultado(viaje) {
    viajeActual = viaje;
    observador?.disconnect();
    soltarMapaResultado();
    const minimo = viaje.entrada.minimo;
    const mapaIda = mapaDeLaIda(viaje.trayectos[0]);
    // replaceChildren convierte null y undefined en texto («null»): lo que no hay (avisos, mapa) se quita antes
    contenido.replaceChildren(...[
      h("div", { class: "tarjetas" }, viaje.trayectos.map((t) => tarjeta(t, minimo))),
      listaAvisos(viaje),
      mapaIda?.elemento,
      h("figure", { class: "grafico" },
        h("figcaption", {}, h("h3", {}, "Batería a lo largo del viaje"), leyenda()),
        h("div", { id: "grafico-caja", class: "grafico-svg" })),
      tablaHtml(viaje),
    ].filter(Boolean));
    if (mapaIda) {
      try {
        mapaResultado = crearMapa(mapaIda.caja);
        mostrarRuta(mapaResultado, viaje.trayectos[0].puntos, { marcadores: mapaIda.marcas });
        requestAnimationFrame(() => mapaResultado?.mapa.invalidateSize());
      } catch (e) {
        console.error(e);   // sin mapa la página sigue funcionando: la ruta y las cifras no dependen de él
        mapaIda.caja.replaceChildren(h("p", { class: "ayuda" }, "No se ha podido dibujar el mapa."));
      }
    }
    dibujarGrafico();
    const caja = $("#grafico-caja");
    if (typeof ResizeObserver !== "undefined") {
      observador = new ResizeObserver(() => dibujarGrafico());
      observador.observe(caja);
    }
  }

  function pintarError(e) {
    viajeActual = null;
    soltarMapaResultado();
    const botones = [h("button", { type: "button", class: "boton", onclick: () => ejecutar(ultimaEntrada) }, "Reintentar")];
    const soloMeteo = e.servicio === "meteo";
    if (soloMeteo) {
      botones.push(h("button", { type: "button", class: "boton", onclick: () => ejecutar({ ...ultimaEntrada, meteoManual: TIEMPO_MANUAL }) },
        "Calcular con 10 °C sin viento"));
    }
    const nombres = { valhalla: "el servicio de rutas", altitud: "el servicio de altitud", meteo: "el servicio del tiempo" };
    contenido.replaceChildren(h("section", { class: "error-servicio", role: "alert" },
      h("h3", {}, `No se ha podido calcular: falla ${nombres[e.servicio] ?? "un servicio"}`),
      h("p", {}, e.mensaje ?? "Algo ha fallado. Inténtalo de nuevo."),
      soloMeteo ? h("p", { class: "ayuda" }, "Con «10 °C sin viento» el cálculo sale sin previsión: sirve de orientación, no de previsión del día.") : null,
      h("div", { class: "botones" }, botones)));
  }

  async function ejecutar(entrada) {
    ultimaEntrada = entrada;
    ocultarErrores();
    ocupado(true);
    soltarMapaResultado();
    contenido.replaceChildren();
    iniciarProgreso();
    try {
      const viaje = await calcularViaje(entrada, { P, alProgreso });
      terminarProgreso();
      pintarResultado(viaje);
      seccionResultado.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (e) {
      terminarProgreso();
      if (e?.servicio === "entrada") mostrarErrores([e.mensaje]);
      else pintarError(e ?? {});
    } finally {
      ocupado(false);
    }
  }

  formulario.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!P || btnCalcular.disabled) return;
    ocultarErrores();
    const { entrada, errores, primero } = leerEntrada();
    if (errores.length) { mostrarErrores(errores, null); primero?.focus?.(); return; }
    guardarFormulario();
    ejecutar(entrada);
  });

  // ---- favoritos
  const dialogo = $("#dlg-favoritos");
  const listaFav = $("#lista-favoritos");
  const estadoFav = $("#estado-favoritos");
  let borrando = null;
  function decirFav(texto, error = false) { estadoFav.textContent = texto; estadoFav.classList.toggle("error", error); }

  function pintarFavoritos() {
    const todos = favoritos.listar();
    $("#sin-favoritos").hidden = todos.length > 0;
    listaFav.replaceChildren(...todos.map((f) => {
      const li = h("li", {});
      const texto = h("div", { class: "fav-texto" }, h("span", { class: "fav-nombre" }, `★ ${f.nombre}`), f.detalle ? h("span", { class: "fav-detalle" }, f.detalle) : null);
      const botones = h("div", { class: "fav-botones" },
        h("button", { type: "button", class: "enlace-boton", onclick: () => renombrar(li, f) }, "Renombrar"),
        h("button", { type: "button", class: "enlace-boton peligro", onclick: (ev) => borrar(ev.currentTarget, f) }, borrando === f.id ? "Confirmar borrado" : "Borrar"));
      li.append(texto, botones);
      return li;
    }));
  }
  function renombrar(li, f) {
    const campo = h("input", { type: "text", value: f.nombre, maxlength: "80", "aria-label": `Nuevo nombre de ${f.nombre}` });
    const guardar = () => {
      try {
        favoritos.renombrar(f.id, campo.value);
        decirFav("Nombre cambiado.");
        pintarFavoritos();
      } catch (e) { decirFav(e.mensaje ?? "No se ha podido cambiar el nombre.", true); }
    };
    campo.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); guardar(); } if (ev.key === "Escape") pintarFavoritos(); });
    li.replaceChildren(h("div", { class: "renombrar" }, campo,
      h("button", { type: "button", class: "boton", onclick: guardar }, "Guardar"),
      h("button", { type: "button", class: "boton", onclick: pintarFavoritos }, "Cancelar")));
    campo.focus();
    campo.select();
  }
  function borrar(boton, f) {
    if (borrando !== f.id) {
      borrando = f.id;
      pintarFavoritos();
      decirFav(`Pulsa «Confirmar borrado» para borrar «${f.nombre}».`);
      setTimeout(() => { if (borrando === f.id) { borrando = null; pintarFavoritos(); decirFav(""); } }, 5000);
      return;
    }
    borrando = null;
    favoritos.borrar(f.id);
    decirFav(`«${f.nombre}» borrado.`);
    pintarFavoritos();
  }

  $("#abrir-favoritos").addEventListener("click", () => { decirFav(""); borrando = null; pintarFavoritos(); dialogo.showModal(); });
  $("#cerrar-favoritos").addEventListener("click", () => dialogo.close());
  dialogo.addEventListener("click", (ev) => { if (ev.target === dialogo) dialogo.close(); });
  document.addEventListener("favoritos-cambiados", pintarFavoritos);

  $("#exportar-favoritos").addEventListener("click", () => {
    const enlace = h("a", {
      href: URL.createObjectURL(new Blob([favoritos.exportar()], { type: "application/json" })),
      download: "favoritos-calculadora-consumo.json",
    });
    document.body.append(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(() => URL.revokeObjectURL(enlace.href), 10_000);
    decirFav("Fichero descargado.");
  });
  $("#importar-favoritos").addEventListener("click", () => $("#fichero-favoritos").click());
  $("#fichero-favoritos").addEventListener("change", async (ev) => {
    const fichero = ev.target.files?.[0];
    ev.target.value = "";
    if (!fichero) return;
    try {
      const n = favoritos.importar(await fichero.text());
      decirFav(n ? `${n} favorito${n === 1 ? "" : "s"} añadido${n === 1 ? "" : "s"}.` : "No había favoritos nuevos en el fichero.");
      pintarFavoritos();
    } catch (e) {
      decirFav(e.mensaje ?? "No se ha podido leer el fichero.", true);
    }
  });
}

if (typeof document !== "undefined") {
  iniciar().catch((e) => {
    console.error(e);
    const caja = document.getElementById("errores");
    if (caja) { caja.hidden = false; caja.textContent = "La página no ha podido arrancar. Recárgala; si sigue igual, prueba otro navegador."; }
  });
}
