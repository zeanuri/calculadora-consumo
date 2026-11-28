// Mapa con chincheta de la Calculadora de Consumo (solo navegador). Usa Leaflet 1.9.4, copiado en
// vendor/leaflet/: la página carga antes vendor/leaflet/leaflet.css y vendor/leaflet/leaflet.js
// (este define el global `L`). Teselas de OpenStreetMap (uso interactivo ligero, con atribución).
//
// Privacidad: las teselas que pide el navegador revelan a OSM la zona que se mira. Por decisión del
// usuario (27-nov) no se limita el zoom: se puede acercar hasta ver el portal.

const TESELAS = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATRIBUCION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
const VISTA_INICIAL = { lat: 40.2, lon: -3.7, zoom: 6 }; // la península entera
const ZOOM_NATIVO_OSM = 19; // más allá, Leaflet amplía las teselas del nivel 19 en vez de dejar de acercar
const ZOOM_MAXIMO = 22;

function leaflet() {
  const L = globalThis.L;
  if (!L?.map) throw new Error("Falta cargar Leaflet (vendor/leaflet/leaflet.js) antes de crear el mapa.");
  return L;
}

let rutaImagenes = false;
function ajustarImagenes(L) {
  // Los iconos de la chincheta se buscan junto a este módulo, no por donde esté la página.
  if (rutaImagenes) return;
  L.Icon.Default.imagePath = new URL("../vendor/leaflet/images/", import.meta.url).href;
  rutaImagenes = true;
}

// Marcador redondo con un texto («1», «2», «A», «B»): para los puntos intermedios y los extremos de la ruta.
// Los estilos están en css/app.css (.marca-num). `texto` se escapa: nunca se interpreta como HTML.
function iconoNumerado(L, texto, clase = "") {
  const t = String(texto).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return L.divIcon({ className: "", html: `<span class="marca-num ${clase}">${t}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
}

/**
 * Crea el mapa dentro de `elemento` (un <div> con altura).
 * lat/lon/zoom opcionales: con lat y lon se coloca ya la chincheta; sin ellos el mapa muestra la
 * península y la chincheta aparece al pulsar en el mapa. `alMover({ lat, lon })` se llama cuando
 * la chincheta se suelta (no mientras se arrastra) o se coloca con un clic, con precisión completa.
 *
 * `marca`: texto del marcador («1», «2») para distinguir un punto intermedio de la chincheta normal; se puede cambiar
 * con `marcar(texto)` (al quitar el primero de dos puntos, el segundo pasa a ser el 1).
 *
 * Devuelve { mapa (L.Map), marcar(texto), poner(lat, lon, { zoom }), posicion() → {lat, lon} | null, quitar(), destruir() }.
 * `poner` coloca la chincheta y centra sin llamar a `alMover`.
 */
export function crearMapa(elemento, { lat, lon, zoom, alMover, marca } = {}) {
  const L = leaflet();
  ajustarImagenes(L);

  const conPunto = Number.isFinite(lat) && Number.isFinite(lon);
  const vista = conPunto
    ? { lat, lon, zoom: Number.isFinite(zoom) ? zoom : 15 }
    : { ...VISTA_INICIAL, zoom: Number.isFinite(zoom) ? zoom : VISTA_INICIAL.zoom };

  const mapa = L.map(elemento, { maxZoom: ZOOM_MAXIMO }).setView([vista.lat, vista.lon], vista.zoom);
  mapa.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
  L.tileLayer(TESELAS, {
    attribution: ATRIBUCION,
    maxNativeZoom: ZOOM_NATIVO_OSM,
    maxZoom: ZOOM_MAXIMO,
  }).addTo(mapa);

  let chincheta = null;
  let textoMarca = marca ?? null;
  const opcionesMarcador = () => ({
    draggable: true, keyboard: true, title: "Arrástrame para afinar el punto",
    ...(textoMarca ? { icon: iconoNumerado(L, textoMarca, "intermedio") } : {}),
  });
  const aviso = (ll) => alMover?.({ lat: ll.lat, lon: ll.lng });

  function colocar(ll) {
    if (!chincheta) {
      chincheta = L.marker(ll, opcionesMarcador()).addTo(mapa);
      chincheta.on("dragend", () => aviso(chincheta.getLatLng()));
    } else {
      chincheta.setLatLng(ll);
    }
  }

  if (conPunto) colocar([lat, lon]);

  mapa.on("click", (e) => {
    colocar(e.latlng);
    aviso(e.latlng);
  });

  return {
    mapa,
    marcar(texto) {
      textoMarca = texto ?? null;
      if (chincheta && textoMarca) chincheta.setIcon(iconoNumerado(L, textoMarca, "intermedio"));
    },
    poner(la, lo, { zoom: z } = {}) {
      colocar([la, lo]);
      mapa.setView([la, lo], Number.isFinite(z) ? z : Math.max(mapa.getZoom(), 15));
    },
    posicion() {
      if (!chincheta) return null;
      const ll = chincheta.getLatLng();
      return { lat: ll.lat, lon: ll.lng };
    },
    quitar() {
      if (chincheta) mapa.removeLayer(chincheta);
      chincheta = null;
    },
    destruir() {
      mapa.remove();
      chincheta = null;
    },
  };
}

const rutas = new WeakMap(); // mapa → capas dibujadas (polilínea y marcadores)

/**
 * Dibuja la ruta (lista de [lat, lon], como `puntos` de obtenerTrayecto) y encuadra el mapa en ella.
 * Sustituye la ruta anterior de ese mapa. `mapa` es lo que devuelve crearMapa (o un L.Map).
 * `marcadores`: [{ lat, lon, texto, titulo?, clase? }] que se dibujan encima (p. ej. A, 1, 2, B, y P1, P2… con clase "parada" para
 * las paradas de carga). Sin `clase`: un dígito es "intermedio" y lo demás, "extremo".
 * Con menos de 2 puntos solo borra la ruta anterior. Devuelve la polilínea o null.
 */
export function mostrarRuta(mapa, puntos, { color = "#1B7A45", marcadores = [] } = {}) {
  const L = leaflet();
  const m = mapa?.mapa ?? mapa;
  const anteriores = rutas.get(m);
  if (anteriores) anteriores.forEach((capa) => m.removeLayer(capa));
  rutas.delete(m);
  if (!Array.isArray(puntos) || puntos.length < 2) return null;
  const linea = L.polyline(puntos, { color, weight: 5, opacity: 0.85, lineJoin: "round", interactive: false }).addTo(m);
  const marcas = marcadores.map((x) => L.marker([x.lat, x.lon], {
    icon: iconoNumerado(L, x.texto, x.clase ?? (/^\d$/.test(String(x.texto)) ? "intermedio" : "extremo")),
    title: x.titulo ?? "", keyboard: false,
  }).addTo(m));
  rutas.set(m, [linea, ...marcas]);
  m.fitBounds(linea.getBounds(), { padding: [24, 24] });
  return linea;
}
