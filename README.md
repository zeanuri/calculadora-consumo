# Calculadora de Consumo

Coche de referencia: Toyota C-HR+ (factor de consumo 1); con la ficha «Mi coche» sirve para cualquier eléctrico de la lista.

Una página web que responde a una pregunta: **en este viaje, ¿hace falta cargar el coche?**

Pones origen, destino, fecha y hora, la batería con la que sales y cómo piensas conducir (Ahorro, Normal, Rápido o tu propia velocidad de crucero). La página calcula la ruta, mira el desnivel y el tiempo previsto, y dibuja cómo baja la batería. Para cada trayecto (ida y, si quieres, vuelta) dice una de tres cosas:

| Veredicto | Qué significa |
|-----------|---------------|
| **Sin carga** | Llegas con el tiempo previsto y también con más frío y viento. |
| **Carga recomendada** | Llegas con el tiempo previsto, pero no con más frío y viento. |
| **Carga necesaria** | No llegas ni con el tiempo previsto. |

«Con más frío y viento» es el mismo viaje con 5 °C menos y 10 km/h más de viento de cara en todo el trayecto. No incluye lluvia.

Cuando la carga no es «sin carga», la página muestra cuánto falta y dos formas de arreglarlo: salir con el 100 % o ir 10 km/h más despacio en autovía y carretera. «Llegar» es llegar al destino con al menos el porcentaje que pidas en «Llegar con al menos» (0 si lo dejas vacío) y no bajar del 10 % de batería en ningún punto del camino, la llegada incluida: el repostaje puede hacerse con ese 10 %, lo importante es no quedarse tirado.

**Es una estimación contrastada con viajes reales de otros dueños del C-HR+, con ajuste del factor de consumo para usarla con cualquier otro coche.** Es la parte 1 de la calculadora; la parte 2, «Planificar la carga», está más abajo.

## Cómo se usa

0. **Mi coche.** Lo primero, la página te pregunta qué coche tienes: **Marca → Modelo → Año → Versión**, elegidos de un listado cerrado de los coches eléctricos de batería matriculados en España desde 2020 con al menos 250 km de autonomía WLTP (datos de la DGT), **batería disponible** (kWh; es lo que la página toma como el 100 %), **carga rápida máxima** (kW) y **factor de consumo**. La primera vez no se ve el formulario del viaje: sale la ficha **vacía** (Modelo, Versión y Año desactivados hasta elegir el anterior), y con **Guardar mi coche** se queda en tu navegador. A partir de entonces arriba solo hay una línea («Mi coche: Toyota C-HR+ Electric 250 · 77 kWh · 4x2 (Advance) 2026 · 72 kWh · consumo 1 · carga hasta 150 kW») con el botón **Cambiar**. Ver «Mi coche» más abajo.
1. Escribe el origen y el destino. Salen primero tus favoritos (★) y después sugerencias de Photon cuando llevas tres letras. Con **Intro** o el botón **Buscar** se hace una búsqueda más precisa en Nominatim. También puedes marcar el punto en el mapa sin escribir nada y arrastrar la chincheta para afinarlo.
2. Si quieres que la ida pase por algún sitio, pulsa **+ Pasando por** (hasta 2 puntos; se rellenan igual que el origen y el destino, y se quitan con **× Quitar**). Solo cuentan en la ida, con «Solo ida» y con «Ida y vuelta»: la vuelta va de destino a origen sin pasar por ellos.
3. Elige «Ida y vuelta» o «Solo ida», y la fecha y la hora (hora de Madrid).
4. Pon la batería al salir, cómo conduces (ver más abajo), los ocupantes además del conductor y el equipaje.
5. Pulsa **Calcular**. Tarda unos segundos: la ruta de vuelta se pide después de la de ida.

Si falla un servicio, la página dice cuál y ofrece **Reintentar**. Si falla solo el tiempo, también ofrece calcular con 10 °C y sin viento.

### Pasando por

Con puntos intermedios, la ruta de ida va origen → punto 1 → punto 2 → destino, sin parar ni dar la vuelta en ellos. El título de la ida lo dice («por Lerma y Aranda») y, debajo de las tarjetas, aparece un mapa de la ruta de ida con los puntos marcados: A (origen), 1 y 2 (pasando por) y B (destino). En el mapa de cada campo, la chincheta lleva su número. Si no hay ruta pasando por un punto, el aviso nombra el punto (con dos, la página prueba antes la ruta sin el segundo para saber cuál falla). Un campo «Pasando por» que añades y no eliges es un error del formulario: elígelo o quítalo.

