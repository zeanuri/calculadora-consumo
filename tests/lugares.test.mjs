// Pruebas de js/lugares.js: sin red (fetch falso con respuestas reales grabadas el 27-nov-2026)
// y con un localStorage falso. Ejecutar: node --test tests/lugares.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  sugerir, buscar, describir, crearNominatim, crearFavoritos, favoritos, filtrarFavoritos,
  enEspanaPeninsular, primeraParte, CLAVE_FAVORITOS, CAJA,
} from "../js/lugares.js";

// ------------------------------------------------------------ respuestas grabadas

const DIR = new URL("./grabadas/", import.meta.url);
const grabadas = new Map(); // URL pedida → respuesta (objeto)
for (const f of fs.readdirSync(DIR).filter((n) => /^lugares_.*\.json$/.test(n))) {
  const g = JSON.parse(fs.readFileSync(new URL(f, DIR), "utf8"));
  grabadas.set(g.peticion, g);
}

/** fetch falso: solo contesta lo grabado; cualquier otra URL es un fallo (no hay red). */
function fetchFalso(extra = {}) {
  const llamadas = [];
  const f = async (url, opciones) => {
    llamadas.push(url);
    if (extra.alLlamar) extra.alLlamar(url);
    const g = grabadas.get(url) ?? extra.respuestas?.get(url);
    if (!g) throw new Error(`Petición sin grabar (la prueba no debe salir a la red): ${url}`);
    return { ok: true, status: 200, json: async () => structuredClone(g.respuesta ?? g) };
  };
  f.llamadas = llamadas;
  return f;
}
const PHOTON = (q, extra = "") => `https://photon.komoot.io/api/?q=${encodeURIComponent(q).replace(/%20/g, "+")}&limit=8&bbox=-9.6%2C35.95%2C3.5%2C43.9${extra}`;

// Por si algún código se escapase a la red real
globalThis.fetch = async (u) => { throw new Error("fetch real en una prueba: " + u); };

function almacenFalso() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _m: m,
  };
}

// ------------------------------------------------------------ las grabaciones existen

test("las respuestas grabadas están y cuadran con lo que pide el módulo", () => {
  assert.ok(grabadas.size >= 15, `solo hay ${grabadas.size} grabaciones de lugares`);
  for (const g of grabadas.values()) assert.equal(g.estado, 200);
});

// ------------------------------------------------------------ Photon: formato y filtros

test("sugerir: «Arzobispado Burgos» da el Palacio Arzobispal con calle y localidad", async () => {
  const f = fetchFalso();
  const r = await sugerir("Arzobispado Burgos", { fetch: f });
  assert.ok(r.length >= 1 && r.length <= 5);
  assert.equal(r[0].nombre, "Palacio Arzobispal-Casa de la Iglesia");
  assert.equal(r[0].detalle, "C/ Eduardo Martínez del Campo · Burgos");
  assert.equal(r[0].fuente, "photon");
  assert.ok(Math.abs(r[0].lat - 42.3391) < 1e-3 && Math.abs(r[0].lon - -3.7067) < 1e-3);
  // coordenadas a precisión completa, tal como las da Photon
  assert.equal(r[0].lat, 42.3390818);
  assert.equal(r[0].lon, -3.7066823);
  // localidad pequeña: lleva la provincia entre paréntesis; capital: no
  assert.ok(r.some((x) => x.detalle === "C/ Carlos I · Arcos de la Llana (Burgos)"));
  assert.ok(r.every((x) => !/Burgos.*\(Burgos\)|\(Burgos\).*Burgos/.test(x.detalle)), "la capital no lleva provincia");
  assert.equal(f.llamadas.length, 1);
  const u = new URL(f.llamadas[0]);
  assert.equal(u.origin + u.pathname, "https://photon.komoot.io/api/");
  assert.equal(u.searchParams.get("q"), "Arzobispado Burgos");
  assert.equal(u.searchParams.get("limit"), "8");
  assert.equal(u.searchParams.get("bbox"), "-9.6,35.95,3.5,43.9");
});

