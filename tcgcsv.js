// One Piece y Riftbound: TCGCSV (https://tcgcsv.com), precios de TCGplayer en USD, una vez al día.
// Según sus normas, el catálogo se descarga una vez y se guarda en el PC (no se consulta por cada búsqueda).
const fs = require('fs'), path = require('path');
const { request, firstNum, round2, strip, numberMatches, pool, sleep, sim } = require('./util');
const BASE = () => process.env.JH_TCGCSV || 'https://tcgcsv.com';
const DAY = 24 * 3600e3;

function make({ game, categoryId, cmSlug, dataDir, sealedOnly }) {
  const file = path.join(dataDir, sealedOnly ? `sealed-${game}.json` : `catalog-${game}.json`);
  let cat = null, running = null;
  const st = { status: 'idle', done: 0, total: 0, error: null, failedGroups: 0 };
  try { cat = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}

  const isOld = () => !cat || Date.now() - Date.parse(cat.builtAt) > DAY;

  function sync() {
    if (running) return running;
    st.status = 'syncing'; st.done = 0; st.total = 0; st.error = null; st.failedGroups = 0;
    running = (async () => {
      try {
        const lu = await request(`${BASE()}/last-updated.txt`, { text: true });
        let priceDate = new Date(String(lu.data).trim().replace(/\+0000$/, 'Z'));
        if (Number.isNaN(priceDate.getTime())) priceDate = new Date();
        const g = await request(`${BASE()}/tcgplayer/${categoryId}/groups`);
        const groups = (g.data && g.data.results) || [];
        if (!groups.length) throw new Error('TCGCSV no devolvió ningún set para este juego');
        st.total = groups.length;
        const rows = [], sealed = [];
        await pool(groups, 3, async grp => {
          try {
            const [p, pr] = await Promise.all([
              request(`${BASE()}/tcgplayer/${categoryId}/${grp.groupId}/products`),
              request(`${BASE()}/tcgplayer/${categoryId}/${grp.groupId}/prices`),
            ]);
            const prices = new Map();
            ((pr.data && pr.data.results) || []).forEach(x => { const l = prices.get(x.productId) || []; l.push(x); prices.set(x.productId, l); });
            for (const prod of ((p.data && p.data.results) || [])) {
              const ext = Object.fromEntries((prod.extendedData || []).map(e => [e.name, e.value]));
              if (!ext.Number) {                                // sin número = producto sellado (sobres, cajas, mazos…)
                sealed.push({ id: String(prod.productId), name: prod.name, set: grp.name, setDate: grp.publishedOn || '', img: prod.imageUrl || '',
                  usd: firstNum(...(prices.get(prod.productId) || []).map(x => x.marketPrice), ...(prices.get(prod.productId) || []).map(x => x.midPrice), ...(prices.get(prod.productId) || []).map(x => x.lowPrice)) });
                continue;
              }
              if (sealedOnly) continue;
              rows.push({
                id: String(prod.productId), name: prod.name, number: String(ext.Number), rarity: ext.Rarity || '',
                set: grp.name, setAbbr: grp.abbreviation || '', setDate: grp.publishedOn || '', img: prod.imageUrl || '',
                vs: (prices.get(prod.productId) || []).map(x => ({ label: x.subTypeName || 'Normal', usd: firstNum(x.marketPrice, x.midPrice, x.lowPrice) })),
              });
            }
          } catch (e) { st.failedGroups++; }
          st.done++;
          await sleep(Number(process.env.JH_GAP_MS || 120));
        });
        if (st.failedGroups === groups.length) throw new Error('No se pudo descargar ningún set de TCGCSV');
        fs.mkdirSync(dataDir, { recursive: true });
        const next = { builtAt: new Date().toISOString(), priceDate: priceDate.toISOString(), failedGroups: st.failedGroups, rows, sealed };
        fs.writeFileSync(file + '.tmp', JSON.stringify(next)); fs.renameSync(file + '.tmp', file);
        cat = next; st.status = 'ready';
      } catch (e) { st.status = 'error'; st.error = e.message; throw e; }
      finally { running = null; }
    })();
    running.catch(() => {});
    return running;
  }

  function cardOf(row, rate) {
    const vs = row.vs.length ? row.vs.map(v => ({ label: v.label, eur: v.usd === null ? null : round2(v.usd * rate), usd: v.usd, src: v.usd === null ? null : 'TCGplayer', at: v.usd === null ? null : cat.priceDate }))
      : [{ label: 'Normal', eur: null, src: null, at: null }];
    return {
      game, id: row.id, name: row.name, number: row.number, set: row.set, rarity: row.rarity, img: row.img, variants: vs,
      cmUrl: `https://www.cardmarket.com/es/${cmSlug}/Products/Search?searchString=${encodeURIComponent(row.number)}`,
    };
  }

  async function sets() {
    if (!cat) { if (st.status === 'error') { const m = st.error; st.status = 'idle'; throw new Error(`No se pudo descargar el catálogo: ${m}`); } sync(); return { sets: [], syncing: true, progress: { done: st.done, total: st.total } }; }
    const m = new Map();
    cat.rows.forEach(r => { const o = m.get(r.set) || { id: r.set, name: r.set, count: 0, date: r.setDate || '' }; o.count++; m.set(r.set, o); });
    return { sets: [...m.values()].sort((a, b) => String(b.date).localeCompare(String(a.date))) };
  }

  async function search({ name, number, set, offset = 0, limit = 30 }, ctx) {
    name = (name || '').trim(); number = (number || '').trim(); set = (set || '').trim();
    if (!cat) {
      if (st.status === 'error') { const m = st.error; st.status = 'idle'; throw new Error(`No se pudo descargar el catálogo: ${m}`); }
      sync();
      return { cards: [], total: 0, syncing: true, progress: { done: st.done, total: st.total } };
    }
    if (isOld() && !running) sync();      // se refresca en segundo plano; mientras, se usa el catálogo guardado
    if (!name && !number && !set) return { cards: [], total: 0 };
    const toks = strip(name).split(/\s+/).filter(Boolean);
    let rows = cat.rows.filter(r => (!toks.length || toks.every(t => strip(r.name).includes(t))) && (!number || numberMatches(r.number, number)) && (!set || r.set === set));
    const q = strip(name);
    rows.sort((a, b) => (strip(a.name).startsWith(q) ? 0 : 1) - (strip(b.name).startsWith(q) ? 0 : 1) || String(b.setDate).localeCompare(String(a.setDate)));
    const rate = await ctx.rate();
    return { cards: rows.slice(offset, offset + limit).map(r => cardOf(r, rate)), total: rows.length, warnings: cat.failedGroups ? [`El catálogo está incompleto (${cat.failedGroups} set(s) no se descargaron).`] : [] };
  }

  // ---- Producto sellado ----
  const sealedOf = (row, rate) => ({
    game, kind: 'sealed', id: row.id, name: row.name, number: '', set: row.set, rarity: '', img: row.img,
    variants: [{ label: 'Sellado', eur: row.usd == null ? null : round2(row.usd * rate), usd: row.usd, src: row.usd == null ? null : 'TCGplayer', at: row.usd == null ? null : cat.priceDate }],
    cmUrl: `https://www.cardmarket.com/es/${cmSlug}/Products/Search?searchString=${encodeURIComponent(row.name)}`,
  });
  async function searchSealed({ name, offset = 0, limit = 30 }, ctx) {
    name = (name || '').trim();
    if (!cat || !cat.sealed) {
      if (st.status === 'error') { const m = st.error; st.status = 'idle'; throw new Error(`No se pudo descargar el catálogo: ${m}`); }
      sync();
      return { cards: [], total: 0, syncing: true, progress: { done: st.done, total: st.total } };
    }
    if (isOld() && !running) sync();
    if (!name) return { cards: [], total: 0 };
    const toks = strip(name).split(/\s+/).filter(Boolean), q = strip(name);
    const rows = cat.sealed.filter(r => toks.every(t => strip(r.name + ' ' + r.set).includes(t)));
    rows.sort((a, b) => (strip(a.name).startsWith(q) ? 0 : 1) - (strip(b.name).startsWith(q) ? 0 : 1) || String(b.setDate).localeCompare(String(a.setDate)));
    const rate = await ctx.rate();
    return { cards: rows.slice(offset, offset + limit).map(r => sealedOf(r, rate)), total: rows.length, warnings: [] };
  }
  async function getSealedPrice(id, ctx) {
    if (isOld()) { try { await sync(); } catch (e) { if (!cat) throw e; } }
    const row = cat && cat.sealed && cat.sealed.find(r => r.id === String(id));
    return row ? { variants: sealedOf(row, await ctx.rate()).variants } : null;
  }

  async function getPrice(id, ctx) {
    if (isOld()) { try { await sync(); } catch (e) { if (!cat) throw e; } }
    if (!cat) return null;
    const row = cat.rows.find(r => r.id === String(id));
    if (!row) return null;
    return { variants: cardOf(row, await ctx.rate()).variants };
  }

  const status = () => ({ ...st, ready: !!cat, builtAt: cat && cat.builtAt, priceDate: cat && cat.priceDate, cards: cat ? cat.rows.length : 0, sealedCount: cat && cat.sealed ? cat.sealed.length : 0 });
  // Escáner: catálogo local -> por número/código (p. ej. OP01-001) y se ordena por parecido del nombre
  async function identify({ name, number }, ctx) {
    if (!cat) return search({ name, number }, ctx);
    name = (name || '').trim(); number = (number || '').trim();
    let rows = number ? cat.rows.filter(r => numberMatches(r.number, number)) : [];
    let how = rows.length ? 'número' : '';
    if (name) {
      const sc = r => sim(name, r.name);
      if (!rows.length) { rows = cat.rows.filter(r => sc(r) >= 0.6); how = rows.length ? 'nombre' : ''; }
      rows = rows.map(r => [r, sc(r) + (number && numberMatches(r.number, number) ? 0.6 : 0)]).sort((a, b) => b[1] - a[1]).map(x => Object.assign({}, x[0], { _s: x[1] }));
    }
    const rate = await ctx.rate();
    const cards = rows.slice(0, 30).map(r => ({ ...cardOf(r, rate), score: Math.round(100 * (r._s != null ? r._s : 0.5)) / 100 }));
    const sure = (cards.length === 1 && (!name || cards[0].score >= 1.1)) || (cards.length > 1 && cards[0].score >= 1.4 && cards[1].score < cards[0].score);
    return { cards, how, sure };
  }

  return { id: game, search, getPrice, status, sync, sets, searchSealed, getSealedPrice, identify };
}

module.exports = { make };