Servicio público y sus límites: el Valhalla público (valhalla1.openstreetmap.de) calcula como mucho 1.500 km de **suma en línea recta** entre origen, puntos intermedios y destino (Bilbao → Cádiz → Bilbao suma 1.603 km). Si te pasas, la página lo dice antes de pedir nada: «El servicio público de rutas no calcula trayectos tan largos…». Una ruta larga (más de 1.000 km por carretera, o con un punto intermedio que obliga a dar una vuelta a la manzana) se pide por trozos de 150 km, y el viaje tarda unos segundos más (una petición por segundo). Los límites medidos y su fuente, en `docs/CONTRATO.md` § Ruta.

### Favoritos

Pulsa «★ Mis favoritos» para renombrarlos, borrarlos, exportarlos a un fichero `.json` o importarlos desde uno. Los favoritos viven **solo en tu navegador**: si borras los datos del navegador, se pierden. El fichero exportado sirve de copia y para pasarlos a otro aparato.

### Cómo conduces

| Modo | Velocidad en autovía y carretera |
|------|----------------------------------|
| **Ahorro** | 10 km/h **por debajo** del límite |
| **Normal** (por defecto) | al límite |
| **Rápido** | 10 km/h **por encima del límite** |
| **Personalizado** | tu velocidad de crucero (30 a 150 km/h): hasta 120, con tope en el límite; **por encima de 120, superas el límite** en todas las vías salvo ciudad (con 130 vas a 130 donde el límite es 120, a 110 donde es 100 y a 100 en una carretera de 90) |

En ciudad no cambia nada con ningún modo: se va a la velocidad típica de la vía, con tope en el límite. Rápido y Personalizado por encima de 120 suponen **superar el límite legal**: la calculadora solo estima el consumo, no lo recomienda. El límite de cada tramo es el que da Valhalla; donde no hay dato se supone 120 en autovía y 90 en carretera.

La alternativa «Yendo 10 km/h más despacio en autovía y carretera» resta 10 km/h en cada tramo de autovía y carretera respecto del modo elegido (la ciudad no cambia, y ningún tramo baja de 30 km/h).

Cada trayecto dice, bajo la distancia y el tiempo, cuántos kilómetros son de autovía, de carretera y de ciudad («312 km de autovía · 41 de carretera · 9 de ciudad»).

### Mi coche

Cada coche necesita su configuración (la ficha es obligatoria: hasta que no la guardas no se ve el formulario del viaje), y se guarda en tu navegador (`localStorage`, clave `calcConsumo:coche:v1`; no sale a ningún servicio, salvo lo que se dice en «Privacidad»):

| Dato | Por defecto | Vale |
|------|-------------|------|
| Marca | Toyota | obligatoria, de 1 a 40 caracteres |
| Modelo | C-HR+ | obligatorio, de 1 a 40 caracteres |
| Versión | Electric 250 · 77 kWh · 4x2 | obligatoria, de 1 a 40 caracteres (la técnica; el acabado no cuenta) |
| Acabado (opcional) | Advance | solo si la versión tiene acabados en la lista propia (el Electric 250 de Toyota, Advance; el Electric 350 AWD-i, Spirit); se elige de una lista, no se escribe; solo sirve para reconocer tu coche: no cambia ningún cálculo |
| Año | 2026 | opcional, de 2000 a 2100; en la lista, uno de los años en que se matriculó esa versión |
| Batería disponible | 72 kWh | de 15 a 200 |
| Factor de consumo | 1 | de 0,5 a 2 |
| Potencia máxima de carga rápida | 150 kW | de 20 a 400 |