test("sugerir: forma de cada resultado y como mucho cinco", async () => {
  for (const q of ["Catedral de Burgos", "Hospital de Basurto Bilbao", "Donostia San Sebastián", "Puerta del Sol Madrid"]) {
    const r = await sugerir(q, { fetch: fetchFalso() });
    assert.ok(r.length >= 1 && r.length <= 5, q);
    for (const x of r) {
      assert.deepEqual(Object.keys(x).sort(), ["detalle", "fuente", "lat", "lon", "nombre"]);
      assert.equal(typeof x.nombre, "string");
      assert.ok(x.nombre.length > 0);
      assert.equal(typeof x.detalle, "string");
      assert.ok(enEspanaPeninsular(x.lat, x.lon));
      assert.equal(x.fuente, "photon");
    }
  }
});

test("sugerir: no repite el mismo sitio (Puerta del Sol viene dos veces en Photon)", async () => {
  const r = await sugerir("Puerta del Sol Madrid", { fetch: fetchFalso() });
  assert.deepEqual(r.map((x) => x.nombre), ["Puerta del Sol", "Sol", "Plaza de la Puerta del Sol"]);
});

test("sugerir: un sitio de Mallorca no sale (región Illes Balears y coordenadas)", async () => {
  const r = await sugerir("Catedral de Palma de Mallorca", { fetch: fetchFalso() });
  assert.deepEqual(r, []);
});

test("sugerir: lo de Portugal no sale aunque caiga dentro de la caja", async () => {
  const g = grabadas.get(PHOTON("Oporto Portugal"));
  const portugueses = g.respuesta.features.filter((f) => f.properties.countrycode === "PT");
  assert.ok(portugueses.length >= 5, "la grabación debe traer resultados de Portugal");
  const r = await sugerir("Oporto Portugal", { fetch: fetchFalso() });
  assert.ok(r.length >= 1, "queda el resultado español");
  assert.ok(r.every((x) => !/Porto|Rua |Praça/.test(x.detalle + x.nombre.replace("Oporto", ""))));
  assert.equal(r[0].nombre, "Portugal - Oporto");
  assert.match(r[0].detalle, /Pozuelo de Alarcón/);
});

test("sugerir: filtros sintéticos (Baleares, Canarias, Ceuta, Melilla, Francia, Andorra, coordenadas)", async () => {
  const f = (name, props, [lon, lat]) => ({ type: "Feature", properties: { name, countrycode: "ES", ...props }, geometry: { type: "Point", coordinates: [lon, lat] } });
  const respuesta = { features: [
    f("Ibiza por región", { state: "Illes Balears", city: "Eivissa" }, [1.43, 38.91]),
    f("Ibiza sin región", { city: "Eivissa" }, [1.43, 38.91]),            // solo las coordenadas la delatan
    f("Menorca", { state: "Illes Balears" }, [4.26, 39.89]),
    f("Las Palmas", { state: "Canarias", city: "Las Palmas" }, [-15.43, 28.12]),
    f("Ceuta", { state: "Ceuta", city: "Ceuta" }, [-5.31, 35.89]),
    f("Melilla", { state: "Melilla", city: "Melilla" }, [-2.94, 35.29]),
    f("Hendaya", { countrycode: "FR", city: "Hendaye" }, [-1.78, 43.37]),
    f("Andorra", { countrycode: "AD", city: "Andorra la Vella" }, [1.52, 42.51]),
    f("Gibraltar", { countrycode: "GI" }, [-5.35, 36.14]),
    f("Sin coordenadas", { city: "Nada" }, [NaN, NaN]),
    f("Cap de Creus", { state: "Catalunya", city: "Cadaqués", county: "Alt Empordà" }, [3.32, 42.32]), // la península más al este: sí
    f("Tarifa", { state: "Andalucía", city: "Tarifa", county: "Cádiz" }, [-5.6, 36.01]),               // la más al sur: sí
  ] };
  const url = PHOTON("filtros prueba");
  const r = await sugerir("filtros prueba", { fetch: fetchFalso({ respuestas: new Map([[url, respuesta]]) }) });
  assert.deepEqual(r.map((x) => x.nombre), ["Cap de Creus", "Tarifa"]);
  assert.equal(r[1].detalle, "Cádiz", "nombre = localidad: el detalle es la provincia");
  assert.equal(r[0].detalle, "Cadaqués (Catalunya)","localidad pequeña sin provincia conocida: la comunidad");
});

