// SIATA (geoportal.siata.gov.co): pluviómetros, niveles de quebradas, alertas,
// pronóstico WRF por zona, radar meteorológico y satélite GOES.
// Todas las URLs salen del bundle público del geoportal (assets/index-*.js).

import { fetchJson, fetchBlob, cached, parseBogota, bogotaNow } from '../util.js';
import { ZONAS, MUNICIPIOS_VALLE, normalize, distanceKm, sector, imageGeoref } from '../geo.js';

// SIATA no envía cabeceras CORS: el navegador lo consulta a través del Worker (/up/siata/…),
// que reenvía a https://geoportal.siata.gov.co/fastgeoapi/…
const BASE = '/up/siata/fastgeoapi';
const URLS = {
  pluvios: `${BASE}/geodata/geodataJson/3/pluvios_v2`,
  niveles: `${BASE}/geodata/geodataJson/2/niveles`,
  alertas: `${BASE}/alerts/active/citizen`,
  pronostico: (wrf) => `${BASE}/geodata/geodataJson/2/${wrf}`,
  radar: `${BASE}/geodata/radar/3/reflectividad`,
  goes: `${BASE}/geodata/goes/colombia`,
};

// Bounds con los que el geoportal superpone cada imagen en Leaflet.
const RADAR_BOUNDS = [[5.1, -76.6], [7.3, -74.3]];
const GOES_BOUNDS = [[-4.9858048181817995, -80.04156315789794], [14.022000693483564, -64.9921459180008]];

const MAX_EDAD_MIN = 60; // ignorar datos de estaciones más viejos que esto

// ───────────────────────── Lluvia medida (pluviómetros) ─────────────────────────

const getPluviosRaw = cached(3 * 60_000, () => fetchJson(URLS.pluvios));

/** mm acumulados en 15 min → intensidad en mm/h y categoría. */
function categoriaLluvia(mm15) {
  const mmh = mm15 * 4;
  if (mmh <= 0) return { mmh, cat: 0, texto: 'Sin lluvia' };
  if (mmh < 2.5) return { mmh, cat: 1, texto: 'Lluvia débil' };
  if (mmh < 10) return { mmh, cat: 2, texto: 'Lluvia moderada' };
  if (mmh < 30) return { mmh, cat: 3, texto: 'Lluvia fuerte' };
  return { mmh, cat: 4, texto: 'Aguacero muy fuerte' };
}

async function lluviaMedida(zona) {
  const json = await getPluviosRaw();
  const ahora = Date.now();
  const estaciones = json.features
    .map((f) => {
      const p = f.properties;
      const [lon, lat] = f.geometry.coordinates;
      const t = parseBogota(p.fecha_ultima_actualizacion);
      const mm15 = typeof p.acumulado_15min === 'number' ? p.acumulado_15min : 0;
      return {
        nombre: p.nombre,
        municipio: p.ubicacion,
        lat, lon,
        mm15: Math.round(mm15 * 100) / 100,
        ...categoriaLluvia(mm15),
        distKm: distanceKm(zona, { lat, lon }),
        fresca: t != null && (ahora - t) / 60_000 <= MAX_EDAD_MIN,
        actualizado: p.fecha_ultima_actualizacion,
      };
    })
    .filter((e) => e.fresca);

  const valle = estaciones.filter((e) => MUNICIPIOS_VALLE.has(normalize(e.municipio)));
  const cerca = estaciones.filter((e) => e.distKm <= 6);
  const conLluvia = (arr) => arr.filter((e) => e.cat > 0).sort((a, b) => b.mmh - a.mmh);

  const valleLloviendo = conLluvia(valle);
  const cercaLloviendo = conLluvia(cerca);

  // Municipios del valle donde está lloviendo, con su máximo.
  const porMunicipio = {};
  for (const e of valleLloviendo) {
    const m = e.municipio;
    if (!porMunicipio[m] || porMunicipio[m].mmh < e.mmh) porMunicipio[m] = { municipio: m, mmh: e.mmh, texto: e.texto, cat: e.cat };
  }

  return {
    estacionesValle: valle.length,
    estacionesCerca: cerca.length,
    lloviendoValle: valleLloviendo.length,
    lloviendoCerca: cercaLloviendo.length,
    maxCerca: cercaLloviendo[0] || null,
    maxValle: valleLloviendo[0] || null,
    municipios: Object.values(porMunicipio).sort((a, b) => b.mmh - a.mmh),
    top: valleLloviendo.slice(0, 8).map(({ nombre, municipio, mmh, texto, distKm }) => ({
      nombre, municipio, mmh: Math.round(mmh * 10) / 10, texto, distKm: Math.round(distKm * 10) / 10,
    })),
  };
}

// ───────────────────────── Quebradas y alertas oficiales ─────────────────────────

