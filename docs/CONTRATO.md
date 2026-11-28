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
| `js/carga.js` · `datos/cargadores.json` · `datos/curva_carga.json` | plan de paradas de carga (parte 2) y sus datos | parte 2 |
| `js/censo.js` · `tools/censo.mjs` · `datos/censo.json` · `datos/operadores.json` · `datos/censo_informe.txt` | censo oficial de puntos de recarga de toda España (parte 2) | parte 2 |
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

## Carga (parte 2)

Decisiones del usuario (28-nov-2026). Constantes en `contrato.js`: `RADIO_CARGADOR_KM = 3`, `RADIO_CARGA_DESTINO_KM = 10`, `FACTOR_DESVIO = 1.3`, `V_DESVIO_KMH = 40`,
`MIN_POR_PARADA = 10`, `PENALIZACION_PARADA_MIN = 20`, `MARGEN_EMPATE_MIN = 5`, `TOPE_CARGA = 80`, `EFICIENCIA_CARGA = 0.95`, `PAGOS` (con `directo` el primero), `PAGO_DEFECTO = "toyota_go"` y, sin ser decisión del usuario,
`MAX_PARADAS = 8` (tope de la búsqueda).

**Datos.** `datos/cargadores.json`: lista de `{ id, nombre, operador, lat, lon, via, potenciaKw (null = sin tope), tomasCc, precios:
{ toyota_go, toyota_active, toyota_activeplus, zunder_app, tesla_app, directo? } (€/kWh con IVA; null = esa forma de pago no vale ahí o no se conoce; `directo` solo existe si hay un precio directo publicado real),
fechaPrecios, … }`. `datos/curva_carga.json`: `puntos` = pares `[% de batería, kW que entrega el cargador]` de 0 a 100 cada 5 %. Se cargan con
`cargarDatosCarga(leerJson)` de `calculo.js` (la página, con `fetch`; la línea de órdenes, con `fs`).

**Batería con paradas.** **El plan se calcula con el escenario central, el tiempo previsto** (decisión del usuario, 28-nov: «Bilbao-Madrid con 1 parada y nunca menos del 10 %»; el margen del 10 %
hace de colchón frente al frío y el viento): `planificarViaje` pasa `escenario: t.evaluacion.central` y el `soc0` de la ida sale del central (`socNodo[0]`); `adverso` se sigue aceptando por
compatibilidad. La energía neta de cada tramo (`filas[i].e` del escenario elegido) NO depende del % de batería: `simular` solo recorta
a 100 % (`kwh = min(bateria, kwh − e)`). Por eso el trayecto se simula una vez (el escenario del plan) y el % con paradas se reconstruye sumando esas `e`
con el mismo recorte (`socNodos(e, bateria, soc0)`, igual que `socNodo` de `simular` con tolerancia 1e-9). No se vuelve a llamar a `simular`.
Simplificación: parar cambia la hora y, con ella, la meteo de los tramos siguientes; no se recalcula.

