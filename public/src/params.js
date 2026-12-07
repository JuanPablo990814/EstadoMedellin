// Validación de parámetros de la consulta: lo inválido se ignora (se usan los valores por defecto).
// Las coordenadas del usuario se procesan en su propio navegador y no se envían al servidor.

import { ZONAS } from './geo.js';

const num = (v, lo, hi) => {
  if (v == null || !/^\s*-?\d{1,3}(\.\d+)?\s*$/.test(v)) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : undefined;
};
const clave = (v) => (v && Object.hasOwn(ZONAS, v) ? v : undefined);
const texto = (v, max) => {
  const t = String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
  return t || undefined;
};

/** URLSearchParams → objeto de opciones para evaluar(). */
export function parametrosEstado(sp) {
  const p = { zona: clave(sp.get('zona')), destZona: clave(sp.get('destZona')), destNombre: texto(sp.get('destNombre'), 80) };
  const lat = num(sp.get('lat'), -90, 90), lon = num(sp.get('lon'), -180, 180);
  if (lat !== undefined && lon !== undefined) Object.assign(p, { lat, lon });
  const dLat = num(sp.get('destLat'), -90, 90), dLon = num(sp.get('destLon'), -180, 180);
  if (dLat !== undefined && dLon !== undefined) Object.assign(p, { destLat: dLat, destLon: dLon });
  return p;
}
