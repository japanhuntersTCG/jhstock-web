// Magic: Scryfall (https://api.scryfall.com). Precio de Cardmarket en EUR (se sincroniza cada 24 h).
const { request, num, round2, sleep, sim, numTokens } = require('./util');
const BASE = () => process.env.JH_SCRYFALL || 'https://api.scryfall.com';
const enc = encodeURIComponent;
const GAP = () => Number(process.env.JH_SCRYFALL_GAP || 550);   // límite oficial: 2 búsquedas/segundo
let nextAt = 0;
async function gate() { const now = Date.now(), at = Math.max(now, nextAt); nextAt = at + GAP(); if (at > now) await sleep(at - now); }

function normalize(c, now) {
  const p = c.prices || {}, vs = [];
  [['Normal', 'eur'], ['Foil', 'eur_foil'], ['Etched', 'eur_etched']].forEach(([label, k]) => {
    const x = num(p[k]); if (x !== null) vs.push({ label, eur: round2(x), src: 'Cardmarket', at: now, maxAgeH: 24 });
  });
  if (!vs.length) vs.push({ label: 'Normal', eur: null, src: null, at: null });
  const img = (c.image_uris && c.image_uris.small) || (c.card_faces && c.card_faces[0] && c.card_faces[0].image_uris && c.card_faces[0].image_uris.small) || '';
  return {
    game: 'magic', id: c.id, name: c.name, number: c.collector_number || '', set: c.set_name || '', rarity: c.rarity || '',
    img, variants: vs,
    cmUrl: c.cardmarket_id ? `https://www.cardmarket.com/es/Magic/Products?idProduct=${c.cardmarket_id}`
      : `https://www.cardmarket.com/es/Magic/Products/Search?searchString=${enc(c.name)}`,
  };
}

let setsCache = null;
async function sets() {
  if (setsCache && Date.now() - setsCache.at < 24 * 3600e3) return { sets: setsCache.v };
  await gate();
  const r = await request(`${BASE()}/sets`), today = new Date().toISOString().slice(0, 10);
  const skip = new Set(['token', 'memorabilia', 'minigame', 'vanguard']);
  const v = ((r.data && r.data.data) || []).filter(s => !s.digital && !skip.has(s.set_type) && s.card_count > 0 && (!s.released_at || s.released_at <= today))
    .map(s => ({ id: s.code, name: s.name, count: s.card_count, date: s.released_at || '' })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  setsCache = { at: Date.now(), v }; return { sets: v };
}

async function search({ name, number, set, offset = 0, limit = 30 }) {
  name = (name || '').trim(); number = (number || '').trim(); set = (set || '').trim();
  if (set) {
    const q = [name, number && `cn:${number}`, `set:${set}`].filter(Boolean).join(' ');
    await gate();
    let r = await request(`${BASE()}/cards/search?q=${enc(q)}&unique=prints&order=set&dir=asc`, { allow404: true });
    if (r.status === 404 || !r.data) return { cards: [], total: 0 };
    const all = [...(r.data.data || [])], now = new Date().toISOString();
    for (let i = 0; i < 4 && r.data.has_more && r.data.next_page; i++) { await gate(); r = await request(r.data.next_page, { allow404: true }); if (!r.data) break; all.push(...(r.data.data || [])); }
    return { cards: all.slice(offset, offset + limit).map(c => normalize(c, now)), total: all.length, warnings: [] };
  }
  if (!name) return { cards: [], total: 0, warnings: ['Para Magic escribe al menos parte del nombre (el número solo no basta).'] };
  const q = [name, number && `cn:${number}`].filter(Boolean).join(' ');
  await gate();
  const r = await request(`${BASE()}/cards/search?q=${enc(q)}&unique=prints&order=released&dir=desc`, { allow404: true });
  if (r.status === 404 || !r.data) return { cards: [], total: 0 };
  const all = r.data.data || [], now = new Date().toISOString();
  const warnings = r.data.has_more ? [`Hay más de ${all.length} versiones; añade el número o afina el nombre.`] : [];
  return { cards: all.slice(offset, offset + limit).map(c => normalize(c, now)), total: all.length, warnings };
}

async function getPrice(id) {
  await gate();
  const r = await request(`${BASE()}/cards/${enc(id)}`, { allow404: true });
  if (!r.data) return null;
  return { variants: normalize(r.data, new Date().toISOString()).variants };
}

// Escáner: abajo a la izquierda las cartas modernas llevan número y código de set ("0123 R / MOM • EN").
// 1) set + número -> carta exacta. 2) nombre "difuso" de Scryfall (aguanta letras mal leídas) y sus ediciones.
async function identify({ name, number, setCode }) {
  name = (name || '').trim(); number = String(number || '').trim().replace(/^0+(?=\d)/, ''); setCode = String(setCode || '').trim().toLowerCase();
  const now = new Date().toISOString(); let list = [], how = '';
  if (setCode && number) { await gate(); const r = await request(`${BASE()}/cards/${enc(setCode)}/${enc(number)}`, { allow404: true }); if (r.data && r.data.id) { list = [r.data]; how = 'set y número'; } }
  if (!list.length && name) {
    await gate(); const r = await request(`${BASE()}/cards/named?fuzzy=${enc(name)}`, { allow404: true });
    const exact = r.data && r.data.name;
    if (exact) {
      const q = `!"${exact}"`; await gate();
      const p = await request(`${BASE()}/cards/search?q=${enc(q)}&unique=prints&order=released&dir=desc`, { allow404: true });
      list = (p.data && p.data.data) || [r.data]; how = 'nombre';
    }
  }
  if (!list.length && name) { const r = await search({ name, number }); return { cards: r.cards, how: r.cards.length ? 'nombre' : '', sure: false }; }
  const nt = number ? numTokens(number).join('|') : '', sc = setCode;
  const cards = list.map(c => ({ ...normalize(c, now), score: Math.round(100 * ((name ? sim(name, c.name) : 0.5) + (nt && numTokens(c.collector_number).join('|') === nt ? 0.6 : 0) + (sc && c.set === sc ? 0.6 : 0))) / 100 }))
    .sort((a, b) => b.score - a.score);
  const sure = (how === 'set y número' && (!name || cards[0].score >= 1.6)) || (cards.length > 0 && cards[0].score >= 1.4 && (!cards[1] || cards[1].score < cards[0].score));
  return { cards: cards.slice(0, 30), how, sure };
}

module.exports = { id: 'magic', search, getPrice, sets, identify };