const getNivelesRaw = cached(3 * 60_000, () => fetchJson(URLS.niveles));

function estadoQuebrada(p) {
  const n = typeof p.nivelActual === 'number' ? p.nivelActual : null;
  if (n == null) return null; // sin datos
  // Lecturas absurdas (p. ej. 996 cm en una quebrada cuyo umbral mayor es 415) son fallas del sensor.
  // (Valores negativos sí son normales: nivel bajo respecto al cero de calibración.)
  if (p.inundacionMayor && n > p.inundacionMayor * 1.8) return { sev: 0, texto: 'Dato dudoso (posible falla del sensor)', dudoso: true };
  if (p.inundacionMayor && n >= p.inundacionMayor) return { sev: 4, texto: 'Inundación mayor' };
  if (p.inundacionMenor && n >= p.inundacionMenor) return { sev: 3, texto: 'Inundación menor' };
  if (p.nivelPrecaucion && n >= p.nivelPrecaucion) return { sev: 2, texto: 'Nivel de precaución' };
  if ((p.nivelSeguro && n >= p.nivelSeguro) || /^#f9da41$/i.test(p.color)) return { sev: 1, texto: 'Por encima del nivel seguro' };
  if (/^#fc3a3a$/i.test(p.color)) return { sev: 3, texto: 'Nivel alto' };
  return { sev: 0, texto: 'Normal' };
}

async function quebradas(zona) {
  const json = await getNivelesRaw();
  const lista = json.features
    .map((f) => {
      const p = f.properties;
      const [lon, lat] = f.geometry.coordinates;
      const est = estadoQuebrada(p);
      if (!est) return null;
      // Los sensores "Encharcamiento Vial" miden agua acumulada sobre la vía, no una quebrada.
      const vial = /encharcamiento/i.test(p.nombreEstacion);
      return {
        nombre: p.nombreEstacion.replace(/\s*-\s*Encharcamiento Vial/i, ''),
        municipio: p.municipio, vial, ...est,
        distKm: Math.round(distanceKm(zona, { lat, lon }) * 10) / 10,
      };
    })
    .filter(Boolean)
    .filter((q) => MUNICIPIOS_VALLE.has(normalize(q.municipio)));

  const enAlerta = lista.filter((q) => q.sev >= 1).sort((a, b) => b.sev - a.sev || a.distKm - b.distKm);
  return {
    monitoreadas: lista.filter((q) => !q.dudoso).length,
    dudosas: lista.filter((q) => q.dudoso).map((q) => q.nombre),
    enAlerta: enAlerta.filter((q) => !q.vial).slice(0, 10),
    viasEncharcadas: enAlerta.filter((q) => q.vial),
    sensoresViales: lista.filter((q) => q.vial && !q.dudoso).length,
    peor: enAlerta[0]?.sev || 0,
    peorCerca: enAlerta.find((q) => q.distKm <= 10)?.sev || 0,
  };
}

const getAlertas = cached(3 * 60_000, async () => {
  const j = await fetchJson(URLS.alertas);
  const arr = Array.isArray(j) ? j : j ? [j] : [];
  return arr.map((a) => ({
    titulo: a.title || a.titulo || a.name || 'Alerta SIATA',
    descripcion: a.description || a.descripcion || a.message || a.mensaje || '',
    nivel: a.level || a.nivel || a.severity || null,
  }));
});

// ───────────────────────── Pronóstico WRF por zona ─────────────────────────

const getPronosticoRaw = cached(15 * 60_000, (wrf) => fetchJson(URLS.pronostico(wrf)));

const PERIODOS = [
  { key: 'lluvia_madrugada', nombre: 'Madrugada', desde: 0, hasta: 6 },
  { key: 'lluvia_mannana', nombre: 'Mañana', desde: 6, hasta: 12 },
  { key: 'lluvia_tarde', nombre: 'Tarde', desde: 12, hasta: 18 },
  { key: 'lluvia_noche', nombre: 'Noche', desde: 18, hasta: 24 },
];

async function pronostico(zonaKey) {
  const json = await getPronosticoRaw(ZONAS[zonaKey].wrf);
  const props = json?.features?.[0]?.properties;
  if (!props?.pronostico?.length) throw new Error('Pronóstico vacío');
  const now = bogotaNow();
  const hoy = props.pronostico.find((d) => d.fecha === now.date) || props.pronostico[0];
  const manana = props.pronostico.find((d) => d.fecha > (hoy?.fecha || now.date));
  const idx = PERIODOS.findIndex((p) => now.hour >= p.desde && now.hour < p.hasta);

  const periodo = (dia, i) => dia && { nombre: PERIODOS[i].nombre, fecha: dia.fecha, probabilidad: dia[PERIODOS[i].key] || null };
  const actual = periodo(hoy, idx);
  const siguiente = idx < 3 ? periodo(hoy, idx + 1) : periodo(manana, 0);

  return {
    emitido: props.date,
    actual,
    siguiente,
    tempMin: hoy?.temperatura_minima ?? null,
    tempMax: hoy?.temperatura_maxima ?? null,
    hoy: PERIODOS.map((p, i) => periodo(hoy, i)),
  };
}

// ───────────────────────── Imágenes: radar y GOES ─────────────────────────

function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max / 255 };
}

