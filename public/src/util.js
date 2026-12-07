// Utilidades compartidas (navegador y Worker): fetch con timeout, caché en memoria y hora de Medellín.

const UA = 'EstadoMedellin/1.0 (app local)';
// En el navegador no se puede fijar el User-Agent; el Worker lo pone al reenviar.
const EN_NAVEGADOR = typeof document !== 'undefined';

const origen = (url) => {
  try { return new URL(url, EN_NAVEGADOR ? location.href : undefined).pathname.split('/').slice(0, 3).join('/'); } catch { return url; }
};

export async function fetchWithTimeout(url, { timeout = 15000, headers = {}, ...opts } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const h = EN_NAVEGADOR ? headers : { 'user-agent': UA, ...headers };
    const res = await fetch(url, { ...opts, headers: h, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} en ${origen(url)}`);
    return res;
  } finally {
    clearTimeout(t);
  }
}

export async function fetchJson(url, opts) {
  return (await fetchWithTimeout(url, opts)).json();
}

export async function fetchBlob(url, opts) {
  return (await fetchWithTimeout(url, opts)).blob();
}

/** Memoiza una función async por clave durante `ttlMs`. Comparte la promesa en vuelo. */
export function cached(ttlMs, fn) {
  const store = new Map();
  return (key = '_', ...args) => {
    const hit = store.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
    const promise = fn(key, ...args);
    store.set(key, { at: Date.now(), promise });
    // Si falla, no dejar el error en caché.
    promise.catch(() => store.delete(key));
    return promise;
  };
}

/** Partes de la fecha/hora actual en America/Bogota. */
export function bogotaNow(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Bogota',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: parts.weekday, // Mon, Tue, ...
  };
}

/** Convierte "2026-12-02 15:42:03" o "2026-12-02T15:40:00" (hora local Bogotá) a epoch ms. */
export function parseBogota(s) {
  if (!s || typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(s.replace(' ', 'T') + '-05:00');
  return Number.isNaN(t) ? null : t;
}

export const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));

/** Ejecuta una fuente y captura el error para que una caída no tumbe todo el reporte. */
export async function settle(name, promise) {
  try {
    return { ok: true, ...(await promise) };
  } catch (err) {
    console.error(`[${name}]`, err.message);
    return { ok: false, error: err.message };
  }
}