**Reglas.** Candidatos: cargadores (la lista revisada y el censo) a ≤ `RADIO_CARGADOR_KM` en línea recta del centro de algún tramo y con precio no nulo para la forma de pago. Nunca un cargador de menos de `POTENCIA_MIN_KW` (50 kW) ni sin dato de potencia, tampoco en la carga en el destino (usuario, 28-nov). Cada parada y cada alternativa muestran la potencia del cargador y su número de cargadores («360 kW · 14 cargadores»).
Posición = `km0` del tramo más cercano (la batería en ese punto es el nodo `idx`). Desvío = `2 × 1,3 × distancia` km; energía = km × consumo medio del
trayecto en el escenario del plan (el central); tiempo = km a 40 km/h. **Mitad del desvío antes y mitad después**: «llegas con» es el % en el cargador (tras la ida) y
la vuelta a la ruta se descuenta al salir. En ningún punto se baja del 10 %; a cada cargador se llega con ≥ 10 %; al destino, con `max(minimo, 10)`.
En cada parada se carga lo justo para la siguiente parada o el destino (hasta el % mínimo que cumple esas reglas, sin pasar de `TOPE_CARGA`).
Con tope 100 % las paradas que pasan del 80 % llevan `sobre80` y el plan `topeUsado: 100`. Una parada sin nada que cargar
no existe. **Elección (decisión del usuario, 28-nov; sustituye a «menos paradas primero»):** gana el plan de **menor tiempo total** (conducir + desvíos + cargar +
`MIN_POR_PARADA` = 10 min por parada; el mismo tiempo que se muestra en «viaje …»). Si varios planes quedan a `MARGEN_EMPATE_MIN` = 5 min o menos del mejor, gana el
que tiene **menos paradas del censo** (más de la lista revisada); si siguen iguales, menos paradas; después, el más barato (euros). **Elegir entre capas:** no se compara `minutosTotal` sino la **puntuación** `puntuacion(plan) = minutosTotal + (PENALIZACION_PARADA_MIN − MIN_POR_PARADA) × paradas`, es decir, cada parada
cuenta `PENALIZACION_PARADA_MIN` = 20 min (usuario, 28-nov: «Bilbao-Madrid 2 paradas ni hablar»: 10 de gestión que se muestran + 10 de preferir menos paradas); el tiempo mostrado sigue con 10 por parada.
El empate (`MARGEN_EMPATE_MIN`) se mide con la puntuación. **Tope de carga:** `buscarPlan` calcula el mejor plan con tope 80 % y el mejor con tope 100 % y elige por puntuación: el de 100 % solo gana
si mejora por más de `MARGEN_EMPATE_MIN` (una parada por encima del 80 %, más lenta, gana a dos al 80 % cuando ahorra tiempo y paradas; si solo uno de los dos existe, ese). **«Lo justo» en cada parada no cambia**:
el tiempo solo decide QUÉ paradas, no cuánto se carga en ellas.
Algoritmo (`buscar`): programación dinámica por capas; la capa k tiene el mejor tiempo con k paradas para cada estado (parada anterior, siguiente) **y para cada número
c de paradas del censo** (una etiqueta (c, t) se tira si otra del mismo estado tiene c' ≤ c y t' ≤ t), así que el desempate de la lista revisada se aplica también dentro
de una capa y no solo entre capas. Cada capa da, por cada c, su mejor plan completo; se elige entre todos con el criterio de arriba (por puntuación). Se miran las capas hasta `CAPAS_EXTRA` = 3
más allá de la primera con solución (y como mucho `MAX_PARADAS`): cada parada de más cuesta 10 min, y 3 más ya no compensan (es una cota práctica, no una demostración).
`preferir`, «Cambiar» y las alternativas siguen igual (las paradas elegidas a mano o conservadas se recalculan con «lo justo»).

**Carga.** `P(%) = min(curva interpolada linealmente, potenciaKw del cargador)`; a la batería llega `EFICIENCIA_CARGA` de eso. Tiempo de A % a B % =
integral en pasos de 0,25 % de `(Δ% × bateria_util / 100) / (0,95 × P)`. kWh facturados = kWh en la batería / 0,95; € = facturados × precio (a céntimos).
Con la curva de `datos/curva_carga.json` y sin tope, de 10 a 80 % salen 34,1 min.

**API de `js/carga.js`** (puro, sin DOM ni red):