/**
 * Radar (reflectividad): azul/cian = débil, verde = moderada, amarillo = fuerte,
 * naranja = muy fuerte, rojo/magenta = extrema. Negro = anillos de distancia (se ignora).
 */
function claseRadar(r, g, b, a) {
  if (a < 128) return 0;
  const { h, s, v } = rgbToHsv(r, g, b);
  if (v < 0.16 || s < 0.2) return 0;
  if (h >= 170 && h < 270) return 1;
  if (h >= 75 && h < 170) return 2;
  if (h >= 45 && h < 75) return 3;
  if (h >= 18 && h < 45) return 4;
  return 5; // rojo / magenta
}

/**
 * GOES (temperatura de brillo): azul = nubes bajas/delgadas, verde = intermedias,
 * amarillo/naranja/rojo = profundas, negro/gris/blanco/rosado = muy profundas (tormenta).
 * El negro puro también es el trazo de los límites políticos: se resuelve después por vecindad.
 */
function claseGoes(r, g, b, a) {
  if (a < 128) return 0;
  const { h, s, v } = rgbToHsv(r, g, b);
  if (v < 0.08) return -1; // negro: ambiguo (borde o nube muy fría)
  if (s < 0.25) return 5; // grises/blancos: topes muy fríos
  if (h >= 280 || (h >= 260 && s < 0.6)) return 5; // rosado/magenta
  if (h >= 170 && h < 280) return 1;
  if (h >= 75 && h < 170) return 2;
  if (h >= 30 && h < 75) return 3;
  return 4; // rojos
}

/** Decodifica PNG/WebP con el motor nativo del navegador y devuelve los píxeles RGBA. */
async function pixeles(blob) {
  const bmp = await createImageBitmap(blob);
  const { width, height } = bmp;
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
}

async function decodeImage(url, bounds, clasificar) {
  const blob = await fetchBlob(url, { timeout: 25000 });
  const { data, width, height } = await pixeles(blob);
  const clases = new Int8Array(width * height);
  for (let i = 0, p = 0; p < clases.length; i += 4, p++) clases[p] = clasificar(data[i], data[i + 1], data[i + 2], data[i + 3]);
  return { width, height, clases, geo: imageGeoref(bounds, width, height), descargado: new Date().toISOString() };
}

const getRadar = cached(5 * 60_000, () => decodeImage(URLS.radar, RADAR_BOUNDS, claseRadar));

const getGoes = cached(5 * 60_000, async () => {
  const img = await decodeImage(URLS.goes, GOES_BOUNDS, claseGoes);
  // Un píxel negro cuenta como nube muy profunda solo si está dentro de una mancha negra
  // (los bordes de departamentos son trazos de 1-2 px).
  const { width: w, height: h, clases } = img;
  const out = Int8Array.from(clases);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (clases[p] !== -1) continue;
      let negros = 0, total = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || xx < 0 || yy >= h || xx >= w) continue;
        total++;
        if (clases[yy * w + xx] === -1) negros++;
      }
      out[p] = negros / total > 0.6 ? 4 : 0;
    }
  }
  img.clases = out;
  return img;
});

/**
 * Máximo "robusto": la clase más alta que, sumada a las superiores, cubre al menos el 2% del área
 * (evita que unos pocos píxeles sueltos o ecos falsos definan el resultado).
 */
function maxRobusto(hist, total) {
  if (!total) return 0;
  for (let k = 5, acum = 0; k >= 1; k--) {
    acum += hist[k];
    if (acum / total >= 0.02) return k;
  }
  return 0;
}

