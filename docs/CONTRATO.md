# Contrato de datos — Calculadora de Consumo (parte 1)

Fijado el 27-nov-2026 antes de repartir el trabajo. Cada módulo respeta estas formas; nadie cambia
este fichero sin el principal. JavaScript puro con módulos ES, sin compilación ni dependencias de
npm; corre en Node ≥ 24 (línea de órdenes y pruebas, `node --test`) y en el navegador.

## Ficheros y dueños

| Fichero                         | Qué                                                         | Tarea |
|---------------------------------|-------------------------------------------------------------|-------|
| `js/contrato.js`                | constantes compartidas (no se edita salvo el principal)      | T1    |
| `datos/vehiculo.json`           | parámetros del coche                                        | T2-T3 |
| `js/motor.js`                   | física, `simular`, `cruceSoc`, `masa`, `velocidadTramo`     | T2-T3 |
| `js/veredicto.js`               | escenarios, veredicto, hueco y palancas                     | T2-T3 |
| `js/ruta.js`                    | Valhalla, límites, altitud, tramos, caché de ruta           | T4    |
| `js/meteo.js`                   | previsión, normales, meteo manual, hora de Madrid           | T5    |
| `js/lugares.js` · `js/mapa.js`  | Photon, Nominatim, favoritos, mapa con chincheta            | T6    |
| `index.html` · `js/app.js` · `js/grafico.js` · `css/app.css` | la página                       | T7    |
| `cli/calcular.mjs`              | línea de órdenes en Node                                    | T7    |
| `tests/*.test.mjs`              | pruebas de cada módulo, con su dueño                        | todas |
| `tests/grabadas/`               | respuestas reales grabadas de los servicios (sin red en las pruebas) | T4-T6 |
| `tests/casos/`                  | casos de paridad congelados desde el Python                 | T2    |

## Unidades y convenciones

- Distancias de tramo en metros (`L`, `dh`, `alt`); posiciones en km (`km0`).
- Velocidades en km/h. Energía en kWh. Batería en % (0-100, puede quedar negativa en la simulación).
- Instantes: **milisegundos de época (UTC)** (`Date.now()`-compatible). Toda hora local es de
  **Europe/Madrid** y solo la convierte `meteo.js` (con `Intl.DateTimeFormat`, nunca con la zona del
  navegador). La página construye los instantes de salida desde lo que teclea el usuario como hora de Madrid.
- Rumbo: grados 0-360 hacia donde va el coche. Viento `d`: grados **desde** donde sopla.
- Redondeo: la función `redondeo(x, n)` de `contrato.js` (redondeo al par, igual que `round` de Python)
  allí donde se compare con el Python; `Math.round` no.

## Privacidad (decisión del usuario, 27-nov)

- A Valhalla y a Open-Meteo Elevation, los puntos a **≤ 2 km de origen, destino o de un punto intermedio** (en línea
  recta) van con **3 decimales** (~100 m), deduplicados; el resto de la ruta con 4. A la meteo, 2 decimales. Las
  coordenadas de los puntos intermedios van en `/route` con 3 decimales; su nombre no sale del navegador.
- Ningún dato personal en el repo. Los casos de prueba salen de **puntos públicos** (centro de Bilbao,
  catedral de Burgos, Puerta del Sol), nunca de «casa».
- localStorage solo con claves que empiezan por `PREFIJO` (`calcConsumo:`), porque el origen
  `zeanuri.github.io` lo comparten todas las páginas del usuario.
- Sin recursos de terceros que no hagan falta (nada de Google Fonts; fuentes del sistema). Leaflet,
  copiado en `vendor/`.

## Tramo

Ruta troceada cada 250 m (`TRAMO_M`). Lo produce `ruta.js` (o los casos de prueba):