```js
cercanos(tramos, cargadores) → [{ cargador, id, idx, km, distanciaKm, desvioKm }]   // por posición, sin mirar el pago
candidatos({ tramos }, cargadores, pago) → lo anterior con `precio`, solo los que valen con `pago`

planificar({ tramos, escenario, soc0, cargadores, curva, pago, minimo = 0, P, preferir?, cargaDestino? })
  // tramos: con lat/lon y km0 · escenario: Resultado de simular con el que se planifica, el central (filas[i].e, km, kwh, tCondH); `adverso` se acepta como sinónimo
  // soc0: % al salir · P: parámetros del coche (bateria_util) · preferir: ids de un plan anterior que se mantienen si siguen valiendo
→ { paradas: [{ cargador, id, enDestino, km, desvioKm, distanciaKm, precio, llegaPct, salePct, sobre80,
                kwhBateria, kwhFacturados, minutosCarga, minutosDesvio, euros }],
    llegadaPct, minutosConducir, minutosCargar, minutosDesvio, minutosGestion, minutosTotal, euros,
    topeUsado /* 80 | 100 | null */, salidaPct, kmTotal, cargaDestino, sinCargaDestino?,
    sinPlan? /* "sin_cargadores" (ninguno a ≤ 3 km) | "pago" (hay, pero ninguno vale con esa forma de pago) | "imposible" */ }
  // Sin paradas (el trayecto ya cumple las reglas, haya o no cargadores): paradas [], sin `sinPlan`, llegadaPct = lo que queda.

cambiarParada(plan, indice, idCargadorNuevo, args) → plan nuevo | null   // `args` = los de planificar; mismo tope; recalcula todas las paradas
alternativas(plan, indice, args) → [{ id, enDestino, cargador, km, desvioKm, precio, plan }]   // los que dejan un plan válido con el mismo número de paradas
minutosCarga({ curva, bateria, potenciaKw, desde, hasta }) · potenciaCarga(puntos, potenciaKw, pct) · socNodos(e, bateria, soc0)
```

**Viaje (`calculo.js`).** `planificarViaje(viaje, { cargadores, curva, P }, { pago, previo? }) → { pago, ida, vuelta | null }` sobre un viaje ya calculado (sin
servicios de ruta ni meteo). La ida sale con su batería; **la vuelta sale con `ida.llegadaPct`** (el % con el que acaba el plan de la ida, escenario central),
sea cual sea el veredicto de la vuelta sin paradas. Si la ida no tiene plan, la vuelta queda con `sinPlan: "ida"`. `cambiarParadaViaje(viaje, estado, id, indice, idNuevo, datos)`
y `alternativasViaje(viaje, estado, id, indice, datos)` operan sobre un trayecto; si cambia el % con el que acaba la ida, la vuelta se recalcula conservando sus paradas si aún valen.