- **Batería disponible** es lo que la calculadora toma como el 100 %: el veredicto, los porcentajes y la parte 2 se calculan sobre ella.
- **Factor de consumo**: 1 = gasta como un C-HR+; 1,1 = un 10 % más; 0,9 = un 10 % menos (multiplica la energía que gasta cada tramo; no cambia lo que recupera en las bajadas). Antes era un campo del formulario de cada viaje; el que tuvieras guardado (si no tenías ficha y era distinto de 1) aparece ya escrito en la ficha, para que lo guardes con ella. Si no es 1, el resultado lo dice: «Coche: Toyota C-HR+ Electric 350 AWD-i · 77 kWh · 4x4 2026, consumo ×1,17.»
- **Potencia máxima de carga rápida** escala la curva de carga del C-HR+ (150 kW como máximo): con 300 kW se carga en la mitad de tiempo y con 100 kW, en más. El tope de cada cargador sigue mandando.
- El resto de la física (masa, resistencia al aire…) sigue siendo la del C-HR+: el factor es lo que adapta el consumo de otro coche.
- Un dato que falta o no vale en lo guardado se sustituye por el de por defecto; si lo escribes tú fuera de rango, la ficha te lo dice y no guarda. Al cambiar de coche se quita el resultado que hubiera en pantalla.

**Elegir tu coche.** Eliges Marca, Modelo, Año y Versión de la lista (el año primero: la versión solo ofrece las que se matricularon ese año, con los años en que se vende cada una, «· 2021–2023» o «· desde 2026»; y, si la versión tiene acabados, el Acabado, opcional); la versión sale con su nombre comercial si lo tenemos («Electric 250 · 77 kWh · 4x2») o con sus datos técnicos («4x4 · 250 kW · 510 km»; la tracción solo si se sabe). La ficha rellena la batería, la carga rápida y el **factor de consumo** (consumo WLTP de esa versión ÷ 134 Wh/km del C-HR+, entre 0,5 y 2), que no se edita; si por tu experiencia tu coche gasta distinto, el **ajuste** (×0,75 a ×1,25 en saltos de 0,05) lo multiplica («Factor usado: 1,17 × 0,95 = 1,11»; con otra versión vuelve a ×1). Batería y carga sí puedes corregirlas. Debajo sale de dónde viene cada dato: **propio** (revisado), **de la DGT** (el factor), **aproximado de Open EV Data** (batería y carga; compruébalas) o **«escríbela tú»** si no hay dato: en ese caso el campo se queda vacío y «Guardar» no deja pasar sin ponerlo. **La lista es cerrada: quien no está en ella no puede usar la calculadora.** «Mi coche no está» lo dice («Tu coche no está en la lista. Mientras no se incluya, la calculadora no está disponible para él.») y ofrece **«Proponer un coche que falta»**, que abre un correo a developer@zeanuri.com con una plantilla (marca, modelo, versión, año, acabado, autonomía WLTP y, si lo sabes, batería y carga; solo entran coches con al menos 250 km WLTP). Las fichas guardadas antes (texto libre) y las de un coche que ya no está en la lista dejan de valer: hay que volver a elegir. Si la lista no carga, la página lo dice y no se puede usar hasta recargar.

**Qué coches entran.** Todos tienen autonomía y consumo WLTP publicados y al menos 250 km de autonomía WLTP (decisión del usuario, 28-nov-2026; sin corte por kW, porque la potencia de la DGT no es comparable entre marcas). Un grupo sin WLTP en la DGT se descarta si su modelo tiene otros grupos con ella; si el modelo no tiene ninguno, solo entra si una web oficial del fabricante da la cifra (con un intervalo, el extremo más desfavorable; hoy han entrado nueve: ID. Buzz Pro LR, GTX LR y 4MOTION LR, tres Cayenne, Eclipse Cross EV, EQS 500 4MATIC y Denza Z9GT) y, si no, se descarta. El informe `datos/vehiculos_es_informe.txt` cuenta cada caso.