/** Estadísticas de una imagen clasificada en un disco y un anillo alrededor de `centro`. */
function estadisticasZona(img, centro, radioKm, anilloKm) {
  const { width, height, clases, geo } = img;
  const kmpp = geo.kmPerPixel(centro.lat);
  const c = geo.toPixel(centro.lat, centro.lon);
  const rPx = Math.ceil(anilloKm / kmpp) + 1;

  const disco = { total: 0, con: 0, max: 0, suma: 0, hist: [0, 0, 0, 0, 0, 0] };
  const sectores = {};
  for (let y = Math.max(0, Math.floor(c.y - rPx)); y <= Math.min(height - 1, Math.ceil(c.y + rPx)); y++) {
    for (let x = Math.max(0, Math.floor(c.x - rPx)); x <= Math.min(width - 1, Math.ceil(c.x + rPx)); x++) {
      const ll = geo.toLatLon(x, y);
      const d = distanceKm(centro, ll);
      if (d > anilloKm) continue;
      const k = Math.max(0, clases[y * width + x]);
      if (d <= radioKm) {
        disco.total++;
        disco.hist[k]++;
        if (k > 0) { disco.con++; disco.suma += k; disco.max = Math.max(disco.max, k); }
      } else {
        const s = sector(centro, ll);
        sectores[s] ||= { total: 0, con: 0, hist: [0, 0, 0, 0, 0, 0] };
        sectores[s].total++;
        sectores[s].hist[k]++;
        if (k > 0) sectores[s].con++;
      }
    }
  }
  const cobertura = disco.total ? disco.con / disco.total : 0;
  const fuertes = disco.total ? disco.hist.slice(3).reduce((a, b) => a + b, 0) / disco.total : 0;
  const robusto = maxRobusto(disco.hist, disco.total);
  const alrededor = Object.entries(sectores)
    .map(([s, v]) => ({ sector: s, cobertura: v.total ? v.con / v.total : 0, max: maxRobusto(v.hist, v.total) }))
    .filter((s) => s.cobertura >= 0.05)
    .sort((a, b) => b.cobertura * b.max - a.cobertura * a.max);

  return {
    radioKm,
    anilloKm,
    cobertura: Math.round(cobertura * 1000) / 10, // %
    coberturaFuerte: Math.round(fuertes * 1000) / 10, // % con clase ≥3
    max: robusto,
    maxPixel: disco.max,
    promedio: disco.con ? Math.round((disco.suma / disco.con) * 10) / 10 : 0,
    alrededor: alrededor.slice(0, 4).map((s) => ({ ...s, cobertura: Math.round(s.cobertura * 1000) / 10 })),
  };
}

const TEXTO_RADAR = ['sin ecos', 'lluvia débil', 'lluvia moderada', 'lluvia fuerte', 'lluvia muy fuerte', 'tormenta / granizo'];
const TEXTO_GOES = ['despejado', 'nubes bajas', 'nubes medias', 'nubes profundas', 'nubes muy profundas', 'tormenta (topes muy fríos)'];

async function radarZona(zona) {
  const img = await getRadar();
  const s = estadisticasZona(img, zona, 8, 30);
  return { ...s, texto: TEXTO_RADAR[s.max], escala: TEXTO_RADAR, descargado: img.descargado };
}

async function goesZona(zona) {
  const img = await getGoes();
  const s = estadisticasZona(img, zona, 15, 50);
  return { ...s, texto: TEXTO_GOES[s.max], escala: TEXTO_GOES, descargado: img.descargado };
}

// ───────────────────────── API pública del módulo ─────────────────────────

async function safe(p) {
  try { return await p; } catch (e) { return { error: e.message }; }
}

/**
 * Análisis SIATA para un punto cualquiera del valle.
 * `punto` = { lat, lon } exacto (pluviómetros ≤6 km, radar 8 km, GOES 15 km, quebradas cercanas);
 * `zonaKey` = zona de pronóstico WRF a usar. Por compatibilidad, `getSiata('Bello')` sigue funcionando.
 * Con `{ alertas }` reutiliza alertas ya pedidas (son globales: una sola consulta por petición).
 * Los datos crudos (pluviómetros, niveles, radar, GOES) están en caché con la promesa compartida,
 * así que analizar dos puntos en la misma petición no repite descargas.
 */
export async function getSiata(punto, zonaKey, { alertas: alertasPrevias } = {}) {
  if (typeof punto === 'string' || punto == null) {
    zonaKey = ZONAS[punto] ? punto : 'MedellinCentro';
    punto = ZONAS[zonaKey];
  }
  if (!ZONAS[zonaKey]) zonaKey = 'MedellinCentro';
  const zona = { lat: punto.lat, lon: punto.lon };
  const [lluvia, niveles, alertas, pron, radar, goes] = await Promise.all([
    safe(lluviaMedida(zona)),
    safe(quebradas(zona)),
    alertasPrevias !== undefined ? alertasPrevias : safe(getAlertas()),
    safe(pronostico(zonaKey)),
    safe(radarZona(zona)),
    safe(goesZona(zona)),
  ]);
  if ([lluvia, niveles, pron, radar].every((x) => x?.error)) throw new Error(lluvia.error || 'SIATA no responde');
  return { lluvia, quebradas: niveles, alertas, pronostico: pron, radar, goes, fuente: 'https://geoportal.siata.gov.co/' };
}

/** Alertas oficiales activas (globales para todo el valle); nunca lanza: `{ error }` si falla. */
export const getAlertasSiata = () => safe(getAlertas());