**Censo oficial (decisión del usuario, 28-nov).** La lista revisada (`cargadores.json`, con sus precios y su tarjeta) **manda**; fuera de ella se usan las estaciones del censo de puntos de recarga de España (Punto de Acceso Nacional de la DGT, datos de MITECO; DATEX II v3, sin registro), marcadas **«sin revisar»** y con **precio aproximado por operador**. Las reglas del plan no cambian (50 kW mínimo, potencia y número de cargadores en cada parada, 3 km en ruta y 10 km en el destino, formas de pago).
- `tools/censo.mjs` (Node, no corre en el navegador): baja el fichero (`--fichero` lee uno local, también `.gz`; el de la DGT viene sin comprimir y `fetch` ya descomprime el gzip del transporte, así que no hay ZIP) y lo lee sin dependencias. Una estación = una instalación de la fuente con al menos un conector CCS de continua de 50 kW o más; las instalaciones **del mismo operador a ≤ 100 m se unen** (un aparcamiento dado de alta en varias); id = `censo-<código menor>`, posición = media de sus conectores CCS rápidos (5 decimales), `potenciaKw` = el máximo, `tomasCc` = los puntos de recarga distintos con algún CCS rápido, `actualizado` = la fecha más reciente. Quedan fuera los conectores de menos de 50 kW, los de alterna, CHAdeMO y los de continua «Tipo 2» (no CCS), y lo que cae fuera de España. **Se excluyen las estaciones a ≤ 150 m de un sitio de `cargadores.json`** (ahí manda la lista revisada). No escribe nada si la descarga parece rota (menos de 12.000 instalaciones, publicada hace más de 3 días o caída de más del 10 % frente al `censo.json` anterior; `--forzar` lo salta). Nunca modifica `cargadores.json` ni `operadores.json`.
- `datos/censo.json`: `{ fuente, url, licencia, publicado, version, generado, nota, estaciones: [{ id, nombre, operador (nuestra marca o, si no casa, el nombre de la fuente), lat, lon, potenciaKw, tomasCc, actualizado? }] }`, una estación por línea. `datos/censo_informe.txt`: informe de diferencias para revisar a mano (cifras, operadores sin casar, cada sitio revisado frente al censo, altas cerca de la ruta); la app no lo carga.
- `datos/operadores.json`: `{ fecha, fuente, nota, porDefecto: { toyota_go, toyota_active, toyota_activeplus }, operadores: [{ marca, codigos: ["ES*REP"], nombres: ["repsol soluciones"], aceptaToyota, inferido?, sitiosTabla, preciosAprox: { toyota_go, toyota_active, toyota_activeplus, zunder_app, tesla_app } }] }`. El operador del censo casa **por código** (el `ES*XXX` del censo) y, si no hay código o no está, por **nombre** (prefijo del nombre normalizado, por palabras). `aceptaToyota` = está entre los 38 operadores de la tarjeta Toyota (27-nov-2026). `preciosAprox`: la **media** de los precios conocidos de ese operador en la tabla de la tarjeta (27-nov-2026); una tarifa **ausente** en un operador de la tarjeta = sin precio conocido → `porDefecto` (la media de toda la tabla); `null` = esa forma de pago no vale (los `toyota_*` de los que no aceptan la tarjeta, como Tesla); `zunder_app` = 0,55 solo Zunder y `tesla_app` = 0,52 solo Tesla, como en `cargadores.json`. `inferido: true` = el estudio da el casamiento por inferencia (Charging Together SL → Iberdrola | bp pulse, Punto Recargas SL → Powerdot, The F Charging España → Powy). Un operador sin casar queda sin ningún precio: no vale con ninguna forma de pago. Los precios de `operadores.json` salen de los de `cargadores.json` (una prueba lo comprueba): si cambian los precios revisados, se regenera.
- `cargarDatosCarga` lee también `datos/censo.json` y `datos/operadores.json` (solo cuando se pide planificar: son unos 900 KB) y devuelve `{ cargadores, curva, censo, sinCenso? }`: `censo` son las estaciones ya como cargadores (`js/censo.js`: `precios` del operador para las cinco formas de pago, `sinRevisar: true`). Si falta alguno o no vale, `censo` queda vacío, `sinCenso` es `true` y el plan sigue con la lista revisada sola (`estado.sinCenso`; texto `AVISO_SIN_CENSO`). Los candidatos son `cargadores` + `censo`. **A igualdad de tiempo y coste gana la lista revisada**: en `carga.js` los candidatos de la misma posición van con los revisados primero y el planificador se queda con el primero que ve.
- Textos (`vista.js`): una parada o alternativa del censo lleva al final «· sin revisar» y su precio va con «≈» («≈ 23,40 €», «≈ 0,65 €/kWh»); en los totales, «≈» delante del coste si alguna parada es del censo; con un plan que use el censo, una línea fija bajo «Calculado con el tiempo previsto.» (`NOTA_CENSO`). Sin cargadores en la ruta: «No hay cargadores rápidos en esta ruta.». Los demás mensajes («de la lista…») no se han cambiado.
- Fuente y licencia: los datos son de MITECO (Registro de Puntos de Recarga, RIPREE), licencia Creative Commons Attribution 4.0 (ficha del recurso en el catálogo de datos abiertos de MITECO). El fichero del Punto de Acceso Nacional de la DGT dice «licencia y gratuito» con las condiciones del aviso legal de la DGT, que no fija fórmula de cita ni menciona CC BY (solo que no garantiza exactitud ni actualización). Atribución en el pie de `index.html`: «Puntos de recarga: Punto de Acceso Nacional de la DGT y MITECO (CC BY 4.0).»