```js
{
  km0: 12.25,          // km desde el inicio del trayecto
  L: 250,              // m (el último puede ser más corto)
  dh: 3.1,             // m de desnivel (altitud suavizada a 1 km; en autopista recortado a ±7 % de L)
  alt: 412.0,          // m, altitud media del tramo
  rumbo: 187.5,        // grados, hacia donde va (sobre ±2 tramos)
  clase: "autopista",  // "autopista" | "nacional" | "urbana"
  vLimite: 120,        // km/h, límite legal (Valhalla edge.speed_limit) o null si no hay dato
  vEstimada: 104,      // km/h, velocidad típica de Valhalla (edge.speed), suavizada (mediana de 5)
  lat: 43.2, lon: -2.9,// centro del tramo, sin redondear (uso interno, no sale a ningún servicio)
  via: "AP-68",        // referencia o nombre de la vía, para el informe
  v: undefined         // km/h OPCIONAL: si viene, manda sobre velocidadTramo (casos de paridad)
}
```

`clase`: `motorway`/`trunk` → autopista; si no, `urbana` cuando el límite es ≤ 50 o la vía es
`residential`/`service_other`/`unclassified`/`living_street`; si no, `nacional`.

## Velocidad de cada tramo (modos de conducción, decisión del usuario, 28-nov)

El campo «velocidad de crucero» pasó a ser un selector de cuatro modos, **Normal por defecto**. `velocidadModo(tr, { modo, crucero, menos = 0 })`
en `motor.js` (`MODOS = ["ahorro", "normal", "rapido", "personalizado"]`):
- Si `tr.v` existe → `tr.v` (manda en todos los modos y en la palanca).
- Límite efectivo = `tr.vLimite ?? LIMITE_SIN_DATO[tr.clase]` (120 / 90 / 50).
- **urbana**, en todos los modos menos Personalizado → `max(15, min(límite efectivo, tr.vEstimada ?? límite efectivo))`. Con Personalizado, la regla de siempre: `max(15, min(crucero, límite, vEstimada))`.
- **autopista y nacional**:
  - Ahorro → límite efectivo − 10 (10 km/h por debajo del límite).
  - Normal → límite efectivo.
  - Rápido → límite efectivo + 10 (**10 km/h por encima del límite en autovía y carretera**; la ciudad no cambia).
  - Personalizado → `min(crucero, límite efectivo) + max(0, crucero − 120)`. Hasta 120 km/h es el crucero con tope de siempre; por encima, el exceso sobre 120 se suma como margen a cada límite
    (crucero 130 → 130 donde el límite es 120, 110 donde es 100, 100 en una carretera de 90). **Rápido y Personalizado por encima de 120 superan el límite legal.**
- `menos` (solo la palanca «más despacio», ver Veredicto): resta esos km/h en cada tramo de autopista y nacional, sin bajar de 30 km/h; la ciudad no cambia.

`velocidadTramo(tr, crucero)` sigue intacta (`min(crucero, límite)` en autopista y nacional): la usan las pruebas de paridad con el Python y la rama «personalizado» hasta 120.
`simular` acepta `velocidad: { modo, crucero, menos }`; sin él, `crucero` suelto se toma como modo personalizado (llamadas de antes).

Entrada de `calcularViaje`: `modo` y, solo con Personalizado, `crucero` (30-150 km/h; fuera de Personalizado no se valida y queda `null`). Sin `modo`, un `crucero`
suelto es Personalizado y, sin ninguno, Normal. El formulario guardado lleva `valores.modo` y `valores.crucero` solo con Personalizado; uno antiguo con solo `crucero` se restaura como Personalizado.

Reparto por tipo de vía (28-nov): `repartoVia(tramos)` de `vista.js` suma los metros de cada `clase` y los escribe como
«312 km de autovía · 41 de carretera · 9 de ciudad» (`autopista` → autovía, `nacional` → carretera, `urbana` → ciudad; km redondeados a entero,
siempre en ese orden, sin las clases que redondean a 0). Sale en la tarjeta de cada trayecto (`textosTrayecto(t).reparto`) y en la línea de órdenes.

## Meteo

Objeto con método y metadatos, lo producen `meteo.js` o las pruebas:

```js
meteo.en(kmMitad, instanteMs) → { T: °C, v: km/h a 10 m, d: grados desde donde sopla, p: mm/h }
meteo.fuente       // "prevision" | "normal" | "manual"
meteo.orientativo  // true con normales (media de 10 años, decisión del usuario)
meteo.avisos       // string[] en castellano para el usuario (p. ej. «hora fuera de la previsión»)
```

