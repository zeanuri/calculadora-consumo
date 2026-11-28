# Calculadora de Consumo · Toyota C-HR+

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

1. Escribe el origen y el destino. Salen primero tus favoritos (★) y después sugerencias de Photon cuando llevas tres letras. Con **Intro** o el botón **Buscar** se hace una búsqueda más precisa en Nominatim. También puedes marcar el punto en el mapa sin escribir nada y arrastrar la chincheta para afinarlo.
2. Si quieres que la ida pase por algún sitio, pulsa **+ Pasando por** (hasta 2 puntos; se rellenan igual que el origen y el destino, y se quitan con **× Quitar**). Solo cuentan en la ida, con «Solo ida» y con «Ida y vuelta»: la vuelta va de destino a origen sin pasar por ellos.
3. Elige «Ida y vuelta» o «Solo ida», y la fecha y la hora (hora de Madrid).
4. Pon la batería al salir, cómo conduces (ver más abajo), los ocupantes además del conductor y el equipaje.
5. Pulsa **Calcular**. Tarda unos segundos: la ruta de vuelta se pide después de la de ida.

Si falla un servicio, la página dice cuál y ofrece **Reintentar**. Si falla solo el tiempo, también ofrece calcular con 10 °C y sin viento.

### Pasando por

Con puntos intermedios, la ruta de ida va origen → punto 1 → punto 2 → destino, sin parar ni dar la vuelta en ellos. El título de la ida lo dice («por Lerma y Aranda») y, debajo de las tarjetas, aparece un mapa de la ruta de ida con los puntos marcados: A (origen), 1 y 2 (pasando por) y B (destino). En el mapa de cada campo, la chincheta lleva su número. Si no hay ruta pasando por un punto, el aviso nombra el punto (con dos, la página prueba antes la ruta sin el segundo para saber cuál falla). Un campo «Pasando por» que añades y no eliges es un error del formulario: elígelo o quítalo.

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

### Factor de consumo

1 es un C-HR+. Pon 1,1 o 1,2 para un coche que gasta un 10 o un 20 % más (multiplica la energía que gasta cada tramo; no cambia lo que recupera en las bajadas).

## Planificar la carga (parte 2)

Si algún trayecto sale con «carga recomendada» o «carga necesaria», aparece el botón **Planificar la carga**. La página propone las paradas, trayecto por trayecto, **con el tiempo previsto** (el escenario central; el margen del 10 % hace de colchón frente al frío y el viento), y cada parada tiene un botón **Cambiar** con los otros cargadores que valen en su lugar; al elegir uno, recalcula. Reglas: se llega a cada cargador con al menos el 10 %, en ningún punto se baja del 10 %, al destino se llega con lo que pidas en «Llegar con al menos» (o el 10 %) y en cada parada se carga lo justo para llegar a la siguiente, sin pasar del 80 % (solo si no cabe ningún plan, hasta el 100 %, y lo dice). Gana el plan de menor puntuación: el tiempo total (conducir, desvíos, cargar y 10 min de gestión por parada, que es el que se muestra) más 10 min más por parada, para preferir pocas paradas (cada parada cuenta 20 min al elegir; Bilbao-Madrid con 1 parada, no con 2). Cargar por encima del 80 % solo vale si mejora el plan por más de 5 min. Si dos planes quedan a 5 min o menos, gana el que tiene menos paradas del censo (más de la lista revisada) y, si siguen iguales, el de menos paradas y el más barato. En ida y vuelta, la vuelta sale con la batería con la que acaba la ida. Si con eso la vuelta no tiene plan (por ejemplo, sale con el 10 % y no llega a ningún cargador), su primera parada es una **carga en el destino, antes de volver**: un cargador de la lista a 10 km o menos del destino (el desvío se cuenta), al que se puede llegar por debajo del 10 % por el desvío (no por debajo del 0 %). Si no hay ninguno cerca del destino, la página lo dice.

**Cómo pagas** (se guarda con el formulario): Pago directo en el cargador (para quien no tiene la tarjeta Toyota; el primero de la lista), Tarjeta Toyota Go (por defecto), Tarjeta Toyota Active, Tarjeta Toyota Active+, App de Zunder o App de Tesla. El **pago directo** vale en todos los cargadores de operador conocido, Tesla incluido (cobra sin suscripción por su app), y su precio es **siempre aproximado** (con «≈» en las paradas y en el total): el precio directo publicado si la lista revisada lo trae (`precios.directo`, solo con dato real) y, si no, el de la tarjeta Toyota Go de ese operador (en Tesla y en Zunder, el de su app). Con cada otra forma solo valen los cargadores con precio para ella: la tarjeta Toyota no vale en Tesla, con la app de Tesla solo valen los Supercargadores y con la de Zunder, los Zunder.

Los cargadores son, primero, una **lista revisada** de 29 sitios de carga rápida de la ruta Bilbao-Madrid (`datos/cargadores.json`, con precio y tarjeta comprobados) y, fuera de ella, el **censo oficial de puntos de recarga de toda España** (`datos/censo.json`: Punto de Acceso Nacional de la DGT y MITECO; estaciones con un CCS de 50 kW o más, sin las que están a 150 m o menos de la lista revisada). Las del censo salen marcadas «sin revisar» y con **precio aproximado** (≈): la media de lo que se sabe de su operador en la tarjeta Toyota (`datos/operadores.json`), o un precio por defecto si no se sabe nada de él; los operadores que no se reconocen no valen con ninguna forma de pago. A igualdad de tiempo y coste gana la lista revisada. Si `censo.json` no está o falla, la página sigue con la lista revisada sola y lo dice. Cuentan los que están a 3 km o menos de la ruta, con el desvío (2 × 1,3 × distancia en línea recta, a 40 km/h) en energía y tiempo. **Los precios (€/kWh con IVA) son de la fecha que cada cargador lleva en `fechaPrecios`**: Toyota, 27-nov-2026; Zunder y Tesla, marzo de 2026. Cambian: compruébalos en el cargador. La carga sigue la curva de `datos/curva_carga.json` (estimada, del C-HR+ de 77 kWh; unos 34 min de 10 a 80 %) y a la batería llega el 95 % de lo que entrega el cargador. Es una estimación: no incluye colas, cargadores averiados ni que parar cambia la hora y, con ella, el tiempo de los tramos siguientes.