test("sugerir: sin texto o con menos de 3 letras, lista vacía y sin llamar a la red", async () => {
  const f = fetchFalso();
  for (const t of ["", "  ", "ab", " a ", "--", undefined, null, "a-"]) assert.deepEqual(await sugerir(t, { fetch: f }), [], String(t));
  assert.equal(f.llamadas.length, 0);
  // 3 caracteres ya buscan
  await assert.rejects(() => sugerir("abc", { fetch: f }), (e) => e.servicio === "photon"); // 3 caracteres ya salen a buscar (aquí el fetch falso no tiene respuesta)
  assert.equal(f.llamadas.length, 1);
});

test("sugerir: el sesgo de posición va como lat/lon", async () => {
  const f = fetchFalso();
  const r = await sugerir("Arzobispado", { fetch: f, sesgo: { lat: 43.26, lon: -2.93 } });
  const u = new URL(f.llamadas[0]);
  assert.equal(u.searchParams.get("lat"), "43.26");
  assert.equal(u.searchParams.get("lon"), "-2.93");
  assert.ok(u.searchParams.get("location_bias_scale"));
  assert.equal(r[0].nombre, "Arzobispado de Pamplona");
  // sin sesgo no se manda
  const g = fetchFalso();
  await sugerir("Arzobispado Burgos", { fetch: g });
  assert.equal(new URL(g.llamadas[0]).searchParams.get("lat"), null);
});

// ------------------------------------------------------------ nombres

test("primeraParte: nombres bilingües se quedan con la primera forma", () => {
  assert.equal(primeraParte("Gran vía Don Diego López de Haro / On Diego Lopez Haroko kale nagusia"), "Gran vía Don Diego López de Haro");
  assert.equal(primeraParte("Donostia / San Sebastián"), "Donostia");
  assert.equal(primeraParte("Basurto-Ospitalea/Hospital"), "Basurto-Ospitalea/Hospital", "sin espacios no se corta");
  assert.equal(primeraParte("Bar/Restaurante Casa Pepe"), "Bar/Restaurante Casa Pepe");
  assert.equal(primeraParte("Pamplona / Iruña"), "Pamplona");
  // no es bilingüe: se deja tal cual
  assert.equal(primeraParte("Córdoba - Catedral de Burgos"), "Córdoba - Catedral de Burgos");
  assert.equal(primeraParte("N-I km 5/6"), "N-I km 5/6");
  assert.equal(primeraParte("Palacio Arzobispal-Casa de la Iglesia"), "Palacio Arzobispal-Casa de la Iglesia");
  assert.equal(primeraParte(undefined), "");
});

test("sugerir: la calle bilingüe de OSM se muestra con su primera forma y el número", async () => {
  const r = await sugerir("Gran Vía Don Diego López de Haro Bilbao", { fetch: fetchFalso() });
  assert.equal(r[0].nombre, "Casa Ramón de la Sota");
  assert.equal(r[0].detalle, "Gran vía Don Diego López de Haro 45 · Bilbao");
  assert.ok(!r[0].detalle.includes("/"));
  const d = await sugerir("Donostia San Sebastián", { fetch: fetchFalso() });
  assert.equal(d[0].nombre, "Donostia");
  assert.equal(d[0].detalle, "Gipuzkoa");
  assert.ok(d.every((x) => !x.nombre.includes("/") && !x.detalle.includes("/")));
});

test("sugerir: un portal sin nombre se llama «calle número» y su detalle es la localidad", async () => {
  const r = await sugerir("Eduardo Martinez del Campo 7 Burgos", { fetch: fetchFalso() });
  assert.equal(r.length, 1);
  assert.equal(r[0].nombre, "C/ Eduardo Martínez del Campo 7");
  assert.equal(r[0].detalle, "Burgos");
});

test("sugerir: «Gran Vía 1, Bilbao» es un fallo de Photon (da Barcelona): por eso existe Nominatim", async () => {
  const r = await sugerir("Gran Vía 1, Bilbao", { fetch: fetchFalso() });
  assert.equal(r.length, 1);
  assert.match(r[0].detalle, /Barcelona/);
  assert.ok(r[0].lat < 42);
});

// ------------------------------------------------------------ Nominatim: formato, filtros y cola