Cada trayecto elige su fuente por **su** hora de salida: previsión si sale entre ahora y ahora + 15 días;
normales si sale más tarde; fecha pasada = error para el usuario. Si una hora pedida cae fuera de la
serie, se usa la más cercana **y se añade un aviso** (nunca en silencio).

## Motor

```js
masa(P, ocupantesExtra = 0, equipajeKg = 50)
  // P.masa_vacio (ya incluye 75 kg de conductor) + P.peso_ocupante × ocupantesExtra + equipajeKg
  // lanza Error si supera P.masa_maxima (2.520 kg)

simular({ tramos, P, velocidad /* { modo, crucero, menos } */ | crucero, meteo, salidaMs, soc0, masaKg,
          dT = 0, dVientoKmh = 0, factorConsumo = 1 }) → Resultado
  // misma física que simular() de calculadora.py; dT y dVientoKmh se suman a cada tramo
  // factorConsumo (usuario, 27-nov): 1 = C-HR+; 1,1 o 1,2 = coche que gasta un 10 o 20 % más.
  //   Multiplica la energía neta de cada tramo (e). Con 1 la paridad con el Python es exacta.

Resultado = {
  km, tCondH, kwh, kwh100, velMedia, socFin, socMin, kmSocMin,
  desglose: { aero, rodadura, pendiente, electronica, clima, frio_bateria },
  regenKwh, traccionKwh, subidaM, bajadaM,
  socNodo: number[],  // n+1 valores, % al inicio de cada tramo y al final
  kmNodo: number[],   // n+1 valores
  filas: [{ e, T, hw, v, lluvia, viento, vientoDesde, rumbo, alt }],
  salidaMs, llegadaMs
}

cruceSoc(res, umbral) → km del primer cruce por debajo de umbral, o null
```

## Veredicto (decisiones del usuario)

`veredicto.js`. Escenarios: **central** (meteo tal cual) y **adverso** (`dT = −5`, `dVientoKmh = +10`
de cara en todo el trayecto). En la pantalla el adverso se llama «con más frío y viento».

```js
evaluarTrayecto({ tramos, P, velocidad: { modo, crucero }, meteo, salidaMs, soc0, masaKg, minimo = 0, factorConsumo = 1 })
→ {
  central: Resultado, adverso: Resultado,
  veredicto: "sin_carga" | "recomendada" | "necesaria",
     // sin_carga: llega el adverso; recomendada: llega solo el central; necesaria: no llega ni el central
  hueco: number,                 // la falta del central: max(0, minimo − socFin, MARGEN_RUTA − socMin) (0 si llega)
  salirCon: { central, adverso },// % de salida que cumple las dos condiciones de «llegar» (puede pasar de 100)
  palancas: {                    // solo si veredicto ≠ sin_carga
    salirCon100: { socMinCentral, socFinCentral, socMinAdverso, socFinAdverso },   // saliendo al 100 %
    masDespacio: { menos: 10, socMinCentral, socFinCentral, socMinAdverso, socFinAdverso } // 10 km/h menos en cada tramo de autovía y carretera respecto del modo elegido
                                                             // (urbanos sin cambio); null si ningún tramo cambia (ruta solo urbana o `v` fija)
  }
}

evaluarViaje({ ida, vuelta? }) // vuelta.soc0 = socFin de la ida en cada escenario (central con central,
                               // adverso con adverso); devuelve { ida, vuelta } con el mismo formato
```

«Llegar» (decisión del usuario, 28-nov) = dos condiciones a la vez: al llegar `socFin ≥ minimo` (el del usuario; 0 si lo deja vacío) y en
ningún punto, llegada incluida, `socMin ≥ MARGEN_RUTA` (10 %, `contrato.js`). Así el mínimo del usuario solo cuenta al llegar y en el
camino basta el margen. La falta de un escenario es `max(0, minimo − socFin, MARGEN_RUTA − socMin)`: lo que hay que añadir a la salida.

## Ruta

