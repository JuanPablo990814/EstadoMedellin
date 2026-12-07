import { evaluar } from './src/evaluar.js';
import { parametrosEstado } from './src/params.js';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const norm = (s = '') => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const REFRESCO_MS = 5 * 60_000;

const TAGS = {
  alerta: 'Alerta', lluvia: 'Lluvia', radar: 'Radar', satelite: 'Satélite', pronostico: 'Pronóstico',
  quebrada: 'Quebradas', encharcamiento: 'Vías con agua', metro: 'Metro', via: 'Vía', trancon: 'Tráfico', viaje: 'Viaje', ok: 'Todo bien',
};
const LVL_PRIORIDAD = ['baja', 'moderada', 'alta', 'muy_alta'];
const LVL_PROB = { BAJA: 'baja', MEDIA: 'moderada', ALTA: 'alta' };

// Paradas del valle, de norte a sur, como en un diagrama de línea.
const PARADAS = [
  { m: 'barbosa', n: 'Barbosa', c: 'BAR' },
  { m: 'girardota', n: 'Girardota', c: 'GIR' },
  { m: 'copacabana', n: 'Copacabana', c: 'COP' },
  { m: 'bello', n: 'Bello', c: 'BEL' },
  { m: 'medellin', n: 'Medellín', c: 'MED' },
  { m: 'itagui', n: 'Itagüí', c: 'ITA' },
  { m: 'envigado', n: 'Envigado', c: 'ENV' },
  { m: 'sabaneta', n: 'Sabaneta', c: 'SAB' },
  { m: 'la estrella', n: 'La Estrella', c: 'EST' },
  { m: 'caldas', n: 'Caldas', c: 'CAL' },
];
const ZONA_A_PARADA = { MedellinCentro: 'medellin', MedellinOriente: 'medellin', MedellinOccidente: 'medellin', Palmitas: 'medellin' };
const ZONA_DEFECTO = 'MedellinCentro';

// localStorage puede no existir o lanzar (modo privado, datos bloqueados).
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} },
};

// Páginas de municipio o ruta traen origen/destino fijos en <body data-zona data-dest-zona data-dest-nombre>.
const PRESET = {
  zona: document.body.dataset.zona || null,
  dest: document.body.dataset.destZona ? { zona: document.body.dataset.destZona, nombre: document.body.dataset.destNombre || document.body.dataset.destZona } : null,
};

function leerZona() {
  return new URLSearchParams(location.search).get('zona') || PRESET.zona || LS.get('zona') || ZONA_DEFECTO;
}
function guardarZona(z) {
  LS.set('zona', z);
  const u = new URL(location.href);
  u.searchParams.set('zona', z);
  history.replaceState(null, '', u);
}
function quitarZonaDeUrl() {
  const u = new URL(location.href);
  if (!u.searchParams.has('zona')) return;
  u.searchParams.delete('zona');
  history.replaceState(null, '', u);
}

// Destino: { zona: clave, nombre } o { lat, lon, nombre }. Es un lugar elegido, nunca la posición GPS.
function leerDestino() {
  try {
    const d = JSON.parse(LS.get('destino') || 'null');
    if (d && typeof d.zona === 'string' && d.zona) return { zona: d.zona, nombre: String(d.nombre || d.zona).slice(0, 80) };
    if (d && Number.isFinite(d.lat) && Number.isFinite(d.lon) && d.nombre) return { lat: d.lat, lon: d.lon, nombre: String(d.nombre).slice(0, 80) };
  } catch {}
  return null;
}

let zona = leerZona();
let modo = 'zona';          // 'zona' | 'ubicacion'
let coords = null;          // solo en memoria, nunca en la URL de la página ni en localStorage
let destino = PRESET.dest || (PRESET.zona ? null : leerDestino());
let timer;
let ultimo = null;
let seq = 0;

function urlEstado() {
  const p = new URLSearchParams();
  if (modo === 'ubicacion' && coords) {
    p.set('lat', coords.lat.toFixed(4));
    p.set('lon', coords.lon.toFixed(4));
  } else {
    p.set('zona', zona);
  }
  if (destino?.zona) p.set('destZona', destino.zona);
  else if (destino) {
    p.set('destLat', destino.lat.toFixed(4));
    p.set('destLon', destino.lon.toFixed(4));
    p.set('destNombre', destino.nombre.slice(0, 80));
  }
  return p;
}

async function cargar() {
  const id = ++seq;
  const btn = $('refrescar');
  btn.classList.add('loading');
  btn.disabled = true;
  try {
    // La evaluación corre en el navegador: las coordenadas GPS no salen del dispositivo.
    const data = await evaluar(parametrosEstado(urlEstado()));
    if (id !== seq) return;
    ultimo = data;
    pintar(ultimo);
  } catch (e) {
    if (id !== seq) return;
    $('nivel').textContent = 'No se pudo consultar';
    $('frase').textContent = e.message;
  } finally {
    if (id === seq) {
      btn.classList.remove('loading');
      btn.disabled = false;
      clearTimeout(timer);
      timer = setTimeout(refrescar, REFRESCO_MS);
    }
  }
}

// En modo ubicación, cada refresco intenta actualizar la posición en silencio; si falla, se usa la última.
async function refrescar() {
  if (modo === 'ubicacion') {
    try { coords = await pedirPosicion(); } catch {}
  }
  return cargar();
}

// ───────────── Ubicación ─────────────

function pedirPosicion() {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) { reject({ code: 0 }); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
      (err) => reject(err),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  });
}