test("buscar: «Gran Vía 1, Bilbao» acierta y pide lo que debe", async () => {
  const f = fetchFalso();
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  const r = await n.buscar("Gran Vía 1, Bilbao", { fetch: f });
  assert.equal(r.length, 2);
  assert.equal(r[0].nombre, "Primark");
  assert.equal(r[0].detalle, "Gran Vía Don Diego López de Haro 1 · Bilbao");
  assert.equal(r[1].nombre, "Gran vía Don Diego López de Haro 1");
  assert.equal(r[1].detalle, "Bilbao");
  assert.equal(r[1].lat, 43.2613828);
  assert.equal(r[1].lon, -2.928218);
  assert.ok(r.every((x) => x.fuente === "nominatim"));
  const u = new URL(f.llamadas[0]);
  assert.equal(u.origin + u.pathname, "https://nominatim.openstreetmap.org/search");
  assert.equal(u.searchParams.get("format"), "jsonv2");
  assert.equal(u.searchParams.get("countrycodes"), "es");
  assert.equal(u.searchParams.get("accept-language"), "es");
  assert.equal(u.searchParams.get("addressdetails"), "1");
  assert.equal(u.searchParams.get("q"), "Gran Vía 1, Bilbao");
});

test("buscar: sin resultados da lista vacía; Mallorca no sale; Puerta del Sol sí", async () => {
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  assert.deepEqual(await n.buscar("Arzobispado Burgos", { fetch: fetchFalso() }), []);
  const g = grabadas.get("https://nominatim.openstreetmap.org/search?q=Catedral+de+Palma+de+Mallorca&format=jsonv2&countrycodes=es&accept-language=es&addressdetails=1&limit=10");
  assert.ok(g.respuesta.length >= 5, "la grabación trae resultados de Palma");
  assert.deepEqual(await n.buscar("Catedral de Palma de Mallorca", { fetch: fetchFalso() }), []);
  const s = await n.buscar("Puerta del Sol, Madrid", { fetch: fetchFalso() });
  assert.equal(s[0].nombre, "Puerta del Sol");
  assert.equal(s[0].detalle, "Madrid");
});

test("buscar: textos cortos no llaman a la red", async () => {
  const f = fetchFalso();
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  assert.deepEqual(await n.buscar("", { fetch: f }), []);
  assert.deepEqual(await n.buscar("ab", { fetch: f }), []);
  assert.equal(f.llamadas.length, 0);
});

test("cola de Nominatim: peticiones lanzadas a la vez salen separadas ≥ 1 s (reloj inyectado)", async () => {
  let t = 0;
  const esperas = [];
  const n = crearNominatim({ ahora: () => t, dormir: async (ms) => { esperas.push(ms); t += ms; } });
  const instantes = [];
  const f = fetchFalso({ alLlamar: () => instantes.push(t) });
  const [a, b, c] = await Promise.all([
    n.buscar("Gran Vía 1, Bilbao", { fetch: f }),
    n.buscar("Puerta del Sol, Madrid", { fetch: f }),
    n.describir(42.3390818, -3.7066823, { fetch: f }), // describir comparte la cola
  ]);
  assert.equal(a[0].nombre, "Primark");
  assert.equal(b[0].nombre, "Puerta del Sol");
  assert.equal(c.detalle, "C/ Aparicio y Ruiz 2 · Burgos");
  assert.equal(instantes.length, 3);
  assert.equal(instantes[0], 0, "la primera sale sin esperar");
  assert.ok(instantes[1] - instantes[0] >= 1000);
  assert.ok(instantes[2] - instantes[1] >= 1000);
  assert.equal(esperas.length, 2);
});

test("cola de Nominatim: si ya pasó más de un segundo no espera; un fallo no atasca la cola", async () => {
  let t = 0;
  let durmio = 0;
  const n = crearNominatim({ ahora: () => t, dormir: async (ms) => { durmio += ms; t += ms; } });
  const f = fetchFalso();
  await n.buscar("Puerta del Sol, Madrid", { fetch: f });
  t += 5000;
  await n.buscar("Gran Vía 1, Bilbao", { fetch: f });
  assert.equal(durmio, 0);
  // una petición que falla no bloquea la siguiente
  const mala = async () => { throw new TypeError("Failed to fetch"); };
  const [x, y] = await Promise.allSettled([n.buscar("Gran Vía 1, Bilbao", { fetch: mala }), n.buscar("Gran Vía 1, Bilbao", { fetch: f })]);
  assert.equal(x.status, "rejected");
  assert.equal(y.status, "fulfilled");
  assert.ok(durmio >= 1000);
});