Los datos de la lista son los **microdatos de matriculaciones de la DGT** (condiciones de reutilización de [datos.gob.es](https://datos.gob.es/avisolegal): cita de la fuente y fecha de la última actualización, que salen en el pie) cruzados, para batería y carga, con [Open EV Data](https://github.com/KilowattApp/open-ev-data) (MIT) y con una lista propia revisada (hoy, las dos versiones del C-HR+). **Regenerar** (a mano, sin tarea mensual; ~30 s con la caché llena, la primera vez unos 0,8 GB): `node tools/matriculaciones.mjs` baja los meses desde 2020-01 a una caché fuera del repo (`--cache`), escribe `datos/vehiculos_es.json` (~290 KB) y `datos/vehiculos_es_informe.txt` (meses leídos y los que la DGT no publica, grupos, descartes, cruces, tracción); después hay que poner la nueva fecha de «datos hasta» en el pie de `index.html`. `datos/coches_propios.json` se edita a mano y manda sobre todo; `node tools/coches.mjs` regenera `datos/coches.json` (Open EV Data, la fuente del cruce).

## Planificar la carga (parte 2)

Si algún trayecto sale con «carga recomendada» o «carga necesaria», aparece el botón **Planificar la carga**. La página propone las paradas, trayecto por trayecto, **con el tiempo previsto** (el escenario central; el margen del 10 % hace de colchón frente al frío y el viento), y cada parada tiene un botón **Cambiar** con los otros cargadores que valen en su lugar; al elegir uno, recalcula. Reglas: se llega a cada cargador con al menos el 10 %, en ningún punto se baja del 10 %, al destino se llega con lo que pidas en «Llegar con al menos» (o el 10 %) y en cada parada se carga lo justo para llegar a la siguiente, sin pasar del 80 % (solo si no cabe ningún plan, hasta el 100 %, y lo dice). Gana el plan de menor puntuación: el tiempo total (conducir, desvíos, cargar y 10 min de gestión por parada, que es el que se muestra) más 10 min más por parada, para preferir pocas paradas (cada parada cuenta 20 min al elegir; Bilbao-Madrid con 1 parada, no con 2). Cargar por encima del 80 % solo vale si mejora el plan por más de 5 min. Si dos planes quedan a 5 min o menos, gana el que tiene menos paradas del censo (más de la lista revisada) y, si siguen iguales, el de menos paradas y el más barato. En ida y vuelta, la vuelta sale con la batería con la que acaba la ida. Si con eso la vuelta no tiene plan (por ejemplo, sale con el 10 % y no llega a ningún cargador), su primera parada es una **carga en el destino, antes de volver**: un cargador de la lista a 10 km o menos del destino (el desvío se cuenta), al que se puede llegar por debajo del 10 % por el desvío (no por debajo del 0 %). Si no hay ninguno cerca del destino, la página lo dice.

**Cómo pagas** (se guarda con el formulario): Pago directo en el cargador (para quien no tiene la tarjeta Toyota; el primero de la lista), Tarjeta Toyota Go (por defecto), Tarjeta Toyota Active, Tarjeta Toyota Active+, App de Zunder o App de Tesla. El **pago directo** vale en todos los cargadores de operador conocido, Tesla incluido (cobra sin suscripción por su app), y su precio es **siempre aproximado** (con «≈» en las paradas y en el total): el precio directo publicado si la lista revisada lo trae (`precios.directo`, solo con dato real) y, si no, el de la tarjeta Toyota Go de ese operador (en Tesla y en Zunder, el de su app). Con cada otra forma solo valen los cargadores con precio para ella: la tarjeta Toyota no vale en Tesla, con la app de Tesla solo valen los Supercargadores y con la de Zunder, los Zunder.

Los cargadores son, primero, una **lista revisada** de 29 sitios de carga rápida de la ruta Bilbao-Madrid (`datos/cargadores.json`, con precio y tarjeta comprobados) y, fuera de ella, el **censo oficial de puntos de recarga de toda España** (`datos/censo.json`: Punto de Acceso Nacional de la DGT y MITECO; estaciones con un CCS de 50 kW o más, sin las que están a 150 m o menos de la lista revisada). Las del censo salen marcadas «sin revisar» y con **precio aproximado** (≈): la media de lo que se sabe de su operador en la tarjeta Toyota (`datos/operadores.json`), o un precio por defecto si no se sabe nada de él; los operadores que no se reconocen no valen con ninguna forma de pago. A igualdad de tiempo y coste gana la lista revisada. Si `censo.json` no está o falla, la página sigue con la lista revisada sola y lo dice. Cuentan los que están a 3 km o menos de la ruta, con el desvío (2 × 1,3 × distancia en línea recta, a 40 km/h) en energía y tiempo. **Los precios (€/kWh con IVA) son de la fecha que cada cargador lleva en `fechaPrecios`**: Toyota, 27-nov-2026; Zunder y Tesla, marzo de 2026. Cambian: compruébalos en el cargador. La carga sigue la curva de `datos/curva_carga.json` (estimada, del C-HR+ de 77 kWh; unos 34 min de 10 a 80 %) y a la batería llega el 95 % de lo que entrega el cargador. Es una estimación: no incluye colas, cargadores averiados ni que parar cambia la hora y, con ella, el tiempo de los tramos siguientes.

**Regenerar el censo** (cada mes; unos segundos con red): `node tools/censo.mjs` baja el fichero de la DGT, escribe `datos/censo.json` y un informe de diferencias con la lista revisada en `datos/censo_informe.txt`, y **nunca modifica** `cargadores.json` ni `operadores.json`; si la descarga parece rota (pocas instalaciones, fecha vieja, caída de más del 10 %) no escribe nada. `--fichero` lee un fichero local y `--ayuda` explica las opciones.

En el plan de cada trayecto, debajo de las paradas, **«Abrir en Google Maps»** abre el recorrido (origen, paradas de carga y «Pasando por» en su orden, y destino) en Google Maps, en otra pestaña o en la app del móvil. Con más de tres paradas Google no admite el recorrido en un solo enlace en el móvil, y se parte en botones «Google Maps: tramo 1 (hasta …)», «tramo 2 …», que empalman uno con otro. Se usan las coordenadas del cargador.

Desde la terminal: `--planificar` y `--pago directo|toyota_go|toyota_active|toyota_activeplus|zunder_app|tesla_app` (ver abajo).

## De dónde salen los datos

| Dato | Servicio |
|------|----------|
| Ruta, límites de velocidad y tipo de vía | [Valhalla](https://valhalla.openstreetmap.de/) (servidor público de FOSSGIS), sobre datos de OpenStreetMap |
| Altitud (cada 250 m de ruta) | Valhalla (`/height`); de reserva, [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) cada 500 m |
| Tiempo: previsión hasta 15 días | Open-Meteo |
| Tiempo más allá de 15 días | Media de los últimos 10 años de Open-Meteo, rotulada como orientativa |
| Sugerencias al escribir | [Photon](https://photon.komoot.io/) (komoot) |
| Búsqueda precisa y dirección de un punto | [Nominatim](https://nominatim.org/) |
| Mapa | Teselas de [OpenStreetMap](https://www.openstreetmap.org/copyright) (© colaboradores, ODbL), con [Leaflet](https://leafletjs.com/) incluido en `vendor/` |
| Parámetros del coche | `datos/vehiculo.json`, cada uno con su fuente y su incertidumbre |
| Cargadores, precios y curva de carga | `datos/cargadores.json` y `datos/curva_carga.json`, con su fuente y fecha (no se pide nada a ningún servicio); `datos/censo.json` y `datos/operadores.json` (censo oficial y su tabla de precios aproximados) |

Son servicios públicos y gratuitos: la página respeta sus límites (una petición por segundo a Valhalla y a Nominatim, sin autocompletar en Nominatim) y, aun así, pueden fallar o ir lentos.

## Qué modela y qué no (límites)

El modelo suma, tramo a tramo (250 m), la resistencia del aire (con el viento de cara o de cola según el rumbo), la rodadura (con más resistencia si llueve), la pendiente, la electrónica, la climatización y la pérdida de la batería con frío, y descuenta lo que se recupera en las bajadas.

- **Contrastado, no ajustado**: el 27-nov-2026 se comparó el modelo con siete tramos reales de dos C-HR+ de otros dueños. El porcentaje de batería gastado cuadra con un error medio del 2-4 % (algo pesimista); el consumo en kWh/100 km sale de media un 9 % por encima del que marca el ordenador del coche. Ningún parámetro está ajustado con un coche concreto: lee los resultados como una banda, no como una cifra exacta.
- **Velocidad**: la del modo elegido, sobre el límite de cada tramo (en tramos urbanos, con tope en la velocidad típica de la vía): Rápido y los cruceros de más de 120 km/h **superan el límite**. Sin tráfico, sin aceleraciones ni semáforos.
- **Fijos**: calefacción normal, neumáticos normales, sin paradas.
- **Viento**: solo la componente de cara o de cola; el viento lateral se ignora. Más allá de 15 días el viento medio sale casi en calma.
- **Altitud**: la de Valhalla en cada punto de 250 m; si Valhalla falla, Open-Meteo cada 500 m. Contrastada el 27-nov-2026 con el modelo oficial del IGN (MDT de 5 m) en 516 puntos entre Bilbao y Burgos: Valhalla se desvía 3,5 m de media y su desnivel acumulado (suavizado a 1 km) queda a menos de un 2 % del IGN; Open-Meteo, 6,3 m y un 5-12 % de más. En autovía el desnivel de cada tramo se recorta a un 7 %.
- **Rutas**: solo la España peninsular y solo por carretera (sin ferris); como mucho 1.500 km de suma en línea recta entre origen, puntos intermedios y destino (límite del servidor público de Valhalla). La ruta de vuelta es la que calcula Valhalla de destino a origen, que puede ser otra distinta a la de ida.
- **Cifras de las alternativas**: «Saliendo con el 100 %…» y «Yendo 10 km/h más despacio…» dan el punto más bajo de la batería en ese trayecto, no el valor final.
- **Hora**: las horas son de Madrid (con cambio de hora). La vuelta puede salir antes de que termine la ida; la página avisa.

## Privacidad

No hay cuenta, ni servidor propio, ni analítica. Todo el cálculo ocurre en tu navegador.

En cada parada y en cada alternativa hay un enlace **«Contar cómo funciona este cargador»** y, al pie, **«Proponer un cargador que falta»**: abren tu programa de correo (`mailto:` a developer@zeanuri.com) con el cuerpo ya empezado. Lo enviarás tú, desde tu correo; el cuerpo solo lleva los datos del cargador (nombre, operador, id, posición, potencia, cargadores, precio mostrado y fecha), el nombre de tu coche («Marca Modelo Versión») y su potencia máxima de carga en la línea «modelo de coche» (para saber con qué coche se probó) y lo que escribas: **nunca el origen, el destino, los favoritos ni nada de tu viaje** (ni la batería ni el factor de tu ficha).

- **Se guarda en tu navegador** (`localStorage`, claves que empiezan por `calcConsumo:`): favoritos, tu coche («Mi coche»), último formulario, y cachés de ruta y altitud.
- **Se envía a servicios de terceros**:
  - lo que escribes en Origen, Destino y los puntos «Pasando por», a Photon mientras escribes y a Nominatim si pulsas «Buscar» o Intro;
  - los puntos de la ruta, a Valhalla y a Open-Meteo, con 3 decimales (unos 100 m) a 2 km o menos del origen, del destino y de cada punto intermedio y con 4 en el resto; las coordenadas de los puntos intermedios van a Valhalla con 3 decimales, y sus nombres no salen de tu navegador; la previsión, con 2 decimales (unos 1.000 m);
  - si pulsas «Abrir en Google Maps», el recorrido (origen, paradas y destino) se envía a Google; el enlace se construye al pulsar, no antes;
  - al marcar o arrastrar la chincheta **no se envía nada** a ningún buscador; solo si pulsas «Ver su dirección» se manda ese punto a Nominatim;
  - el mapa descarga de OpenStreetMap las teselas de la zona que miras (se puede acercar hasta ver el portal); el mapa de la ruta de ida (solo si hay puntos intermedios) las descarga de toda la zona que ocupa la ruta.
- No se carga ninguna tipografía ni recurso de terceros aparte de lo anterior.

## Pruebas y línea de órdenes

Hace falta Node 24 o posterior. No hay dependencias que instalar.

```sh
node --test "tests/*.test.mjs"
```

Las pruebas no usan la red: los servicios se sustituyen por respuestas reales grabadas y por dependencias falsas.

La misma calculadora, desde la terminal:

```sh
node cli/calcular.mjs --origen "43.2627,-2.9349" --destino "42.3407,-3.7048" \
  --salida "2026-12-01 08:00" --vuelta "2026-12-01 17:00" \
  [--por "42.9,-3.0,Orduña"] [--por "42.6,-3.3"] \
  [--soc 95] [--modo normal | --crucero 120] [--ocupantes 0] [--equipaje 50] [--minimo 0] \
  [--factor 1] [--ajuste 1] [--bateria 72] [--carga-max 150] [--marca M] [--modelo M] [--version V] [--coche "nombre"] \
  [--tramos tramos.json] [--planificar [--pago toyota_go]]
```

`--modo ahorro|normal|rapido` elige el modo de conducción (por defecto, normal); `--crucero N` es el modo personalizado y no se combina con `--modo`. `--minimo N` es la batería mínima al llegar al destino (en el camino rige siempre el 10 %). Imprime, por trayecto, los kilómetros (con su reparto por tipo de vía), el tiempo, el veredicto, el porcentaje de llegada en los dos escenarios, la fuente del tiempo y los avisos. Un punto puede llevar nombre: `"43.2627,-2.9349,Bilbao"`. `--por` añade un punto intermedio de la ida (repetible, **hasta 2 veces**; con 3 da error antes de pedir nada): van en el orden en que se escriben, valen con y sin `--vuelta`, y la vuelta no pasa por ellos. Tu coche, como la ficha «Mi coche» de la página (sin estos flags, el C-HR+): `--bateria N` (kWh disponibles, de 15 a 200; por defecto 72), `--factor N` (consumo, de 0,5 a 2; 1 = como un C-HR+, 1,1 = un 10 % más), `--ajuste N` (ajuste por tu experiencia, uno de 0,75 a 1,25 en saltos de 0,05; multiplica el factor; por defecto 1), `--carga-max N` (kW máximos de carga rápida, de 20 a 400; por defecto 150: escala la curva de carga) y, solo para el texto, `--marca`, `--modelo` y `--version` (de 1 a 40 caracteres; con factor distinto de 1 se imprime «Coche: Marca Modelo Versión, consumo ×1,1.») o `--coche "nombre"` (texto libre); un valor fuera de rango es un error. `--planificar` añade el plan de paradas de carga de cada trayecto (con los mismos textos que la página) y `--pago` elige cómo pagas (por defecto, `toyota_go`; solo vale con `--planificar`). Con `--tramos` vuelca cada tramo con la meteo usada, para compararlo con otras implementaciones. Las horas son de Madrid.

Para ver la página en local, sirve la carpeta con cualquier servidor estático (los módulos ES no funcionan desde `file://`):

```sh
python -m http.server 8000
```

y abre `http://localhost:8000/`.

## Estructura

- `index.html`, `css/app.css`, `js/app.js`: la página.
- `js/formulario.js`: guardado y lectura del último formulario (sin DOM). `js/coches.js`: búsqueda de coche (índice y relleno, puro). `js/coche.js`: la ficha «Mi coche» (marca, modelo y versión; lectura tolerante, validación, batería y curva de carga escaladas, migración del factor; sin DOM). `js/calculo.js`: calcula un viaje (usado por la página y la línea de órdenes). `js/vista.js`: textos y cifras de pantalla. `js/grafico.js`: el gráfico.
- `js/navegacion.js`: enlaces de «Abrir en Google Maps» (puro, sin DOM ni red).
- `js/motor.js`, `js/veredicto.js`: la física y el veredicto. `js/carga.js`: el plan de paradas (puro, sin DOM ni red). `js/ruta.js`, `js/meteo.js`, `js/lugares.js`, `js/mapa.js`: los servicios y el mapa.
- `datos/vehiculo.json`: parámetros del coche. `datos/vehiculos_es.json` y `datos/vehiculos_es_informe.txt`: el listado de la ficha (DGT, los genera `tools/matriculaciones.mjs`); `datos/coches_propios.json`: nombres comerciales propios; `datos/coches.json` y `datos/coches_informe.txt`: Open EV Data, fuente del cruce (`tools/coches.mjs`). `datos/cargadores.json`, `datos/curva_carga.json`: cargadores revisados de la ruta Bilbao-Madrid y curva de carga; `datos/censo.json`, `datos/operadores.json` y `datos/censo_informe.txt`: censo oficial de toda España, su tabla de operadores y el informe de diferencias (los genera `tools/censo.mjs`, salvo `operadores.json`). `docs/CONTRATO.md`: formas de datos compartidas entre módulos.
- `tests/`: pruebas; `tests/grabadas/` y `tests/casos/`: respuestas reales grabadas y casos congelados.
