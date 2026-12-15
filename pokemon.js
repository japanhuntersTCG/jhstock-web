// Pokémon: TCGdex (https://api.tcgdex.net). Precios Cardmarket en EUR, con fecha de actualización.
const { request, num, firstNum, round2, numTokens, pool, strip, sim } = require('./util');
const BASE = () => process.env.JH_TCGDEX || 'https://api.tcgdex.net/v2';
const enc = encodeURIComponent;
const fichaCache = new Map();           // id -> { at, f }
const FRESH_MS = () => Number(process.env.JH_FRESH_MS || 6 * 3600e3);

const list = async (lang, qs) => { const { data } = await request(`${BASE()}/${lang}/cards?${qs}`); return Array.isArray(data) ? data : []; };

// Ficha completa (precios, set, rareza). Si la API falla se usa la última copia guardada.
async function ficha(id) {
  const hit = fichaCache.get(id);
  if (hit && Date.now() - hit.at < FRESH_MS()) return { f: hit.f, stale: false };
  try {
    let r = await request(`${BASE()}/en/cards/${enc(id)}`, { allow404: true });
    if (r.status === 404) r = await request(`${BASE()}/es/cards/${enc(id)}`, { allow404: true });
    if (!r.data) throw new Error('carta no encontrada');
    fichaCache.set(id, { at: Date.now(), f: r.data });
    return { f: r.data, stale: false };
  } catch (e) {
    if (hit) return { f: hit.f, stale: true };
    throw e;
  }
}

function variantsOf(f, rate) {
  const cm = f.pricing && f.pricing.cardmarket, tp = f.pricing && f.pricing.tcgplayer, vs = [];
  if (cm) {
    const a = firstNum(cm.trend, cm.avg7, cm.avg, cm.low);
    const b = firstNum(cm['trend-holo'], cm['avg7-holo'], cm['avg-holo'], cm['low-holo']);
    const ref = (low, avg7) => ({ low: num(low) === null ? null : round2(num(low)), avg7: num(avg7) === null ? null : round2(num(avg7)) });
    if (a !== null) vs.push({ label: 'Normal', eur: round2(a), ...ref(cm.low, cm.avg7), src: 'Cardmarket', at: cm.updated || null });
    if (b !== null) vs.push({ label: 'Holo / Reverse', eur: round2(b), ...ref(cm['low-holo'], cm['avg7-holo']), src: 'Cardmarket', at: cm.updated || null });
  }
  if (!vs.length && tp) {
    for (const [k, p] of Object.entries(tp)) {
      if (!p || typeof p !== 'object') continue;
      const usd = firstNum(p.marketPrice, p.midPrice, p.lowPrice);
      if (usd !== null) vs.push({ label: k, eur: round2(usd * rate), usd, src: 'TCGplayer', at: tp.updated || null });
    }
  }
  if (!vs.length) vs.push({ label: 'Normal', eur: null, src: null, at: null });
  return vs;
}

function normalize(f, rate, stale) {
  const cm = f.pricing && f.pricing.cardmarket;
  const number = f.localId || '';
  return {
    game: 'pokemon', id: f.id, name: f.name, number,
    set: (f.set && f.set.name) || '', rarity: f.rarity || '',
    img: f.image ? `${f.image}/low.webp` : '',
    variants: variantsOf(f, rate), stale: !!stale,
    cmUrl: cm && cm.idProduct ? `https://www.cardmarket.com/es/Pokemon/Products?idProduct=${cm.idProduct}`
      : `https://www.cardmarket.com/es/Pokemon/Products/Search?searchString=${enc((f.name + ' ' + number).trim())}`,
  };
}