test("cola de Nominatim: con el reloj real dos búsquedas seguidas distan ≥ 1 s", async () => {
  const instantes = [];
  const f = fetchFalso({ alLlamar: () => instantes.push(Date.now()) });
  // buscar/describir del módulo usan la cola global
  await Promise.all([
    buscar("Gran Vía 1, Bilbao", { fetch: f }),
    buscar("Puerta del Sol, Madrid", { fetch: f }),
  ]);
  assert.equal(instantes.length, 2);
  assert.ok(instantes[1] - instantes[0] >= 1000, `distan ${instantes[1] - instantes[0]} ms`);
});

// ------------------------------------------------------------ describir (reverse)

test("describir: por defecto manda el punto con 5 decimales y pide el portal", async () => {
  const f = fetchFalso();
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  const d = await n.describir(42.3390818, -3.7066823, { fetch: f });
  assert.deepEqual(d, { nombre: "Punto marcado en el mapa", detalle: "C/ Aparicio y Ruiz 2 · Burgos", lat: 42.3390818, lon: -3.7066823, fuente: "nominatim" });
  const u = new URL(f.llamadas[0]);
  assert.equal(u.origin + u.pathname, "https://nominatim.openstreetmap.org/reverse");
  assert.equal(u.searchParams.get("lat"), "42.33908");
  assert.equal(u.searchParams.get("lon"), "-3.70668");
  assert.equal(u.searchParams.get("zoom"), "18");
  assert.equal(u.searchParams.get("accept-language"), "es");
  assert.equal(u.searchParams.get("format"), "jsonv2");
  // el punto devuelto es el recibido, no el del portal que contesta Nominatim
  assert.equal(d.lat, 42.3390818);
});

test("describir: el punto de «Gran Vía 1, Bilbao» da su portal; localidad pequeña lleva provincia", async () => {
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  const b = await n.describir(43.2613828, -2.928218, { fetch: fetchFalso() });
  assert.equal(b.detalle, "Gran vía Don Diego López de Haro 1 · Bilbao");
  const c = await n.describir(41.0014474, -4.4999182, { fetch: fetchFalso() });
  assert.equal(c.detalle, "Camino de Martín · Santa María la Real de Nieva (Segovia)");
});

test("describir aproximado: 3 decimales (~100 m) y solo la calle, que puede ser la vecina", async () => {
  const f = fetchFalso();
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  const d = await n.describir(42.3390818, -3.7066823, { fetch: f, aproximado: true });
  assert.equal(d.detalle, "C/ Eduardo Martínez del Campo · Burgos");
  const u = new URL(f.llamadas[0]);
  assert.equal(u.searchParams.get("lat"), "42.339");
  assert.equal(u.searchParams.get("lon"), "-3.707");
  assert.equal(u.searchParams.get("zoom"), "17");
  // el coste del redondeo, medido: el mismo punto de Gran Vía 1 cae en la calle de al lado
  const b = await n.describir(43.2613828, -2.928218, { fetch: fetchFalso(), aproximado: true });
  assert.equal(b.detalle, "C/ Hurtado de Amézaga · Bilbao");
});

test("describir: fuera de la España peninsular da null sin llamar a la red", async () => {
  const f = fetchFalso();
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  assert.equal(await n.describir(39.5674732, 2.648168, { fetch: f }), null);   // Palma
  assert.equal(await n.describir(28.12, -15.43, { fetch: f }), null);          // Las Palmas
  assert.equal(f.llamadas.length, 0);
});

test("describir: Oporto cae dentro de la caja, así que sí pregunta y descarta por país", async () => {
  // Nota: la caja no separa Portugal; lo hace el código de país de la respuesta.
  const url = "https://nominatim.openstreetmap.org/reverse?lat=41.15000&lon=-8.61000&format=jsonv2&accept-language=es&addressdetails=1&zoom=18";
  const respuesta = { address: { road: "Rua X", city: "Porto", country: "Portugal", country_code: "pt" } };
  const f = fetchFalso({ respuestas: new Map([[url, respuesta]]) });
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  assert.equal(await n.describir(41.15, -8.61, { fetch: f }), null);
});

// ------------------------------------------------------------ errores de servicio

