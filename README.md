# Estado Medellín · Valle de Aburrá

¿Qué tan difícil es salir hoy por Medellín? Una página que junta **clima (SIATA)**, **vías/tráfico** y **estado del Metro**
en un índice de dificultad de 0 a 100 con precauciones concretas para tu zona del Valle de Aburrá.

En vivo: **<https://estadomedellin.itsmyapps.com>** (Cloudflare Workers, plan gratuito).

```bash
npm install
npm start            # genera las páginas + wrangler dev → http://localhost:3000
npm run build        # solo genera las páginas (public/index.html, temas, municipios, rutas, sitemap)
npm run deploy       # genera + publica en Cloudflare (requiere: npx wrangler login)
# opcional, tráfico real: npx wrangler secret put TOMTOM_API_KEY   (en local: .dev.vars, ver .dev.vars.example)
```

## Arquitectura

Para caber en el plan gratuito de Workers (~10 ms de CPU por petición) el análisis corre **en el navegador**:
`public/src/evaluar.js` descarga los datos, decodifica las imágenes de radar y GOES con el canvas del navegador y calcula
el índice. El Worker (`worker/index.js`) solo:

- sirve los archivos de `public/`;
- reenvía a SIATA (`/up/siata/…`, solo las rutas que usa la app) y al Metro (`/up/metro`), que no envían cabeceras CORS;
- consulta TomTom con la clave guardada como secreto (`/up/tomtom/…`; el navegador nunca la ve);
- atiende `/api/buscar` (zonas locales + Nominatim).

Las coordenadas del GPS se procesan en el dispositivo y nunca llegan al Worker.

## De dónde salen los datos

| Fuente | Qué se obtiene | Cómo |
|---|---|---|
| Metro de Medellín | Estado de cada línea (A, B, H, J, K, L, M, P, T, O, 1, 2) | El widget "Estado de las líneas" de la home carga JSON desde `/_hcms/api/semaforos` |
| SIATA – pluviómetros | Lluvia medida en los últimos 15 min en ~185 estaciones | `fastgeoapi/geodata/geodataJson/3/pluvios_v2` |
| SIATA – radar | Ecos de lluvia en tu zona (8 km) y alrededor (8–30 km, por sector) | Imagen `radar/3/reflectividad` georreferenciada y clasificada por color |
| SIATA – satélite GOES | Nubes profundas / tormentas cerca | Imagen `goes/colombia` (la capa "Información satelital/GOES") clasificada por color |
| SIATA – pronóstico | Probabilidad de lluvia por periodo (madrugada/mañana/tarde/noche) y temperatura | `geodataJson/2/wrf<Zona>` (el mismo del recuadro "Probabilidad de precipitación") |
| SIATA – niveles | Quebradas en alerta y **sensores de encharcamiento vial** | `geodataJson/2/niveles` |
| SIATA – alertas | Alertas ciudadanas activas | `alerts/active/citizen` |
| TomTom Traffic (opcional) | Incidentes (accidentes, cierres, obras) y velocidad en 10 corredores | API oficial, plan gratuito |

### ¿Y Waze?

La API del Live Map de Waze (`/live-map/api/georss`) exige un token de **reCAPTCHA Enterprise** en cada consulta;
cualquier cliente automatizado (curl, fetch, Chrome headless e incluso Chrome controlado por Playwright) recibe `403`.
Saltarse eso sería evadir su protección anti-bots, así que no se hace. En su lugar:

- **Con `TOMTOM_API_KEY`**: tráfico real (incidentes + congestión por corredor). Clave gratis en <https://developer.tomtom.com/>
  (2.500 consultas/día; ~11 consultas cada 10 min por visitante con la página abierta).
- **Sin clave**: un *estimado* por hora pico + lluvia, marcado como tal en la página, y un botón para abrir Waze en vivo.

## Cómo se calcula el índice

- **Clima**: lo mayor entre lluvia medida cerca (≤6 km), radar sobre tu zona, lluvia acercándose (radar/GOES) y pronóstico
  del periodo actual; suma por quebradas en alerta cercanas y alertas oficiales. Si los pluviómetros cercanos están secos,
  el radar pesa poco (ecos de terreno / lluvia que no llega al suelo).