const MSG_UBIC = {
  0: 'Este navegador no permite compartir la ubicación. Elige tu zona en la lista.',
  1: 'No diste permiso para usar tu ubicación. Puedes activarlo en el navegador o elegir tu zona en la lista.',
  2: 'No pudimos saber dónde estás en este momento. Seguimos con la zona elegida.',
  3: 'Tu ubicación tardó demasiado en llegar. Seguimos con la zona elegida.',
  fuera: 'Estás fuera del Valle de Aburrá, así que mostramos Medellín Centro.',
};

function mensajeUbic(texto = '', tipo = '') {
  const el = $('ubicMsg');
  el.textContent = texto;
  el.dataset.tipo = tipo;
}

function pintarControlesUbic(estado) {
  const activa = modo === 'ubicacion';
  const btn = $('ubicar');
  $('ubicChip').hidden = !activa;
  btn.hidden = activa;
  $('zona').hidden = activa;
  const buscando = estado === 'buscando';
  btn.classList.toggle('loading', buscando);
  btn.setAttribute('aria-busy', String(buscando));
  btn.disabled = buscando;
  $('ubicarTxt').textContent = buscando ? 'Ubicando…' : 'Usar mi ubicación';
}

// Llamada tras el clic del usuario, o al cargar si ya había aceptado antes y el permiso sigue concedido.
async function activarUbicacion({ silencioso = false } = {}) {
  pintarControlesUbic('buscando');
  if (!silencioso) mensajeUbic('Buscando tu ubicación…');
  try {
    coords = await pedirPosicion();
  } catch (err) {
    const code = err?.code ?? 2;
    if (code === 1) LS.set('ubicacion', null);
    pintarControlesUbic();
    mensajeUbic(silencioso && code !== 1 ? '' : MSG_UBIC[code] || MSG_UBIC[2], 'error');
    return false;
  }
  modo = 'ubicacion';
  LS.set('ubicacion', '1');
  quitarZonaDeUrl();
  pintarControlesUbic();
  mensajeUbic('');
  await cargar();
  return true;
}

function desactivarUbicacion() {
  modo = 'zona';
  coords = null;
  LS.set('ubicacion', null);
  pintarControlesUbic();
  mensajeUbic('');
  guardarZona(zona);
  cargar();
  $('ubicar').focus();
}

// ───────────── Destino ─────────────

function fijarDestino(d) {
  destino = d;
  LS.set('destino', d ? JSON.stringify(d) : null);
  $('destino').value = d ? d.nombre : '';
  $('destQuitar').hidden = !d;
  $('destAnuncio').textContent = d ? `Destino: ${d.nombre}.` : 'Destino quitado.';
  cerrarLista();
  pintarChips();
  cargar();
}

function pintarChips() {
  const zonas = ultimo?.zonas;
  const el = $('zchips');
  if (!zonas) return;
  if (!el.childElementCount) {
    el.innerHTML = Object.entries(zonas)
      .map(([k, v]) => `<button type="button" class="zchip" data-zona="${esc(k)}" aria-pressed="false">${esc(v.replace(/\s*\(.*\)$/, ''))}</button>`).join('');
  }
  for (const b of el.children) b.setAttribute('aria-pressed', String(destino?.zona === b.dataset.zona));
}

$('zchips').addEventListener('click', (e) => {
  const b = e.target.closest('.zchip');
  if (!b) return;
  const k = b.dataset.zona;
  if (destino?.zona === k) { fijarDestino(null); return; }
  fijarDestino({ zona: k, nombre: ultimo?.zonas?.[k] || k });
});

// Autocompletar (patrón combobox de ARIA)
const input = $('destino');
const lista = $('destLista');
let resultados = [];
let activo = -1;
let debounce;
let buscarCtl;

function cerrarLista() {
  lista.hidden = true;
  lista.innerHTML = '';
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  resultados = [];
  activo = -1;
}

function pintarLista(items, vacio = '') {
  resultados = items;
  activo = -1;
  input.removeAttribute('aria-activedescendant');
  if (!items.length && !vacio) { cerrarLista(); return; }
  lista.innerHTML = items.length
    ? items.map((r, i) => `<li role="option" id="dest-opt-${i}" aria-selected="false" data-i="${i}">
        <span class="opt__n">${esc(r.nombre)}</span>${r.detalle || r.municipio ? `<span class="opt__d">${esc(r.detalle || r.municipio)}</span>` : ''}</li>`).join('')
    : `<li class="opt--vacio" aria-disabled="true">${esc(vacio)}</li>`;
  lista.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  $('destAnuncio').textContent = items.length ? `${items.length} sugerencias.` : vacio;
}

function marcar(i) {
  const opts = lista.querySelectorAll('[role=option]');
  if (!opts.length) return;
  activo = (i + opts.length) % opts.length;
  opts.forEach((o, j) => o.setAttribute('aria-selected', String(j === activo)));
  input.setAttribute('aria-activedescendant', opts[activo].id);
  opts[activo].scrollIntoView({ block: 'nearest' });
}

function elegir(r) {
  if (!r) return;
  const zonas = ultimo?.zonas || {};
  const clave = r.tipo === 'zona' ? Object.keys(zonas).find((k) => norm(zonas[k]) === norm(r.nombre) || norm(k) === norm(r.nombre)) : null;
  if (clave) fijarDestino({ zona: clave, nombre: zonas[clave] });
  else if (Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lon))) {
    fijarDestino({ lat: Number(r.lat), lon: Number(r.lon), nombre: String(r.nombre).slice(0, 80) });
  }
}