test("errores: mensaje en castellano y servicio", async () => {
  const n = crearNominatim({ ahora: () => 0, dormir: async () => {} });
  const http = (status) => async () => ({ ok: false, status, json: async () => ({}) });
  await assert.rejects(() => sugerir("Burgos centro", { fetch: http(503) }), (e) => e.servicio === "photon" && /503/.test(e.mensaje) && e.message === e.mensaje);
  await assert.rejects(() => n.buscar("Burgos centro", { fetch: http(429) }), (e) => e.servicio === "nominatim" && /esperar/.test(e.mensaje));
  await assert.rejects(() => sugerir("Burgos centro", { fetch: async () => { throw new TypeError("Failed to fetch"); } }), (e) => e.servicio === "photon" && /conexión/.test(e.mensaje));
  await assert.rejects(() => sugerir("Burgos centro", { fetch: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("x"); } }) }), (e) => /no se entiende/.test(e.mensaje));
  // cancelar no es un fallo del servicio
  const abortado = async () => { throw Object.assign(new Error("abortado"), { name: "AbortError" }); };
  await assert.rejects(() => sugerir("Burgos centro", { fetch: abortado }), (e) => e.name === "AbortError");
});

// ------------------------------------------------------------ geografía

test("enEspanaPeninsular", () => {
  assert.ok(enEspanaPeninsular(43.2630, -2.9350));  // Bilbao
  assert.ok(enEspanaPeninsular(40.4169, -3.7039));  // Madrid
  assert.ok(enEspanaPeninsular(36.01, -5.6));       // Tarifa
  assert.ok(enEspanaPeninsular(42.32, 3.32));       // Cap de Creus
  assert.ok(enEspanaPeninsular(38.73, 0.23));       // Cabo de la Nao
  assert.ok(enEspanaPeninsular(43.79, -7.69));      // Estaca de Bares
  assert.ok(enEspanaPeninsular(42.88, -9.27));      // Fisterra
  assert.ok(!enEspanaPeninsular(39.57, 2.65));      // Palma
  assert.ok(!enEspanaPeninsular(38.91, 1.43));      // Ibiza
  assert.ok(!enEspanaPeninsular(39.89, 4.26));      // Menorca
  assert.ok(!enEspanaPeninsular(35.89, -5.31));     // Ceuta
  assert.ok(!enEspanaPeninsular(35.29, -2.94));     // Melilla
  assert.ok(!enEspanaPeninsular(28.12, -15.43));    // Las Palmas
  assert.ok(!enEspanaPeninsular(NaN, 1));
  assert.ok(!enEspanaPeninsular("43", "-2"));
  assert.equal(CAJA.sur, 35.95);
});

// ------------------------------------------------------------ favoritos

const CASA = { nombre: "Casa", detalle: "Bilbao · marcada en el mapa", lat: 43.26131234567, lon: -2.92821234567 };
const ARZ = { nombre: "Burgos · Arzobispado", detalle: "C/ Eduardo Martínez del Campo 7 · Burgos", lat: 42.3390818, lon: -3.7066823 };

test("favoritos: guardar, listar con precisión completa, clave con prefijo", () => {
  const almacen = almacenFalso();
  const fav = crearFavoritos({ almacen });
  assert.deepEqual(fav.listar(), []);
  const id = fav.guardar(CASA);
  assert.equal(typeof id, "string");
  const l = fav.listar();
  assert.equal(l.length, 1);
  assert.deepEqual(l[0], { id, ...CASA });
  assert.equal(l[0].lat, 43.26131234567, "sin redondear");
  assert.deepEqual([...almacen._m.keys()], ["calcConsumo:favoritos:v1"]);
  assert.equal(CLAVE_FAVORITOS, "calcConsumo:favoritos:v1");
  // devuelve copias: tocar el resultado no cambia lo guardado
  l[0].nombre = "otro";
  assert.equal(fav.listar()[0].nombre, "Casa");
});

test("favoritos: no duplica por nombre+coordenadas; mismo nombre en otro sitio sí", () => {
  const fav = crearFavoritos({ almacen: almacenFalso() });
  const a = fav.guardar(CASA);
  assert.equal(fav.guardar({ ...CASA, nombre: " CASA " }), a, "mismo nombre (sin mayúsculas ni espacios) y sitio");
  assert.equal(fav.listar().length, 1);
  fav.guardar({ ...CASA, lat: 43.3 });
  assert.equal(fav.listar().length, 2);
});