- **Tráfico**: congestión media de corredores + incidentes ponderados (cierres y accidentes pesan más) + vías encharcadas.
- **Metro**: peor línea afectada ponderada por importancia (A > B > T > cables…), más extra si hay varias.
- **Global**: promedio ponderado; si un componente es realmente malo (≥ 50) el índice no queda más de 15 puntos por debajo
  de él (por debajo de 50 el piso es el 70 % del peor).
  Baja < 25 ≤ Moderada < 50 ≤ Alta < 75 ≤ Muy alta.

Lecturas de sensores imposibles (p. ej. 996 cm en una quebrada cuyo umbral máximo es 415 cm) se descartan como falla del sensor.

## Ubicación y destino

Opciones que recibe `evaluar()` (ver `public/src/params.js`):

- **Origen**: `zona=<clave>` o `lat/lon` (tu GPS). Con GPS, pluviómetros (≤6 km), radar (8 km) y GOES
  se miden en tu punto exacto y el pronóstico WRF es el de la zona SIATA más cercana. Fuera del Valle de Aburrá
  (lat 6.0–6.5, lon −75.75 a −75.25) se usa Medellín Centro y el resultado trae `zona.fueraDelValle: true`.
- **Destino opcional**: `destZona=<clave>` o `destLat/destLon/destNombre`. El resultado trae `destino` (su clima,
  lluvia, radar, pronóstico y líneas de Metro) y el `indice` pasa a ser el del **trayecto**: el peor clima entre origen y
  destino, y el Metro solo con las líneas que sirven a ambos municipios. Las recomendaciones del destino empiezan por
  "En tu destino (…)".
- **Buscar lugares**: `/api/buscar?q=…` (mín. 3 letras) busca primero zonas y municipios y luego en OpenStreetMap
  (Nominatim, limitado al valle, caché 24 h, máx. 1 consulta/s). A Nominatim solo se envía el texto buscado.
- Las coordenadas del GPS no se guardan ni se escriben en los logs.

## Búsquedas en Google (SEO)

`npm run build` crea una página por cada búsqueda típica. Todas muestran la app en vivo arriba y texto indexable abajo, con título, descripción, canonical, Open Graph y datos estructurados (WebApplication, BreadcrumbList y FAQPage):

- `/`, `/clima-medellin/`, `/metro-medellin/`, `/trafico-medellin/`
- `/municipios/<municipio>/` (10 páginas): la app arranca en esa zona.
- `/como-ir/` y `/como-ir/<origen>-a-<destino>/` (90 páginas): la app arranca con el origen y el destino ya puestos.

El texto de las rutas sale de `geo.js` (líneas del Metro por municipio, distancia y dirección). No inventa rutas de bus ni precios. `workers_dev = false` hace que Google solo vea el dominio propio.

Para que Google indexe el sitio:

1. Entra a [Search Console](https://search.google.com/search-console).
2. Agrega una propiedad de dominio `itsmyapps.com`, o una de prefijo de URL `https://estadomedellin.itsmyapps.com/`.
3. Verifícala con Cloudflare (crea el registro TXT automáticamente).
4. En Sitemaps, envía `sitemap.xml`.

## Estructura

```
wrangler.toml                    Worker, assets y dominio estadomedellin.itsmyapps.com
worker/index.js                  proxy a SIATA/Metro/TomTom + /api/buscar
plantilla/index.html             plantilla de la página (marcas <!--SEO:...-->)
scripts/build-seo.mjs            genera las 105 páginas, sitemap.xml y robots.txt
public/app.js, styles.css, og.png  la página (public/index.html y las carpetas de páginas son generadas)
public/src/evaluar.js            índice + recomendaciones (origen, destino y trayecto)
public/src/params.js             validación de opciones
public/src/buscar.js             búsqueda de lugares (corre en el Worker)
public/src/sources/metro.js      Metro
public/src/sources/siata.js      SIATA (JSON + análisis de imágenes con canvas)
public/src/sources/trafico.js    TomTom (vía Worker) o estimado
public/src/geo.js                zonas, distancias, georreferenciación de imágenes
```