// Lista de colecciones (sin las de TCG Pocket), de la más nueva a la más vieja. Se guarda 24 h.
let setsCache = null;
async function sets() {
  if (setsCache && Date.now() - setsCache.at < 24 * 3600e3) return { sets: setsCache.v };
  const [all, pocket] = await Promise.all([request(`${BASE()}/en/sets?sort:field=releaseDate&sort:order=DESC`), request(`${BASE()}/en/series/tcgp`, { allow404: true }).catch(() => ({ data: null }))]);
  const ex = new Set((((pocket && pocket.data) || {}).sets || []).map(s => s.id));
  const v = (Array.isArray(all.data) ? all.data : []).filter(s => !ex.has(s.id)).map(s => ({ id: s.id, name: s.name, count: s.cardCount ? (s.cardCount.total || s.cardCount.official) : null, official: s.cardCount ? s.cardCount.official : null, total: s.cardCount ? s.cardCount.total : null }));   // la API ya los devuelve del más nuevo al más viejo
  setsCache = { at: Date.now(), v }; return { sets: v };
}

async function search({ name, number, total, set, offset = 0, limit = 30 }, ctx) {
  name = (name || '').trim(); number = (number || '').trim(); set = (set || '').trim();
  if (!name && !number && !set) return { cards: [], total: 0 };
  const items = new Map();
  const add = arr => arr.forEach(x => { if (x && x.id && !String(x.image || '').includes('/tcgp/') && !items.has(x.id)) items.set(x.id, x); });
  const gather = async queries => {
    const rs = await Promise.allSettled(queries.map(([l, qs]) => list(l, qs)));
    if (rs.every(r => r.status === 'rejected')) throw rs[0].reason;
    rs.forEach(r => r.status === 'fulfilled' && add(r.value));
  };
  if (set) {
    const r = await request(`${BASE()}/en/sets/${enc(set)}`, { allow404: true });
    const cs = (r.data && r.data.cards) || [];
    const q = strip(name), nt = number ? numTokens(number).join('|') : '';
    add(cs.filter(x => (!q || strip(x.name).includes(q)) && (!nt || numTokens(x.localId).join('|') === nt)));
  }
  else if (name) await gather([['en', `name=${enc(name)}`], ['es', `name=${enc(name)}`]]);
  else {
    const n = /^\d+$/.test(number) ? String(parseInt(number, 10)) : number;
    const forms = /^\d+$/.test(number) ? [...new Set([n, n.padStart(2, '0'), n.padStart(3, '0')])] : [number];
    await gather(forms.map(v => ['en', `localId=${enc(v)}`]));
  }
  let arr = [...items.values()];
  if (number && name && !set) { const q = numTokens(number).join('|'); arr = arr.filter(x => numTokens(x.localId).join('|') === q); }
  const rate = await ctx.rate();
  const warnings = [];
  // Con el total del set (p. ej. 4/102) se filtra mirando la ficha de cada candidata
  if (total && /^\d+$/.test(String(total)) && arr.length > 0 && arr.length <= 80) {
    const fs = await pool(arr, 8, x => ficha(x.id).then(r => ({ r })).catch(() => null));
    const ok = fs.filter(o => o && o.r.f.set && o.r.f.set.cardCount && [o.r.f.set.cardCount.official, o.r.f.set.cardCount.total].includes(+total));
    if (ok.length) {
      const cs = ok.slice(offset, offset + limit).map(o => normalize(o.r.f, rate, o.r.stale));
      if (cs.some(c => c.stale)) warnings.push('Algunos precios son la última copia guardada (la API no respondió).');
      return { cards: cs, total: ok.length, warnings };
    }
  }
  const page = arr.slice(offset, offset + limit);
  let failed = 0;
  const cards = await pool(page, 8, async x => {
    try { const r = await ficha(x.id); return normalize(r.f, rate, r.stale); }
    catch (e) {
      failed++;
      return { game: 'pokemon', id: x.id, name: x.name, number: x.localId || '', set: '', rarity: '', img: x.image ? `${x.image}/low.webp` : '', variants: [{ label: 'Normal', eur: null, src: null, at: null }], cmUrl: `https://www.cardmarket.com/es/Pokemon/Products/Search?searchString=${enc(x.name)}`, error: true };
    }
  });
  if (failed) warnings.push(`No se pudo leer el precio de ${failed} carta(s). Inténtalo de nuevo en unos minutos.`);
  if (cards.some(c => c.stale)) warnings.push('Algunos precios son la última copia guardada (la API no respondió).');
  return { cards, total: arr.length, warnings };
}