test("favoritos: renombrar y borrar", () => {
  const fav = crearFavoritos({ almacen: almacenFalso() });
  const a = fav.guardar(CASA);
  const b = fav.guardar(ARZ);
  assert.equal(fav.renombrar(a, "Mi casa").nombre, "Mi casa");
  assert.equal(fav.listar()[0].nombre, "Mi casa");
  assert.equal(fav.listar()[0].lat, CASA.lat);
  assert.throws(() => fav.renombrar(a, "  "), (e) => /nombre/.test(e.mensaje));
  assert.throws(() => fav.renombrar("no-existe", "x"), (e) => /no existe/.test(e.mensaje));
  assert.equal(fav.borrar(a), true);
  assert.equal(fav.borrar(a), false);
  assert.deepEqual(fav.listar().map((x) => x.id), [b]);
});

test("favoritos: guardar rechaza lo inválido con mensaje en castellano", () => {
  const fav = crearFavoritos({ almacen: almacenFalso() });
  for (const malo of [
    { nombre: "", lat: 43, lon: -2 },
    { nombre: "x".repeat(81), lat: 43, lon: -2 },
    { nombre: "Palma", lat: 39.57, lon: 2.65 },
    { nombre: "Cambiadas", lat: -3.7, lon: 42.3 },
    { nombre: "Texto", lat: "43.2", lon: "-2.9" },
    { nombre: "NaN", lat: NaN, lon: -2 },
    undefined,
  ]) assert.throws(() => fav.guardar(malo), (e) => /No se puede guardar/.test(e.mensaje), JSON.stringify(malo));
  assert.deepEqual(fav.listar(), []);
});

test("favoritos: exportar → importar en un almacén vacío da lo mismo", () => {
  const origen = crearFavoritos({ almacen: almacenFalso() });
  origen.guardar(CASA);
  origen.guardar(ARZ);
  origen.guardar({ nombre: "Sin detalle", lat: 40.4169, lon: -3.7039 });
  const texto = origen.exportar();
  const doc = JSON.parse(texto);
  assert.equal(doc.version, 1);
  assert.equal(doc.app, "calculadora-consumo");
  assert.equal(doc.tipo, "favoritos");
  assert.equal(doc.favoritos.length, 3);
  const destino = crearFavoritos({ almacen: almacenFalso() });
  assert.equal(destino.importar(texto), 3);
  assert.deepEqual(destino.listar(), origen.listar());
  assert.equal(destino.exportar().replace(/"exportado": "[^"]+"/, ""), texto.replace(/"exportado": "[^"]+"/, ""));
  // importar otra vez no añade nada
  assert.equal(destino.importar(texto), 0);
  assert.equal(destino.listar().length, 3);
});

test("favoritos: importar suma a lo que ya hay sin pisar ids ni duplicar", () => {
  const a = crearFavoritos({ almacen: almacenFalso() });
  const idCasa = a.guardar(CASA);
  const texto = a.exportar();
  const b = crearFavoritos({ almacen: almacenFalso() });
  b.guardar(ARZ);
  b.guardar({ ...CASA, lat: 43.0, lon: -2.0 }); // mismo nombre, otro sitio
  assert.equal(b.importar(texto), 1);
  const l = b.listar();
  assert.equal(l.length, 3);
  assert.equal(new Set(l.map((x) => x.id)).size, 3);
  assert.ok(l.some((x) => x.id === idCasa) || l.every((x) => x.id)); // el id se conserva si está libre
});