async function buscar(q) {
  buscarCtl?.abort();
  buscarCtl = new AbortController();
  try {
    const res = await fetch(`/api/buscar?q=${encodeURIComponent(q)}`, { signal: buscarCtl.signal });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (input.value.trim() !== q || document.activeElement !== input) return;
    pintarLista((data?.resultados || []).slice(0, 8), 'No encontramos ese lugar en el valle.');
  } catch (e) {
    if (e?.name === 'AbortError') return;
    // Sin búsqueda en el servidor: al menos ofrecer las zonas que coinciden.
    const zonas = Object.entries(ultimo?.zonas || {}).filter(([k, v]) => norm(v).includes(norm(q)) || norm(k).includes(norm(q)));
    pintarLista(zonas.map(([, v]) => ({ nombre: v, tipo: 'zona' })), 'La búsqueda no está disponible; elige una zona.');
  }
}

input.addEventListener('input', () => {
  clearTimeout(debounce);
  const q = input.value.trim();
  $('destQuitar').hidden = !q && !destino;
  if (q.length < 3) { buscarCtl?.abort(); cerrarLista(); return; }
  debounce = setTimeout(() => buscar(q), 300);
});

input.addEventListener('keydown', (e) => {
  const abierta = !lista.hidden && resultados.length > 0;
  if (e.key === 'ArrowDown') { e.preventDefault(); if (abierta) marcar(activo + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (abierta) marcar(activo - 1); }
  else if (e.key === 'Enter') {
    if (abierta) { e.preventDefault(); elegir(resultados[Math.max(0, activo)]); }
  } else if (e.key === 'Escape') {
    if (!lista.hidden) { e.preventDefault(); cerrarLista(); }
    else if (input.value !== (destino?.nombre || '')) { e.preventDefault(); input.value = destino?.nombre || ''; }
  }
});

// mousedown para que el clic no le quite el foco al input antes de elegir.
lista.addEventListener('mousedown', (e) => e.preventDefault());
lista.addEventListener('click', (e) => {
  const li = e.target.closest('[role=option]');
  if (li) elegir(resultados[Number(li.dataset.i)]);
});

input.addEventListener('blur', () => {
  setTimeout(() => {
    if (document.activeElement === input) return;
    cerrarLista();
    clearTimeout(debounce);
    input.value = destino?.nombre || '';
    $('destQuitar').hidden = !destino;
  }, 150);
});

$('destQuitar').addEventListener('click', () => {
  if (destino) fijarDestino(null);
  else { input.value = ''; cerrarLista(); $('destQuitar').hidden = true; }
  input.focus();
});

// ───────────── Pintar ─────────────

const fmtKm = (n) => Number(n).toLocaleString('es-CO', { maximumFractionDigits: 1 });
const minuscula = (s) => (/^Tu ubicación/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const RX_DESTINO = /^En tu destino(?:\s*\(([^)]*)\))?\s*:\s*/i;

function pintar(d) {
  const sel = $('zona');
  if (!sel.options.length) sel.innerHTML = Object.entries(d.zonas).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');

  const enValle = d.zona?.clave && d.zonas && d.zona.clave in d.zonas;
  if (modo === 'ubicacion' && d.zona?.fueraDelValle) {
    // El servidor cayó a Medellín Centro: volvemos al modo zona y lo decimos.
    modo = 'zona';
    coords = null;
    zona = enValle ? d.zona.clave : ZONA_DEFECTO;
    pintarControlesUbic();
    mensajeUbic(MSG_UBIC.fuera, 'aviso');
  } else if (modo === 'zona' && enValle) {
    zona = d.zona.clave;
  }
  sel.value = zona;
  if (modo === 'ubicacion') {
    const cerca = d.zona?.municipio ? `Tu ubicación, cerca de ${d.zona.municipio}` : 'Tu ubicación';
    $('ubicChip').title = cerca;
  }

  const t = d.destino || null;
  const idx = d.indice;
  $('hero').dataset.lvl = idx?.clave || '';
  $('hero').classList.toggle('con-destino', !!t);
  $('score').textContent = idx ? idx.score : '–';
  const origen = d.zona?.nombre || 'Medellín Centro';
  $('heroZona').textContent = t
    ? `De ${minuscula(origen)} a ${t.nombre}, ${d.horaLocal}`
    : `${origen}, ${d.horaLocal}`;
  $('nivel').textContent = idx ? `${t ? 'Viaje con dificultad' : 'Dificultad'} ${idx.titulo.toLowerCase()}` : 'Sin datos suficientes';
  $('frase').textContent = idx?.frase || '';

  const c = d.componentes || {};
  const meter = (nombre, comp, extra = '') => `
    <div class="meter" data-lvl="${esc(comp?.nivel?.clave || '')}">
      <span>${nombre}${extra ? `<small>${extra}</small>` : ''}</span>
      <span class="meter__track"><i style="width:${comp ? Math.max(3, comp.score) : 0}%"></i></span>
      <b>${comp ? comp.score : '–'}</b>
    </div>`;
  $('meters').innerHTML =
    meter('Clima', c.clima, t ? 'el peor del viaje' : '') +
    meter('Tráfico', c.trafico, c.trafico?.modo === 'estimado' ? 'estimado' : 'en vivo') +
    meter('Metro', c.metro, t ? 'líneas del viaje' : '');
  pintarMetroHero(d.metro);

  $('actualizado').textContent = `Actualizado a las ${new Date(d.generado).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}. Se refresca solo cada 5 minutos.`;

  const rec = (r, texto = r.texto) => `<li data-lvl="${LVL_PRIORIDAD[r.prioridad] || ''}"><span class="tag">${esc(TAGS[r.icono] || 'Aviso')}</span><span>${esc(texto)}</span></li>`;
  const recs = d.recomendaciones || [];
  const propias = recs.filter((r) => !RX_DESTINO.test(r.texto || ''));
  const enDestino = recs.filter((r) => RX_DESTINO.test(r.texto || ''));
  $('recs').innerHTML = propias.map((r) => rec(r)).join('');
  $('recsDest').hidden = !enDestino.length;
  $('recsDestTitulo').textContent = `En tu destino${t ? `, ${t.nombre}` : ''}`;
  $('recsDestLista').innerHTML = enDestino.map((r) => {
    const s = r.texto.replace(RX_DESTINO, '');
    return rec(r, s.charAt(0).toUpperCase() + s.slice(1));
  }).join('');

  badge('bClima', c.clima);
  badge('bTrafico', c.trafico);
  badge('bMetro', c.metro);
  pintarClima(d.siata);
  pintarTrafico(d.trafico, d.zona);
  pintarMetro(d.metro);
  pintarDestino(d);
  pintarChips();
  dibujarValle();
  notaValle(d);
}

// Tablero del Metro en la primera vista: las 12 líneas con su punto de estado y un resumen.
function pintarMetroHero(m) {
  const el = $('mstrip');
  if (!m?.ok || !m.lineas?.length) { el.innerHTML = '<span class="mstrip__sum">Metro sin datos</span>'; return; }
  const operativas = m.lineas.filter((l) => l.nivel !== 'construccion');
  const afectadas = operativas.filter((l) => l.severidad > 0).sort((x, y) => y.severidad - x.severidad);
  const peor = afectadas[0];
  const lvl = !peor ? 'baja' : peor.severidad >= 70 ? 'muy_alta' : peor.severidad >= 40 ? 'alta' : 'moderada';
  const resumen = !afectadas.length
    ? `Todas las líneas normales (${operativas.length} de ${operativas.length})`
    : afectadas.length === 1
      ? `${peor.nombre}: ${peor.estado.toLowerCase()}`
      : `${afectadas.length} líneas con novedad: ${afectadas.map((l) => l.id).join(', ')}`;
  el.innerHTML = `
    <div class="mstrip__head"><span class="mstrip__k">Metro</span><span class="mstrip__sum" data-lvl="${lvl}">${esc(resumen)}</span></div>
    <div class="mstrip__lineas">${m.lineas.map((l) => `<span class="mchip" data-n="${esc(l.nivel)}" style="--c:${esc(l.color)}" title="${esc(`${l.nombre}, ${l.tipo}: ${l.estado}`)}">${esc(l.id)}<i></i></span>`).join('')}</div>`;
}

function badge(id, comp) {
  const el = $(id);
  el.dataset.lvl = comp?.nivel?.clave || '';
  el.textContent = comp ? `${comp.nivel.titulo} · ${comp.score}` : 'Sin datos';
}

const PIN_DESTINO = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 22s-7-6.4-7-12a7 7 0 0 1 14 0c0 5.6-7 12-7 12z" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="10" r="2.6" fill="currentColor"/></svg>';

function periodoTxt(p) {
  if (!p) return '';
  if (typeof p === 'string') return p;
  return p.nombre ? `${p.nombre}: ${String(p.probabilidad || '–').toLowerCase()}` : '';
}

function pintarDestino(d) {
  const el = $('destResumen');
  const t = d.destino;
  if (!t) { el.hidden = true; el.innerHTML = ''; return; }
  const ix = t.indice;
  const ll = t.lluvia;
  const rd = t.radar;
  const lluviaTxt = ll?.maxCerca
    ? `${ll.maxCerca.texto || 'Lloviendo'}${Number.isFinite(ll.maxCerca.mmh) ? `, ${ll.maxCerca.mmh.toFixed(1)} mm/h` : ''}`
    : ll ? 'Sin lluvia' : 'Sin datos';
  const radarTxt = rd && !rd.error ? (rd.max ? `${rd.texto}${rd.cobertura != null ? `, ${rd.cobertura}%` : ''}` : 'Sin ecos') : '';
  const pron = [periodoTxt(t.pronostico?.actual), periodoTxt(t.pronostico?.siguiente)].filter(Boolean);
  const colores = Object.fromEntries((d.metro?.lineas || []).map((l) => [l.id, l.color]));
  const afectadas = new Set((t.metro?.afectadas || []).map((a) => (typeof a === 'string' ? a : a?.id)));
  const lineas = t.metro?.lineas;
  const metroHtml = Array.isArray(lineas)
    ? lineas.length
      ? `<span class="dest__lineas">${lineas.map((id) => `<span class="mini-linea${afectadas.has(id) ? ' afectada' : ''}" style="--c:${esc(colores[id] || '#4f97ff')}" title="Línea ${esc(id)}${afectadas.has(id) ? ', con novedades' : ''}">${esc(id)}</span>`).join('')}</span>${afectadas.size ? '<small>Con novedades</small>' : ''}`
      : 'Sin Metro, ve en bus'
    : 'Sin datos';
  const donde = [t.municipio && norm(t.municipio) !== norm(t.nombre) ? t.municipio : '', Number.isFinite(t.distanciaKm) ? `${fmtKm(t.distanciaKm)} km${t.sector ? ` al ${t.sector}` : ''}` : ''].filter(Boolean).join(' · ');

  el.hidden = false;
  el.innerHTML = `
    <div class="dest__head">
      <span class="dest__pin">${PIN_DESTINO}</span>
      <div class="dest__title">
        <p class="dest__k">Tu destino</p>
        <h2>${esc(t.nombre)}</h2>
        ${donde ? `<p class="dest__meta">${esc(donde)}</p>` : ''}
      </div>
      ${ix ? `<div class="dest__score" data-lvl="${esc(ix.clave || '')}"><strong>${esc(ix.score)}</strong><span>Allá, ${esc(String(ix.titulo || '').toLowerCase())}</span></div>` : ''}
    </div>
    <dl class="dest__kv">
      <div><dt>Lluvia ahora</dt><dd>${esc(lluviaTxt)}</dd></div>
      ${radarTxt ? `<div><dt>Radar</dt><dd>${esc(radarTxt)}</dd></div>` : ''}
      ${pron.length ? `<div><dt>Pronóstico</dt><dd>${pron.map(esc).join('<br>')}</dd></div>` : ''}
      <div><dt>Metro</dt><dd>${metroHtml}</dd></div>
    </dl>`;
}

// ───────────── El valle: perfil norte → sur ─────────────

function lluviaPorParada(d) {
  const out = {};
  for (const m of d?.siata?.lluvia?.municipios || []) out[norm(m.municipio)] = m;
  return out;
}

const idxParada = (m) => (m ? PARADAS.findIndex((p) => p.m === norm(m)) : -1);
function paradaDe(lugar) {
  if (!lugar) return -1;
  let i = idxParada(lugar.municipio);
  if (i < 0) {
    const k = lugar.zonaPronostico || lugar.clave;
    i = idxParada(ZONA_A_PARADA[k] || k);
  }
  if (i < 0) i = idxParada(lugar.nombre);
  return i;
}

function dibujarValle() {
  const fig = $('valley');
  const W = fig.clientWidth, H = fig.clientHeight;
  if (!W || !H) return;
  const d = ultimo;
  const lluvia = lluviaPorParada(d);
  let iO = paradaDe(d?.zona);
  if (iO < 0) iO = idxParada('medellin');
  const iD = paradaDe(d?.destino);
  const lineaA = d?.metro?.lineas?.find((l) => l.id === 'A');
  // Las paradas se alinean con la columna de texto (.inner, máx. 1240 px) aunque el paisaje vaya a todo el ancho.
  const nota = $('valleyNote');
  const figL = fig.getBoundingClientRect().left;
  const nr = nota.getBoundingClientRect();
  const ncs = getComputedStyle(nota);
  const colL = nr.left - figL + parseFloat(ncs.paddingLeft);
  const colR = figL + W - nr.right + parseFloat(ncs.paddingRight);
  const pad = (Number.isFinite(colL) && Number.isFinite(colR) && nr.width ? Math.max(colL, colR, 16) : Math.max(W * 0.05, 16)) + 18;
  const floorY = H - 58;
  const step = (W - 2 * pad) / (PARADAS.length - 1);
  const angosto = step < 92;   // nombres completos solo si caben ("Copacabana", "La Estrella")
  const xs = PARADAS.map((_, i) => pad + i * step);

  // Montañas con ruido estable (semilla fija) para que no "salten" en cada refresco.
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sierra = (base, amp, n, fill) => {
    let p = `M0 ${floorY} L0 ${base}`;
    for (let i = 0; i <= n; i++) {
      const x = (i / n) * W;
      const y = base - amp * (0.35 + 0.65 * rnd());
      const cx = x - W / n / 2;
      p += ` Q${cx.toFixed(1)} ${(y - amp * 0.25).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return `<path d="${p} L${W} ${floorY} Z" fill="${fill}"/>`;
  };

  const hora = Number((d?.horaLocal || '12:00').split(':')[0]);
  const deDia = hora >= 6 && hora < 18;
  const hayLluvia = Object.keys(lluvia).length > 0;
  const cielo = hayLluvia ? ['#0b2b24', '#1d4a40'] : deDia ? ['#0b2b24', '#245c4c'] : ['#081f1a', '#123a30'];

  let s = `<defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${cielo[0]}"/><stop offset="1" stop-color="${cielo[1]}"/></linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#14402f"/><stop offset="1" stop-color="#0b2b24"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#sky)"/>`;

  if (!hayLluvia) {
    const cx = W - pad - 10, cy = H * 0.2;
    s += deDia
      ? `<circle cx="${cx}" cy="${cy}" r="30" fill="#ffd451" opacity=".18"/><circle cx="${cx}" cy="${cy}" r="18" fill="#ffd451"/>`
      : `<circle cx="${cx}" cy="${cy}" r="16" fill="#e9f0ec"/><circle cx="${cx + 7}" cy="${cy - 5}" r="14" fill="${cielo[0]}"/>`;
  }

  s += sierra(floorY - H * 0.42, H * 0.2, 9, '#17463a');
  s += sierra(floorY - H * 0.27, H * 0.17, 13, '#20594a');
  s += sierra(floorY - H * 0.13, H * 0.12, 18, '#2a6d59');
  s += `<rect x="0" y="${floorY - 14}" width="${W}" height="${H - floorY + 14}" fill="url(#floor)"/>`;

  // Río Medellín
  let rio = `M0 ${floorY + 8}`;
  for (let x = 0; x <= W; x += 40) rio += ` Q${x + 20} ${(x / 40) % 2 ? floorY + 3 : floorY + 13} ${x + 40} ${floorY + 8}`;
  s += `<path d="${rio}" fill="none" stroke="#5fb8cf" stroke-width="3" opacity=".55"/>`;

  // Nubes y lluvia por municipio
  const nubeColor = ['#d9e4e0', '#c3d1cc', '#94a8a2', '#6c807b', '#4c5c58'];
  const yNube = Math.max(H * 0.2, 66);   // deja aire para la etiqueta mm/h bajo "Norte" / "Sur"
  const etiquetas = step > 84;
  PARADAS.forEach((p, i) => {
    const r = lluvia[p.m];
    if (!r) return;
    const x = xs[i], k = Math.max(1, Math.min(4, r.cat));
    const w = Math.min(step * 0.95, 34 + k * 10);
    const col = nubeColor[k];
    for (let j = 0; j < 3 + k * 3; j++) {
      const dx = (j / (2 + k * 3) - 0.5) * w * 0.9;
      const y0 = yNube + 14 + ((j * 37) % 18);
      s += `<line class="drop" x1="${(x + dx).toFixed(1)}" y1="${y0}" x2="${(x + dx - 4).toFixed(1)}" y2="${y0 + 14 + k * 3}" stroke="#8fd3ff" stroke-width="2" stroke-linecap="round" style="animation-delay:${((j * 0.17) % 1).toFixed(2)}s"/>`;
    }
    s += `<g fill="${col}"><ellipse cx="${x}" cy="${yNube + 6}" rx="${w / 2}" ry="${8 + k}"/><circle cx="${x - w * 0.2}" cy="${yNube}" r="${8 + k * 2}"/><circle cx="${x + w * 0.12}" cy="${yNube - 4}" r="${10 + k * 2.5}"/></g>`;
    if (etiquetas || r === Object.values(lluvia).sort((a, b) => b.mmh - a.mmh)[0]) {
      const xt = Math.min(Math.max(x, 32), W - 32);
      s += `<text x="${xt}" y="${yNube - 22 - k * 2}" text-anchor="middle" font-size="13" font-weight="600" fill="#eef6f1" style="paint-order:stroke;stroke:#0b2b24;stroke-width:4px">${r.mmh.toFixed(r.mmh < 10 ? 1 : 0)} mm/h</text>`;
    }
  });

  const yA = floorY - 4;
  const hayViaje = iD >= 0 && iD !== iO;

  // Tramo del viaje resaltado sobre el piso del valle, por debajo de la Línea A.
  if (hayViaje) {
    const x1 = Math.min(xs[iO], xs[iD]), x2 = Math.max(xs[iO], xs[iD]);
    s += `<line x1="${x1}" y1="${yA}" x2="${x2}" y2="${yA}" stroke="#74f846" stroke-opacity=".42" stroke-width="20" stroke-linecap="round"/>`;
  }

  // Línea A: Niquía (Bello) → La Estrella
  const iA = PARADAS.findIndex((p) => p.m === 'bello');
  const fA = PARADAS.findIndex((p) => p.m === 'la estrella');
  const aNormal = !lineaA || lineaA.severidad === 0;
  const aColor = aNormal ? '#4f97ff' : lineaA.nivel === 'sin_operacion' ? '#fa221e' : '#fff50d';
  s += `<line x1="${xs[iA]}" y1="${yA}" x2="${xs[fA]}" y2="${yA}" stroke="${aColor}" stroke-width="6" stroke-linecap="round" ${aNormal ? '' : 'stroke-dasharray="10 6"'}/>`;
  // Rótulo "A" a la izquierda de Niquía, a la altura de la línea, para no chocar con un pin en Bello.
  s += `<text x="${xs[iA] - 11}" y="${yA + 4.5}" font-size="13" font-weight="800" fill="${aColor}" text-anchor="end" style="paint-order:stroke;stroke:#0b2b24;stroke-width:4px">A</text>`;

  // Arco del viaje: de la cabeza del pin de origen a la del destino.
  if (hayViaje) {
    const xo = xs[iO], xd = xs[iD], y0 = yA - 50;
    const alto = Math.min(H * 0.28, 22 + Math.abs(xd - xo) * 0.22);
    s += `<path d="M${xo} ${y0} Q${(xo + xd) / 2} ${y0 - alto * 2} ${xd} ${y0}" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-dasharray="2 7" stroke-linecap="round" opacity=".9"/>`;
  }

  // Paradas
  const mismoLugar = iD >= 0 && iD === iO;
  PARADAS.forEach((p, i) => {
    const x = xs[i];
    const tuya = i === iO;
    const dest = i === iD;
    const enA = i >= iA && i <= fA;
    const fill = tuya ? '#74f846' : dest ? '#0b2b24' : enA ? '#ffffff' : '#a9c7ba';
    const stroke = dest && !tuya ? '#ffffff' : '#0b2b24';
    s += `<circle cx="${x}" cy="${yA}" r="${tuya || dest ? 8 : 5}" fill="${fill}" stroke="${stroke}" stroke-width="${dest && !tuya ? 3 : 2.5}"/>`;
    const label = angosto ? p.c : p.n;
    const col = tuya ? '#74f846' : dest ? '#ffffff' : '#cfe2d9';
    s += `<text x="${x}" y="${floorY + 34}" text-anchor="middle" font-size="${angosto ? 12 : 14}" font-weight="${tuya || dest ? 700 : 500}" fill="${col}">${esc(label)}</text>`;
  });

  // Pines: origen verde y relleno; destino con contorno blanco. Si coinciden, se separan un poco.
  const pin = (x, origen) => origen
    ? `<path d="M${x} ${yA - 12} l-9 -14 a11 11 0 1 1 18 0 z" fill="#74f846"/><circle cx="${x}" cy="${yA - 33}" r="4" fill="#0b2b24"/>`
    : `<path d="M${x} ${yA - 12} l-9 -14 a11 11 0 1 1 18 0 z" fill="#0b2b24" stroke="#ffffff" stroke-width="2.5" stroke-linejoin="round"/><circle cx="${x}" cy="${yA - 33}" r="4" fill="#ffffff"/>`;
  const sep = mismoLugar ? Math.min(13, step * 0.3) : 0;
  if (iD >= 0) s += pin(xs[iD] + sep, false);
  s += pin(xs[iO] - sep, true);

  s += `<text x="${pad - 18}" y="18" font-size="13" fill="#a9c7ba">Norte</text><text x="${W - pad + 18}" y="18" font-size="13" fill="#a9c7ba" text-anchor="end">Sur</text>`;

  fig.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-hidden="true">${s}</svg>`;
}

function notaValle(d) {
  const ll = d.siata?.lluvia;
  const a = d.metro?.lineas?.find((l) => l.id === 'A');
  const partes = [];
  if (d.destino) partes.push(`Pin verde: origen. Pin blanco: ${d.destino.nombre}.`);
  if (ll && !ll.error) {
    partes.push(ll.municipios.length
      ? `Lloviendo ahora en ${ll.municipios.map((m) => PARADAS.find((p) => p.m === norm(m.municipio))?.n || m.municipio).join(', ')} según ${ll.lloviendoValle} ${ll.lloviendoValle === 1 ? "pluviómetro" : "pluviómetros"} de SIATA.`
      : 'Ningún pluviómetro del valle registra lluvia en este momento.');
  }
  if (a) partes.push(`Línea A: ${a.estado.toLowerCase()}.`);
  $('valleyNote').textContent = partes.join(' ');
}

new ResizeObserver(() => { if (ultimo) dibujarValle(); }).observe($('valley'));

// ───────────── Tarjetas ─────────────

function pintarClima(s) {
  const el = $('clima');
  if (!s?.ok) { el.innerHTML = `<p class="error">SIATA no respondió: ${esc(s?.error)}</p>`; return; }
  const parts = [];
  const { lluvia: ll, pronostico: pr, radar: rd, goes: gs, quebradas: q } = s;

  if (!ll.error) {
    const cerca = ll.maxCerca;
    parts.push(`<div><p class="sub">Ahora en tu zona</p><dl class="kv">
      <dt>Lluvia medida</dt><dd>${cerca ? `${esc(cerca.texto)}, ${cerca.mmh.toFixed(1)} mm/h` : 'Sin lluvia'}</dd>
      ${!rd.error ? `<dt>Radar, 8 km</dt><dd>${rd.max ? `${esc(rd.texto)}, ${rd.cobertura}%` : 'Sin ecos'}</dd>` : ''}
      ${!gs.error ? `<dt>Satélite GOES</dt><dd>${esc(gs.texto)}</dd>` : ''}
      <dt>Pluviómetros mojados</dt><dd>${ll.lloviendoValle} de ${ll.estacionesValle}</dd>
    </dl></div>`);
  }
  if (!pr.error) {
    parts.push(`<div><p class="sub">Probabilidad de lluvia hoy, ${pr.tempMin ?? '–'}° a ${pr.tempMax ?? '–'}°C</p>
      <div class="periodos">${pr.hoy.map((p) => `<div class="periodo ${p.nombre === pr.actual?.nombre ? 'actual' : ''}" data-lvl="${LVL_PROB[p.probabilidad] || ''}">${esc(p.nombre)}<b>${esc((p.probabilidad || '–').toLowerCase())}</b></div>`).join('')}</div></div>`);
  }
  if (!rd.error && rd.alrededor.length) {
    parts.push(`<div><p class="sub">Lo que viene, radar a 8–30 km</p><ul class="list">${rd.alrededor
      .map((a) => `<li><span>Al ${esc(a.sector)}</span><span class="r">${esc(rd.escala[a.max])}, ${a.cobertura}%</span></li>`).join('')}</ul></div>`);
  }
  if (!q.error) {
    const alertas = q.enAlerta.filter((x) => x.sev >= 1).slice(0, 4);
    parts.push(`<div><p class="sub">Quebradas, ${q.monitoreadas} sensores</p>${alertas.length
      ? `<ul class="list">${alertas.map((x) => `<li><span>${esc(x.nombre)}</span><span class="r">${esc(x.texto)}</span></li>`).join('')}</ul>`
      : '<p class="quiet">Todas en nivel normal.</p>'}</div>`);
    parts.push(`<div><p class="sub">Encharcamiento en vías, ${q.sensoresViales} sensores</p>${q.viasEncharcadas.length
      ? `<ul class="list">${q.viasEncharcadas.map((x) => `<li><span>${esc(x.nombre)}</span><span class="r">${esc(x.texto)}</span></li>`).join('')}</ul>`
      : '<p class="quiet">Sin agua acumulada en las vías monitoreadas.</p>'}</div>`);
  }
  el.innerHTML = parts.join('') || '<p class="quiet">Sin datos.</p>';
}

function pintarTrafico(t, zonaInfo) {
  const el = $('trafico');
  // Nunca se ponen coordenadas GPS en enlaces externos: se centra en el destino elegido o en la zona, o en el mapa general.
  const foco = ultimo?.destino || (zonaInfo?.origen !== 'ubicacion' && zonaInfo?.clave !== 'ubicacion' && modo === 'zona' ? zonaInfo : null);
  const waze = Number.isFinite(foco?.lat) && Number.isFinite(foco?.lon)
    ? `https://www.waze.com/es/live-map/directions?latlng=${foco.lat}%2C${foco.lon}`
    : 'https://www.waze.com/es/live-map/';
  $('fuenteTrafico').innerHTML = t?.modo === 'tomtom'
    ? '<a href="https://developer.tomtom.com/" target="_blank" rel="noopener">TomTom Traffic</a>'
    : `un estimado por hora pico (<a href="${waze}" target="_blank" rel="noopener">ver Waze</a>)`;
  if (!t?.ok) { el.innerHTML = `<p class="error">Sin datos de tráfico: ${esc(t?.error)}</p>`; return; }

  if (t.modo === 'tomtom') {
    const nivel = (c) => (c.cerrada || c.congestion >= 50 ? 'muy_alta' : c.congestion >= 30 ? 'alta' : c.congestion >= 15 ? 'moderada' : 'baja');
    el.innerHTML = `
      <dl class="kv"><dt>Congestión media</dt><dd>${t.congestionPromedio}%</dd><dt>Incidentes activos</dt><dd>${t.totalIncidentes}</dd></dl>
      <div><p class="sub">Corredores principales</p><ul class="list">${t.corredores.filter((c) => !c.error).map((c) => `
        <li data-lvl="${nivel(c)}" style="display:block"><div style="display:flex;justify-content:space-between;gap:10px"><span>${esc(c.nombre)}</span><span class="r">${c.cerrada ? 'Cerrada' : `${c.velocidad} de ${c.velocidadLibre} km/h`}</span></div><div class="bar"><i style="width:${Math.max(3, c.congestion)}%"></i></div></li>`).join('')}</ul></div>
      ${t.incidentes.length ? `<div><p class="sub">Incidentes</p><ul class="list">${t.incidentes.slice(0, 8).map((i) => `<li><span>${esc(i.tipo)}${i.desde ? `, ${esc(i.desde)}` : ''}</span><span class="r">${i.retrasoMin ? `+${i.retrasoMin} min` : esc(i.magnitud)}</span></li>`).join('')}</ul></div>` : ''}
      <a class="linkbtn" href="${waze}" target="_blank" rel="noopener">Abrir Waze en vivo ↗</a>`;
  } else {
    el.innerHTML = `
      <dl class="kv"><dt>Franja horaria</dt><dd>${esc(t.franja)}</dd><dt>La lluvia lo empeora</dt><dd>${t.lloviendo ? 'Sí' : 'No'}</dd>
      ${t.viasEncharcadas?.length ? `<dt>Vías encharcadas</dt><dd>${t.viasEncharcadas.length}</dd>` : ''}</dl>
      <p class="note">Este puntaje es un estimado. Waze bloquea las consultas automáticas, así que para ver trancones reales abre el mapa o configura <code>TOMTOM_API_KEY</code>.</p>
      <a class="linkbtn" href="${waze}" target="_blank" rel="noopener">Abrir Waze en vivo ↗</a>`;
  }
}

function pintarMetro(m) {
  const el = $('metro');
  if (!m?.ok) { el.innerHTML = `<p class="error">El Metro no respondió: ${esc(m?.error)}</p>`; return; }
  const afectadas = m.lineas.filter((l) => l.severidad > 0);
  el.innerHTML = `
    <div class="lineas">${m.lineas.map((l) => `<div class="linea" data-n="${esc(l.nivel)}" style="--c:${esc(l.color)}" title="${esc(`${l.nombre}, ${l.tipo}: ${l.estado}`)}"><span class="st"></span>${esc(l.id)}</div>`).join('')}</div>
    <div class="legend"><span style="--c:#74f846">Normal</span><span style="--c:#fff50d">Restringido</span><span style="--c:#fa221e">Sin operación</span></div>
    ${afectadas.length
      ? `<ul class="list">${afectadas.map((l) => `<li><span>${esc(l.nombre)}, ${esc(l.tipo)}</span><span class="r">${esc(l.estado)}</span></li>`).join('')}</ul>`
      : `<p class="quiet">Las ${m.lineas.length} líneas operan con normalidad.</p>`}`;
}

$('zona').addEventListener('change', (e) => { zona = e.target.value; guardarZona(zona); cargar(); });
$('refrescar').addEventListener('click', refrescar);
$('ubicar').addEventListener('click', () => activarUbicacion());
$('ubicQuitar').addEventListener('click', desactivarUbicacion);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refrescar(); });

async function iniciar() {
  input.value = destino?.nombre || '';
  $('destQuitar').hidden = !destino;
  // Re-ubicar solo si la persona ya aceptó antes, no hay ?zona= explícito y el permiso sigue concedido (sin volver a preguntar).
  const optIn = LS.get('ubicacion') === '1' && !PRESET.zona && !new URLSearchParams(location.search).has('zona') && 'geolocation' in navigator;
  if (optIn) {
    let estado = 'prompt';
    try { estado = (await navigator.permissions?.query({ name: 'geolocation' }))?.state || 'prompt'; } catch {}
    if (estado === 'granted' && await activarUbicacion({ silencioso: true })) return;
    if (estado === 'denied') LS.set('ubicacion', null);
  }
  cargar();
}
iniciar();