async function getPrice(id, ctx) {
  const rate = await ctx.rate();
  const r = await ficha(id);
  return { variants: variantsOf(r.f, rate), stale: r.stale };
}

// Escáner: identifica la carta con lo leído por la cámara (nombre arriba-izquierda, "número/total" abajo).
// 1) número + total -> colecciones con ese total -> ficha exacta (no depende de que el nombre se lea bien).
// 2) si no, por nombre, y si el OCR lo leyó mal, con trozos del nombre; se ordena por parecido.
async function identify({ name, number, total }, ctx) {
  name = (name || '').trim(); number = String(number || '').trim().replace(/^0+(?=\d)/, ''); total = String(total || '').trim().replace(/^0+(?=\d)/, '');
  const rate = await ctx.rate(), got = new Map(); let how = '';
  const keep = (f, stale) => { if (f && f.id && !got.has(f.id) && !String(f.image || '').includes('/tcgp/')) got.set(f.id, normalize(f, rate, stale)); };
  if (/^\d+$/.test(number) && /^\d+$/.test(total)) {
    const ss = (await sets().catch(() => ({ sets: [] }))).sets.filter(s => +s.official === +total || +s.total === +total);
    const ids = ss.slice(0, 25).flatMap(s => [...new Set([number, number.padStart(2, '0'), number.padStart(3, '0')])].map(n => `${s.id}-${n}`));
    await pool(ids, 6, id => ficha(id).then(r => keep(r.f, r.stale)).catch(() => {}));
    if (got.size) how = 'número';
    // número leído mal (p. ej. 104/100 en vez de 136/189): si el nombre no encaja, se buscan también por nombre
    if (got.size && name && Math.max(...[...got.values()].map(c => sim(name, c.name))) < 0.6) { how = 'dudoso'; }
  }
  if ((!got.size || how === 'dudoso') && name) {
    const w = strip(name).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(x => x.length >= 3).sort((a, b) => b.length - a.length);
    const tries = [...new Set([name, w[0], w[0] && w[0].slice(0, 5), w[0] && w[0].slice(0, 4), w[1] && w[1].slice(0, 4)].filter(t => t && t.length >= 3))];
    for (const t of tries) {
      let r = await search({ name: t, number: number && total ? '' : number, limit: 30 }, ctx).catch(() => ({ cards: [] }));
      const cs = (r.cards || []).filter(c => !c.error && sim(name, c.name) >= 0.5);
      if (cs.length) { cs.forEach(c => got.set(c.id, c)); how = how === 'dudoso' ? 'nombre (el número no encaja)' : t === name ? 'nombre' : 'nombre aproximado'; break; }
    }
  }
  if (!got.size && number) { const r = await search({ name: '', number, total, limit: 30 }, ctx).catch(() => ({ cards: [] })); (r.cards || []).forEach(c => got.set(c.id, c)); if (got.size) how = 'número'; }
  const nt = number ? numTokens(number).join('|') : '';
  const cards = [...got.values()].map(c => ({ ...c, score: Math.round(100 * ((name ? sim(name, c.name) : 0.5) + (nt && numTokens(c.number).join('|') === nt ? 0.6 : 0))) / 100 }))
    .sort((a, b) => b.score - a.score);
  const sure = cards.length > 0 && (how === 'número' && (cards.length === 1 || !name || cards[0].score - (cards[1] ? cards[1].score : 0) >= 0.15) || (cards[0].score >= 1.4 && (!cards[1] || cards[1].score < cards[0].score)));
  return { cards: cards.slice(0, 30), how, sure };
}

async function cmUrl(id) {
  const r = await ficha(id), cm = r.f.pricing && r.f.pricing.cardmarket;
  return cm && cm.idProduct ? `https://www.cardmarket.com/en/Pokemon/Products?idProduct=${cm.idProduct}` : null;
}

module.exports = { id: 'pokemon', cmUrl, search, getPrice, sets, identify };
