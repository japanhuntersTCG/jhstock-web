// Utilidades comunes de los proveedores de cartas y precios
const UA = 'JHStock/1.0 (uso personal)';
const RETRY_MS = () => Number(process.env.JH_RETRY_MS || 700);
const sleep = ms => new Promise(r => setTimeout(r, ms));

class ApiError extends Error {
  constructor(msg, status) { super(msg); this.api = true; this.status = status || 0; }
}
const host = u => { try { return new URL(u).host; } catch (e) { return u; } };

// GET con tiempo máximo, reintentos (errores 5xx, 429 y de red) y mensajes claros en español
async function request(url, { headers = {}, timeout = 15000, retries = 2, allow404 = false, text = false } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: text ? 'text/plain,*/*' : 'application/json', ...headers }, signal: ac.signal });
      if (r.status === 404 && allow404) { clearTimeout(t); return { status: 404, data: null }; }
      if (r.status === 429 || r.status >= 500) {
        clearTimeout(t);
        last = new ApiError(`${host(url)} no responde bien (error ${r.status})`, r.status);
        if (i < retries) await sleep(RETRY_MS() * (i + 1));
        continue;
      }
      if (!r.ok) { clearTimeout(t); const e = new ApiError(`${host(url)} respondió con error ${r.status}`, r.status); e.final = true; throw e; }
      const data = text ? await r.text() : await r.json();
      clearTimeout(t);
      return { status: r.status, data };
    } catch (e) {
      clearTimeout(t);
      if (e.final) throw e;
      last = e.api ? e : new ApiError(`No se pudo conectar con ${host(url)}${e.name === 'AbortError' ? ' (tiempo agotado)' : ''}`, 0);
      if (i < retries) await sleep(RETRY_MS() * (i + 1));
    }
  }
  throw last;
}

const num = v => (v === null || v === undefined || v === '' || Number.isNaN(+v)) ? null : +v;
const firstNum = (...vs) => { for (const v of vs) { const n = num(v); if (n !== null && n > 0) return n; } return null; };
const round2 = v => Math.round(v * 100) / 100;
const strip = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// "OP01-003", "003", "3" -> ['op01','3'] / ['3'] : así "3" encuentra "OP01-003" y "136" encuentra "136/167"
const numTokens = s => strip(s).split(/[^a-z0-9]+/).filter(Boolean).map(t => /^\d+$/.test(t) ? String(parseInt(t, 10)) : t);
const numberMatches = (entry, query) => { const q = numTokens(query), e = numTokens(entry); return q.length > 0 && q.every(t => e.includes(t)); };

// Parecido entre dos nombres de 0 a 1 (Levenshtein). Compara también con cada palabra/trozo del nombre de la carta,
// para que "Charizard" se parezca a "Charizard ex" y "Charzard" (OCR) siga dando alto.
const lev = (a, b) => { const m = a.length, n = b.length; if (!m || !n) return Math.max(m, n); let p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[n]; };
const simplify = s => strip(s).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
function sim(q, name) {
  q = simplify(q); name = simplify(name); if (!q || !name) return 0;
  const f = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length);
  const w = name.split(' '), qw = q.split(' ').length, parts = [name];
  for (let i = 0; i < w.length; i++) for (let k = 1; k <= Math.min(qw + 1, w.length - i); k++) parts.push(w.slice(i, i + k).join(' '));
  return Math.max(...parts.map(p => f(q, p) - (p === name ? 0 : 0.04)));
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

module.exports = { UA, sleep, ApiError, request, num, firstNum, round2, strip, numTokens, numberMatches, pool, sim };