```js
async obtenerTrayecto(origen, destino, { fetch = globalThis.fetch, cache } = {})
  // origen/destino: { lat, lon } sin redondear; el módulo redondea según «Privacidad»
  → { tramos, km, puntos: [[lat, lon]...] (para el mapa), sinLimiteKm, avisos: string[] }
```

Puntos intermedios («Pasando por», decisión del usuario, 27-nov): `opciones.por = [{ lat, lon, nombre? }]`, **como mucho 2**
(`MAX_POR` de `ruta.js`; más es `ErrorRuta`). En `/route` van como `locations` intermedias con `"type": "through"` (pasa por
ahí sin parar ni dar la vuelta; la respuesta sigue siendo una sola etapa, `legs[0]`: si llegaran varias, error).
`/trace_attributes`, la altitud y los tramos siguen sobre la forma completa. La clave de caché de ruta los incluye en
orden (`origen>p1>p2>destino`; sin puntos es la de siempre). Si no hay ruta (códigos 154, 170, 171, 442, 443) con puntos
intermedios, el `ErrorRuta` nombra el punto: con uno, ese; con dos, tras probar la ruta solo con el primero (`error.punto`
= 0 o 1). `calcularViaje(entrada)` admite `entrada.por` (mismo formato; solo para la **ida**, con «Solo ida» y con «Ida y
vuelta»: la vuelta va de destino a origen sin ellos); `trayectos[0].por` los devuelve con su nombre («Punto intermedio N»
si no lo tienen) y el título de la ida añade «· por A y B». El formulario guardado (`calcConsumo:formulario:v1`) lleva
`por` (lista de lugares, o null por campo vacío; opcional al leer).

Valhalla `https://valhalla1.openstreetmap.de`: `/route` (costing `auto`, sin ferris) y
`/trace_attributes` por POST (límites, clase, velocidad estimada). Máximo 1 petición por segundo.
Altitud (decisión del usuario, 27-nov noche): **Valhalla `/height`**, todos los nodos de 250 m en una
sola petición, misma regla de privacidad. **Reserva** si falla: Open-Meteo Elevation en lotes de 100
puntos, cada 500 m con interpolación (Open-Meteo cuenta 600 puntos por minuto y 10.000 al día por IP), y
caché de altitud por celda de 3 decimales (`calcConsumo:altitud:v1`), con aviso «altitud de reserva». Caché de rutas: memoria + localStorage (`calcConsumo:ruta:…`, como mucho 10 rutas). Una ruta con
ferri es un error para el usuario. Errores: `Error` con `mensaje` en castellano y
`servicio` (`"valhalla"` | `"altitud"`).

## Lugares

```js
async sugerir(texto, { fetch }) → [{ nombre, detalle, lat, lon, fuente: "photon" }]   // Photon
async buscar(texto, { fetch })  → [{ nombre, detalle, lat, lon, fuente: "nominatim" }] // 1/s
favoritos: listar(), guardar({ nombre, detalle, lat, lon }), renombrar(id, nombre), borrar(id),
           exportar() → texto JSON, importar(texto)   // clave calcConsumo:favoritos:v1
```

Solo España peninsular (sin Baleares, Canarias, Ceuta ni Melilla: no hay ruta sin ferri).

Además (añadido al cerrar T6): `describir(lat, lon, { fetch, aproximado })` (Nominatim reverse; manda
el punto a Nominatim, así que **la página solo lo llama cuando el usuario pulsa «Ver su dirección»**,
nunca al marcar o arrastrar la chincheta), `filtrarFavoritos(texto)`, `sugerir(…, { sesgo, signal })`,
`crearNominatim`, `crearFavoritos`, y en `mapa.js` `mostrarRuta(mapa, puntos)`. Errores con `mensaje`
y `servicio` (`"photon"` | `"nominatim"`). Photon no admite `lang=es`: los nombres llegan en la forma
local («Bizkaia»).

## Hora (añadido al cerrar T5)

Open-Meteo con `timezone=Europe/Madrid` pone a toda la respuesta el desfase de hoy, no el de cada día:
`meteo.js` pide `timeformat=unixtime`. La hora que teclea el usuario se convierte con
`instanteMadrid()` de `meteo.js`. Los avisos de `meteo` se completan al simular: leerlos después.