**Carga en el destino (decisión del usuario, 28-nov).** Con las reglas normales, si la ida acaba con el 10 % la vuelta no llega a ningún cargador. Por eso, **solo en la
vuelta** (`args.cargaDestino = { lat, lon }` = el destino de la ida, que `argumentosPlan` de `calculo.js` pone), si no hay plan con las reglas normales (tope 80 % y, si no cabe, 100 %)
la primera parada es una carga en un cargador de la lista a ≤ `RADIO_CARGA_DESTINO_KM` (10 km; las paradas de ruta siguen en 3 km) del origen de la vuelta y con precio para la forma de pago. Excepción al margen solo para esa parada: llega con
`salida − energía de la media vuelta de desvío`, recortado a 0 (si queda por debajo de 0, no vale); se carga lo justo para seguir con las reglas normales (mismo tope) y el resto de la vuelta
se planifica como siempre. La elección es global, con el criterio de arriba (menor tiempo total, empate a ±5 min por menos paradas del censo, menos paradas y menos euros). Esa parada lleva
`enDestino: true` y `id = "destino:<id del cargador>"` (la clave con la que se identifica en `cambiarParada`/`alternativas`, para que una misma estación pueda ser también parada de ruta), y el plan,
`cargaDestino: true`. Sus «Cambiar» son los otros cargadores de destino; las demás paradas no ofrecen cargadores de destino. Si no hay ningún cargador a ≤ 10 km del destino con precio para el pago,
el plan sigue sin plan y lleva `sinCargaDestino: true` (texto: «Con los cargadores rápidos conocidos no se puede hacer este trayecto. No hay cargadores rápidos a menos de 10 km del destino.»). El desvío se cuenta igual (2 × 1,3 × distancia en línea recta) y se muestra si es ≥ 0,5 km.. Si la vuelta ya
tiene plan con las reglas normales, no se fuerza la carga en destino.

**Textos (`vista.js`).** `textosPlan(plan, { pago, id, kmTotal })` → `{ mensaje, vacio, paradas: [{ nombre, operador, detalle, texto }], totales }`;
`textoParada`, `textoTotales`, `textoAlternativa`, `nombrePago`, `NOTA_PLAN`. Llegada hacia abajo, hasta dónde se carga hacia arriba, kWh = los que entran en la batería.

**Pago directo en el cargador (decisión del usuario, 28-nov).** Clave `directo`, la primera de `PAGOS` y del selector «Cómo pagas» (el valor por defecto sigue siendo `toyota_go`), para quien no tiene la tarjeta Toyota.
Vale en todos los cargadores con operador conocido, Tesla incluido (cobra sin suscripción por su app). Precio (`precioDe(cargador, "directo")`): `precios.directo` si existe (solo con dato real
publicado); si no, `tesla_app` en un Tesla, `zunder_app` en un Zunder y `toyota_go` en los demás; en el censo, `preciosDeOperador` lo calcula igual (y el de por defecto si el operador no acepta la
tarjeta; un operador sin casar no vale). Es **siempre aproximado**: los planes llevan `precioAprox` (en cada parada y alternativa) y la vista pone «≈» en las paradas, las alternativas y el total, y
la nota `NOTA_DIRECTO`; la CLI acepta `--pago directo`.

**Avisos de los usuarios (decisión del usuario, 28-nov; sin servidor, solo `mailto:`).** `correoCargador` y `correoPropuesta` (`js/vista.js`) construyen la URL con `encodeURIComponent`; el destino es
`CORREO_DESARROLLO` = developer@zeanuri.com. En cada parada y cada alternativa, «Contar cómo funciona este cargador»: asunto «Calculadora de Consumo: experiencia en <nombre>»; cuerpo con los datos del cargador
(nombre, operador, id —el de la lista revisada o `censo-…`—, lat/lon con 5 decimales, «lista revisada» o «censo oficial (sin revisar)», potencia y cargadores que muestra la app, precio mostrado con su
forma de pago y «≈» si lo lleva, fecha) y una plantilla para rellenar (fecha de la carga, ¿funcionó?, cargadores funcionando/averiados, potencia máxima recibida y modelo de coche, % y minutos, precio
pagado y forma de pago, espera, otros). Al pie de la página, «Proponer un cargador que falta»: cuerpo guía (sitio, dirección o mapa, operador, potencia, nº de cargadores, precio). **Privacidad:** el
correo NO lleva origen, destino, favoritos ni nada del viaje; solo los datos del cargador y lo que escriba el usuario (frase en el pie: «Lo que cuentas se envía por tu correo; solo lleva los datos del
cargador y lo que escribas.»).

**Formulario.** El selector «Cómo pagas» se guarda en `valores.pago` de `calcConsumo:formulario:v1`; es opcional al leer (formularios anteriores) y un valor
que no es ninguna forma de pago se descarta.
