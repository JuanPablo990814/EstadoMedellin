// Búsqueda de lugares: primero zonas/municipios locales, luego OpenStreetMap Nominatim
// (limitado al Valle de Aburrá, caché 24 h, máx. 1 consulta/segundo, sin datos personales).

import { ZONAS, MUNICIPIO_ZONA, BBOX_VALLE, enValle, municipioDe, normalize } from './geo.js';
import { fetchJson } from './util.js';

const MAX_RESULTADOS = 8;
const MIN_CHARS = 3;
const UA = 'EstadoMedellin/1.0 (app local)';
const TTL = 24 * 60 * 60_000;
const MAX_CACHE = 500;

// Índice local: cada zona y cada municipio (Medellín → Medellín Centro).
const LOCALES = (() => {
  const out = Object.entries(ZONAS).map(([k, z]) => ({
    nombre: z.nombre, detalle: `Zona SIATA · ${MUNICIPIO_ZONA[k]}`, lat: z.lat, lon: z.lon, municipio: MUNICIPIO_ZONA[k], tipo: 'zona',
  }));
  for (const m of new Set(Object.values(MUNICIPIO_ZONA))) {
    if (out.some((r) => r.nombre === m)) continue;
    const k = Object.keys(MUNICIPIO_ZONA).find((x) => MUNICIPIO_ZONA[x] === m && x.endsWith('Centro')) ||
      Object.keys(MUNICIPIO_ZONA).find((x) => MUNICIPIO_ZONA[x] === m);
    out.push({ nombre: m, detalle: `Municipio · ${ZONAS[k].nombre}`, lat: ZONAS[k].lat, lon: ZONAS[k].lon, municipio: m, tipo: 'zona' });
  }
  return out.map((r) => ({ ...r, _n: normalize(`${r.nombre} ${r.municipio}`) }));
})();

function buscarLocal(qn) {
  return LOCALES
    .filter((r) => r._n.includes(qn))
    // Primero los que empiezan por la consulta.
    .sort((a, b) => Number(!normalize(a.nombre).startsWith(qn)) - Number(!normalize(b.nombre).startsWith(qn)))
    .map(({ _n, ...r }) => r);
}

// ── Nominatim: caché y límite de 1 consulta/segundo (cola en serie)
const cache = new Map(); // qn → { at, resultados }
let cola = Promise.resolve();
let ultima = 0;

function turnoNominatim() {
  const turno = cola.then(async () => {
    const espera = ultima + 1000 - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultima = Date.now();
  });
  cola = turno.catch(() => {});
  return turno;
}

async function buscarNominatim(q, qn) {
  const hit = cache.get(qn);
  if (hit && Date.now() - hit.at < TTL) return hit.resultados;
  await turnoNominatim();
  const { minLon, maxLat, maxLon, minLat } = BBOX_VALLE;
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=co' +
    `&viewbox=${minLon},${maxLat},${maxLon},${minLat}&bounded=1&limit=6&accept-language=es&q=${encodeURIComponent(q)}`;
  const json = await fetchJson(url, { timeout: 6000, headers: { 'user-agent': UA, accept: 'application/json' } });
  const resultados = (Array.isArray(json) ? json : [])
    .map((r) => {
      const lat = Number(r.lat), lon = Number(r.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !enValle({ lat, lon })) return null;
      const partes = String(r.display_name || '').split(',').map((s) => s.trim()).filter(Boolean);
      const nombre = String(r.name || partes[0] || '').slice(0, 80);
      if (!nombre) return null;
      const detalle = (partes[0] === nombre ? partes.slice(1) : partes).filter((p) => p !== 'Colombia').slice(0, 4).join(', ').slice(0, 120);
      return { nombre, detalle, lat, lon, municipio: municipioDe({ lat, lon }), tipo: 'lugar' };
    })
    .filter(Boolean);
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(qn, { at: Date.now(), resultados });
  return resultados;
}

/** Busca lugares del valle. Nunca lanza: si Nominatim falla, devuelve solo coincidencias locales. */
export async function buscar(qRaw) {
  const q = String(qRaw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  const qn = normalize(q);
  if (qn.length < MIN_CHARS) return { resultados: [] };

  const locales = buscarLocal(qn);
  let remotos = [];
  try {
    remotos = await buscarNominatim(q, qn);
  } catch (err) {
    console.error('[buscar] Nominatim:', err.message);
  }
  // Un lugar de OSM con el mismo nombre que una zona local (p. ej. "Envigado") se omite.
  const nombresLocales = new Set(locales.map((r) => normalize(r.nombre)));
  const vistos = new Set();
  const resultados = [...locales];
  for (const r of remotos) {
    const k = normalize(`${r.nombre}|${r.detalle}`);
    if (nombresLocales.has(normalize(r.nombre)) || vistos.has(k)) continue;
    vistos.add(k);
    resultados.push(r);
  }
  return { resultados: resultados.slice(0, MAX_RESULTADOS) };
}
