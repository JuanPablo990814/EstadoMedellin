// Cloudflare Worker de Estado Medellín (el nombre técnico del Worker sigue siendo estado-del-valle).
//
// La página (public/) hace todo el análisis en el navegador. Este Worker solo:
//   /up/siata/fastgeoapi/…  → reenvía a geoportal.siata.gov.co (SIATA no envía cabeceras CORS)
//   /up/metro               → estado de las líneas del Metro de Medellín
//   /up/tomtom/estado       → { activo } según exista el secreto TOMTOM_API_KEY
//   /up/tomtom/incidentes   → incidentes TomTom en la caja del valle (la clave nunca sale del Worker)
//   /up/tomtom/flujo?point= → velocidad en un punto del valle
//   /api/buscar?q=          → búsqueda de lugares (zonas locales + Nominatim)
// Todo lo demás son archivos estáticos de public/ (los sirve Cloudflare antes de llegar aquí).
// Se mantiene muy liviano en CPU para caber en el plan gratuito.

import { buscar } from '../public/src/buscar.js';
import { BBOX_VALLE } from '../public/src/sources/trafico.js';

const UA = 'EstadoMedellin/1.0 (app local)';

// Rutas de SIATA permitidas y cuánto pueden guardarse en caché (segundos).
const SIATA = [
  [/^\/fastgeoapi\/geodata\/geodataJson\/3\/pluvios_v2$/, 120],
  [/^\/fastgeoapi\/geodata\/geodataJson\/2\/niveles$/, 120],
  [/^\/fastgeoapi\/geodata\/geodataJson\/2\/wrf[A-Za-z]+$/, 900],
  [/^\/fastgeoapi\/alerts\/active\/citizen$/, 120],
  [/^\/fastgeoapi\/geodata\/radar\/3\/reflectividad$/, 240],
  [/^\/fastgeoapi\/geodata\/goes\/colombia$/, 240],
];

const json = (data, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' },
  });

async function reenviar(url, maxAge) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: '*/*' },
    cf: { cacheTtl: maxAge, cacheEverything: true },
  });
  if (!res.ok) return json({ error: `Origen respondió ${res.status}` }, 502);
  const headers = new Headers();
  headers.set('content-type', res.headers.get('content-type') || 'application/octet-stream');
  headers.set('cache-control', `public, max-age=${Math.min(maxAge, 120)}`);
  return new Response(res.body, { status: 200, headers });
}

const enValle = (lat, lon) => lat >= 5.9 && lat <= 6.6 && lon >= -75.85 && lon <= -75.2;

async function tomtom(path, url, env) {
  const key = env.TOMTOM_API_KEY;
  if (path === '/up/tomtom/estado') return json({ activo: !!key }, 200, 300);
  if (!key) return json({ error: 'sin_clave' }, 404);
  const k = encodeURIComponent(key);

  if (path === '/up/tomtom/incidentes') {
    const fields = '{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description},from,to,length,delay,roadNumbers}}}';
    const { minLon, minLat, maxLon, maxLat } = BBOX_VALLE;
    return reenviar(
      `https://api.tomtom.com/traffic/services/5/incidentDetails?key=${k}&bbox=${minLon},${minLat},${maxLon},${maxLat}` +
        `&fields=${encodeURIComponent(fields)}&language=es-ES&timeValidityFilter=present`,
      300,
    );
  }
  if (path === '/up/tomtom/flujo') {
    const m = /^(-?\d{1,2}\.\d{1,6}),(-?\d{1,3}\.\d{1,6})$/.exec(url.searchParams.get('point') || '');
    if (!m || !enValle(+m[1], +m[2])) return json({ error: 'punto inválido' }, 400);
    return reenviar(`https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=${m[1]},${m[2]}&unit=KMPH&key=${k}`, 300);
  }
  return json({ error: 'no encontrado' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'método no permitido' }, 405);

    try {
      if (path.startsWith('/up/siata/')) {
        const sub = path.slice('/up/siata'.length);
        const regla = SIATA.find(([re]) => re.test(sub));
        if (!regla || url.search) return json({ error: 'ruta no permitida' }, 404);
        return reenviar(`https://geoportal.siata.gov.co${sub}`, regla[1]);
      }
      if (path === '/up/metro') return reenviar('https://www.metrodemedellin.gov.co/_hcms/api/semaforos', 60);
      if (path.startsWith('/up/tomtom/')) return tomtom(path, url, env);
      if (path === '/api/buscar') return json(await buscar(url.searchParams.get('q')), 200, 3600);
    } catch (err) {
      return json({ error: err.message }, 502);
    }
    return env.ASSETS.fetch(request);
  },
};