**Regenerar el censo** (cada mes; unos segundos con red): `node tools/censo.mjs` baja el fichero de la DGT, escribe `datos/censo.json` y un informe de diferencias con la lista revisada en `datos/censo_informe.txt`, y **nunca modifica** `cargadores.json` ni `operadores.json`; si la descarga parece rota (pocas instalaciones, fecha vieja, caída de más del 10 %) no escribe nada. `--fichero` lee un fichero local y `--ayuda` explica las opciones.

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
- **Rutas**: solo la España peninsular y solo por carretera (sin ferris). La ruta de vuelta es la que calcula Valhalla de destino a origen, que puede ser otra distinta a la de ida.
- **Cifras de las alternativas**: «Saliendo con el 100 %…» y «Yendo 10 km/h más despacio…» dan el punto más bajo de la batería en ese trayecto, no el valor final.
- **Hora**: las horas son de Madrid (con cambio de hora). La vuelta puede salir antes de que termine la ida; la página avisa.

## Privacidad

No hay cuenta, ni servidor propio, ni analítica. Todo el cálculo ocurre en tu navegador.

En cada parada y en cada alternativa hay un enlace **«Contar cómo funciona este cargador»** y, al pie, **«Proponer un cargador que falta»**: abren tu programa de correo (`mailto:` a developer@zeanuri.com) con el cuerpo ya empezado. Lo enviarás tú, desde tu correo; el cuerpo solo lleva los datos del cargador (nombre, operador, id, posición, potencia, cargadores, precio mostrado y fecha) y lo que escribas: **nunca el origen, el destino, los favoritos ni nada de tu viaje**.

- **Se guarda en tu navegador** (`localStorage`, claves que empiezan por `calcConsumo:`): favoritos, último formulario, y cachés de ruta y altitud.
- **Se envía a servicios de terceros**:
  - lo que escribes en Origen, Destino y los puntos «Pasando por», a Photon mientras escribes y a Nominatim si pulsas «Buscar» o Intro;
  - los puntos de la ruta, a Valhalla y a Open-Meteo, con 3 decimales (unos 100 m) a 2 km o menos del origen, del destino y de cada punto intermedio y con 4 en el resto; las coordenadas de los puntos intermedios van a Valhalla con 3 decimales, y sus nombres no salen de tu navegador; la previsión, con 2 decimales (unos 1.000 m);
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
  [--soc 95] [--modo normal | --crucero 120] [--ocupantes 0] [--equipaje 50] [--minimo 0] [--factor 1] \
  [--tramos tramos.json] \n  [--planificar [--pago toyota_go]]
```

`--modo ahorro|normal|rapido` elige el modo de conducción (por defecto, normal); `--crucero N` es el modo personalizado y no se combina con `--modo`. `--minimo N` es la batería mínima al llegar al destino (en el camino rige siempre el 10 %). Imprime, por trayecto, los kilómetros (con su reparto por tipo de vía), el tiempo, el veredicto, el porcentaje de llegada en los dos escenarios, la fuente del tiempo y los avisos. Un punto puede llevar nombre: `"43.2627,-2.9349,Bilbao"`. `--por` añade un punto intermedio de la ida (repetible, **hasta 2 veces**; con 3 da error antes de pedir nada): van en el orden en que se escriben, valen con y sin `--vuelta`, y la vuelta no pasa por ellos. `--planificar` añade el plan de paradas de carga de cada trayecto (con los mismos textos que la página) y `--pago` elige cómo pagas (por defecto, `toyota_go`; solo vale con `--planificar`). Con `--tramos` vuelca cada tramo con la meteo usada, para compararlo con otras implementaciones. Las horas son de Madrid.

Para ver la página en local, sirve la carpeta con cualquier servidor estático (los módulos ES no funcionan desde `file://`):

```sh
python -m http.server 8000
```

y abre `http://localhost:8000/`.

## Estructura

- `index.html`, `css/app.css`, `js/app.js`: la página.
- `js/formulario.js`: guardado y lectura del último formulario (sin DOM). `js/calculo.js`: calcula un viaje (usado por la página y la línea de órdenes). `js/vista.js`: textos y cifras de pantalla. `js/grafico.js`: el gráfico.
- `js/motor.js`, `js/veredicto.js`: la física y el veredicto. `js/carga.js`: el plan de paradas (puro, sin DOM ni red). `js/ruta.js`, `js/meteo.js`, `js/lugares.js`, `js/mapa.js`: los servicios y el mapa.
- `datos/vehiculo.json`: parámetros del coche. `datos/cargadores.json`, `datos/curva_carga.json`: cargadores revisados de la ruta Bilbao-Madrid y curva de carga; `datos/censo.json`, `datos/operadores.json` y `datos/censo_informe.txt`: censo oficial de toda España, su tabla de operadores y el informe de diferencias (los genera `tools/censo.mjs`, salvo `operadores.json`). `docs/CONTRATO.md`: formas de datos compartidas entre módulos.
- `tests/`: pruebas; `tests/grabadas/` y `tests/casos/`: respuestas reales grabadas y casos congelados.