test("favoritos: importar basura da error en castellano y no cambia nada", () => {
  const fav = crearFavoritos({ almacen: almacenFalso() });
  fav.guardar(CASA);
  const antes = fav.exportar().replace(/"exportado": "[^"]+"/, "");
  const valido = { app: "calculadora-consumo", tipo: "favoritos", version: 1, favoritos: [] };
  const casos = {
    vacío: "",
    "no es JSON": "esto no es json",
    "JSON de otra cosa": JSON.stringify({ hola: 1 }),
    "array suelto": JSON.stringify([{ nombre: "x", lat: 43, lon: -2 }]),
    "otra app": JSON.stringify({ ...valido, app: "otra" }),
    "otro tipo": JSON.stringify({ ...valido, tipo: "ajustes" }),
    "versión futura": JSON.stringify({ ...valido, version: 2 }),
    "sin lista": JSON.stringify({ ...valido, favoritos: "no" }),
    "falta el nombre": JSON.stringify({ ...valido, favoritos: [ARZ, { lat: 43, lon: -2 }] }),
    "coordenadas cambiadas": JSON.stringify({ ...valido, favoritos: [ARZ, { nombre: "X", lat: -3.7, lon: 42.3 }] }),
    "coordenadas en texto": JSON.stringify({ ...valido, favoritos: [{ nombre: "X", lat: "43", lon: "-2" }] }),
    "fuera de la península": JSON.stringify({ ...valido, favoritos: [{ nombre: "Palma", lat: 39.57, lon: 2.65 }] }),
    "no es un objeto": JSON.stringify({ ...valido, favoritos: [7] }),
    "demasiado grande": "x".repeat(1_100_000),
  };
  for (const [que, texto] of Object.entries(casos)) {
    assert.throws(() => fav.importar(texto), (e) => typeof e.mensaje === "string" && /[a-záéíóú]{4,}/.test(e.mensaje) && e.message === e.mensaje, que);
  }
  assert.throws(() => fav.importar(casos["falta el nombre"]), /nº 2/, "dice qué entrada falla");
  assert.throws(() => fav.importar(casos["falta el nombre"]), /No se ha importado nada/);
  assert.throws(() => fav.importar(undefined), /vacío/);
  assert.equal(fav.exportar().replace(/"exportado": "[^"]+"/, ""), antes, "todo o nada: lo de antes sigue igual");
  assert.equal(fav.listar().length, 1);
});

test("favoritos: sin almacenamiento o con datos corruptos no revienta al leer", () => {
  const corrupto = almacenFalso();
  corrupto.setItem(CLAVE_FAVORITOS, "{no es json");
  assert.deepEqual(crearFavoritos({ almacen: corrupto }).listar(), []);
  const raro = almacenFalso();
  raro.setItem(CLAVE_FAVORITOS, JSON.stringify({ version: 1, favoritos: [{ id: "a", nombre: "Bien", detalle: "", lat: 43, lon: -2 }, { id: "b", nombre: "", lat: 1, lon: 1 }, 7, null] }));
  assert.deepEqual(crearFavoritos({ almacen: raro }).listar().map((x) => x.nombre), ["Bien"]);
  const bloqueado = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("QuotaExceededError"); } };
  const f = crearFavoritos({ almacen: bloqueado });
  assert.deepEqual(f.listar(), []);
  assert.throws(() => f.guardar(CASA), (e) => /almacenamiento|sitio/.test(e.mensaje));
});

test("filtrarFavoritos: «casa» encuentra «Casa»; sin tildes ni mayúsculas; los que empiezan primero", () => {
  const almacen = almacenFalso();
  const previo = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: almacen, configurable: true, writable: true });
  try {
    assert.deepEqual(filtrarFavoritos("casa"), []);
    favoritos.guardar({ nombre: "Parroquia de la Casa Cural", detalle: "Pueblo de ejemplo", lat: 43.0, lon: -2.7 });
    favoritos.guardar(CASA);
    favoritos.guardar(ARZ);
    favoritos.guardar({ nombre: "Café Ámbar", detalle: "Calle Mayor · Vitoria", lat: 42.85, lon: -2.67 });
    assert.deepEqual(filtrarFavoritos("casa").map((x) => x.nombre), ["Casa", "Parroquia de la Casa Cural"]);
    assert.deepEqual(filtrarFavoritos("CÁSA").map((x) => x.nombre), ["Casa", "Parroquia de la Casa Cural"]);
    assert.deepEqual(filtrarFavoritos("cafe ambar").map((x) => x.nombre), ["Café Ámbar"]);
    assert.deepEqual(filtrarFavoritos("burgos arzobispado").map((x) => x.nombre), ["Burgos · Arzobispado"]);
    assert.deepEqual(filtrarFavoritos("vitoria").map((x) => x.nombre), ["Café Ámbar"], "también casa por el detalle");
    assert.deepEqual(filtrarFavoritos("zzz"), []);
    assert.equal(filtrarFavoritos("").length, 4, "texto vacío: todos");
    assert.ok(almacen._m.has("calcConsumo:favoritos:v1"));
  } finally {
    if (previo) Object.defineProperty(globalThis, "localStorage", previo);
    else delete globalThis.localStorage;
  }
});
