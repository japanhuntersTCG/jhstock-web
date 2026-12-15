// JHStock Web: servidor (Express) con login, varias tiendas y datos en disco.
// Basado en el servidor de la versión de Windows; la API que usa la interfaz es la misma.
const path = require('path'), fs = require('fs');
const express = require('express');
const { request, sleep } = require('./util');
const pokemon = require('./pokemon'), magic = require('./magic'), tcgcsv = require('./tcgcsv');
const { createAuth } = require('./auth');

const GAMES = [
  { id: 'pokemon', name: 'Pokémon' },
  { id: 'magic', name: 'Magic' },
  { id: 'onepiece', name: 'One Piece' },
  { id: 'riftbound', name: 'Riftbound' },
];
const FX = () => process.env.JH_FX || 'https://api.frankfurter.dev';
const PUBLIC = new Set(['/login.html', '/api/login', '/style.css', '/common.js', '/healthz', '/favicon.ico']);

function createServer({ dataDir, uiDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dataFile = path.join(dataDir, 'stock.json'), BK_DIR = path.join(dataDir, 'backups');
  const auth = createAuth(dataDir);
  const made = auth.bootstrap(process.env.JH_USERS);
  if (made.length) console.log('Usuarios creados desde JH_USERS:', made.join(', '));

  let db = { cards: [], moves: [], meta: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(dataFile, 'utf8')) }; } catch (e) {}
  delete db.token;                                   // el token del QR de la versión de Windows ya no se usa
  db.meta = db.meta || {};

  // ---- Guardado y copias automáticas en el servidor ----
  const atomicWrite = (file, text) => { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); };
  const backupData = () => ({ app: 'JHStock', format: 2, at: new Date().toISOString(), cards: db.cards, moves: db.moves, profit: (db.meta && db.meta.profit) || {} });
  const bk = { lastAt: null, error: null, lastMs: 0, timer: null };
  const BK_EVERY = () => Number(process.env.JH_BACKUP_EVERY_MS || 3600e3);
  const BK_KEEP = () => Number(process.env.JH_BACKUP_KEEP || 30);
  function writeBackup() {                          // un archivo por día (se va actualizando); se guardan los últimos 30 días
    bk.timer = null;
    try {
      fs.mkdirSync(BK_DIR, { recursive: true });
      atomicWrite(path.join(BK_DIR, `JHStock-backup-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(backupData()));
      fs.readdirSync(BK_DIR).filter(f => /^JHStock-backup-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse().slice(BK_KEEP()).forEach(f => { try { fs.unlinkSync(path.join(BK_DIR, f)); } catch (e) {} });
      bk.lastMs = Date.now(); bk.lastAt = new Date().toISOString(); bk.error = null;
    } catch (e) { bk.error = e.message; }
  }
  // Tras cada cambio se programa una copia (como mucho una por hora): así la copia nunca se queda más de una hora por detrás
  function autoBackup() {
    if (bk.timer) return;
    const wait = Math.max(0, BK_EVERY() - (Date.now() - bk.lastMs));
    if (wait === 0) return writeBackup();
    bk.timer = setTimeout(writeBackup, wait); if (bk.timer.unref) bk.timer.unref();
  }
  const save = () => { atomicWrite(dataFile, JSON.stringify(db)); autoBackup(); };

  // ---- Migraciones ----
  const keyOf = c => [c.game, c.id, c.variant, c.cond, c.lang, c.shop].join('|');
  const defaultShop = () => process.env.DEFAULT_SHOP || auth.shops()[0] || 'Tienda';
  // Asegura que cada línea y cada movimiento tienen juego y tienda (también al restaurar copias de la versión de Windows)
  function normalizeData(cards, moves, shop) {
    cards.forEach(c => { c.game = c.game || 'pokemon'; c.variant = c.variant || 'Normal'; c.shop = c.shop || shop; c.key = keyOf(c); });
    moves.forEach(m => { m.game = m.game || 'pokemon'; m.shop = m.shop || shop; });
  }
  if (!db.meta.version || db.meta.version < 2) {
    db.cards.forEach(c => { c.priceSrc = c.priceSrc || 'Cardmarket'; c.priceAt = c.priceAt || null; });
    db.meta.version = 2;
  }
  if (db.meta.version < 3) {
    db.meta.profit = {}; db.moves.forEach(m => { if (m.type === 'venta') db.meta.profit[m.game || 'pokemon'] = +(((db.meta.profit[m.game || 'pokemon']) || 0) + (m.profit || 0)).toFixed(2); });
    db.meta.version = 3;
  }
  db.meta.profit = db.meta.profit || {};
  normalizeData(db.cards, db.moves, defaultShop());         // v4: tienda en cada línea
  db.meta.version = 4;
  const addProfit = (g, p) => { db.meta.profit[g] = +(((db.meta.profit[g]) || 0) + p).toFixed(2); };
  save();

  // Cambio USD -> EUR (BCE, vía Frankfurter). Se guarda el último conocido; si no hay, 0,92.
  async function rate() {
    const m = db.meta.rate;
    if (m && Date.now() - m.at < 24 * 3600e3) return m.value;
    try {
      const r = await request(`${FX()}/v1/latest?base=USD&symbols=EUR`, { retries: 1, timeout: 8000 });
      const v = r.data && r.data.rates && r.data.rates.EUR;
      if (v > 0) { db.meta.rate = { value: v, at: Date.now(), date: r.data.date }; save(); return v; }
    } catch (e) {}
    return m ? m.value : 0.92;
  }
  const ctx = { rate };

  const providers = {
    pokemon, magic,
    onepiece: tcgcsv.make({ game: 'onepiece', categoryId: 68, cmSlug: 'OnePiece', dataDir }),
    riftbound: tcgcsv.make({ game: 'riftbound', categoryId: 89, cmSlug: 'Riftbound', dataDir }),
  };
  const sealedProv = {
    pokemon: tcgcsv.make({ game: 'pokemon', categoryId: 3, cmSlug: 'Pokemon', dataDir, sealedOnly: true }),
    magic: tcgcsv.make({ game: 'magic', categoryId: 1, cmSlug: 'Magic', dataDir, sealedOnly: true }),
    onepiece: providers.onepiece, riftbound: providers.riftbound,
  };

  const ex = express();
  ex.disable('x-powered-by');
  ex.set('trust proxy', 1);                          // detrás de Caddy/Nginx/hosting: respeta X-Forwarded-Proto e IP real
  ex.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    next();
  });
  ex.use(express.json({ limit: '30mb' }));

  // ---- Login ----
  const tries = new Map();                           // ip -> { n, until }: 10 fallos y espera de 15 minutos
  const sweep = setInterval(() => { const now = Date.now(); tries.forEach((t, k) => { if (t.until < now) tries.delete(k); }); }, 600e3); if (sweep.unref) sweep.unref();
  ex.get('/healthz', (q, r) => r.type('text').send('ok'));
  ex.post('/api/login', (q, r) => {
    const now = Date.now(); let t = tries.get(q.ip);
    if (!t || t.until < now) t = { n: 0, until: now + 15 * 60e3 };
    if (t.n >= 10) return r.status(429).json({ error: 'Demasiados intentos. Espera unos minutos y vuelve a probar.' });
    const { username, password } = q.body || {}, u = auth.check(username, password);
    if (!u) { t.n++; tries.set(q.ip, t); return r.status(401).json({ error: 'Usuario o contraseña incorrectos.' }); }
    tries.delete(q.ip);
    r.set('Set-Cookie', auth.cookie(u, q.secure)); r.json({ ok: true });
  });
  ex.post('/api/logout', (q, r) => { r.set('Set-Cookie', auth.clearCookie(q.secure)); r.json({ ok: true }); });

  // Todo lo demás exige sesión
  ex.use((req, res, next) => {
    if (PUBLIC.has(req.path)) return next();
    const u = auth.fromCookie(req.headers.cookie);
    if (u) { req.user = u; return next(); }
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'La sesión ha caducado. Vuelve a entrar.', login: true });
    res.redirect('/login.html');
  });
  ex.use(express.static(uiDir));
  const admin = (q, r, next) => q.user.admin ? next() : r.status(403).json({ error: 'Solo un administrador puede hacer esto.' });

  const prov = (res, id) => { const P = providers[id]; if (!P) { res.status(400).json({ error: 'juego desconocido' }); return null; } return P; };

  ex.get('/api/me', (q, r) => r.json({ ...q.user, shops: auth.shops() }));
  ex.get('/api/games', (q, r) => r.json(GAMES));
  let mvSeq = 0;
  const ensureIds = () => db.moves.forEach(m => { if (!m.id) m.id = `${m.t}-${++mvSeq}-${Math.random().toString(36).slice(2, 6)}`; });
  const shopList = () => [...new Set([...auth.shops(), ...db.cards.map(c => c.shop)])].filter(Boolean);
  ex.get('/api/stock', (q, r) => { ensureIds(); r.json({ cards: db.cards, moves: db.moves, profit: db.meta.profit, shops: shopList() }); });
  ex.post('/api/profit/reset', admin, (q, r) => { const g = (q.body || {}).game; if (!providers[g]) return r.status(400).json({ error: 'juego desconocido' }); db.meta.profit[g] = 0; save(); r.json({ ok: true }); });
  ex.post('/api/moves/delete', admin, (q, r) => {
    ensureIds(); const { ids, all, game } = q.body || {}, before = db.moves.length;
    if (all) db.moves = game ? db.moves.filter(m => m.game !== game) : [];
    else if (Array.isArray(ids) && ids.length) { const set = new Set(ids); db.moves = db.moves.filter(m => !set.has(m.id)); }
    else return r.status(400).json({ error: 'nada que borrar' });
    save(); r.json({ ok: true, deleted: before - db.moves.length });
  });

  ex.get('/api/search', async (q, r) => {
    const { game = 'pokemon', name = '', number = '', total = '', set = '', offset = '0', kind = '' } = q.query;
    const P = prov(r, game); if (!P) return;
    if (kind === 'sealed') { try { return r.json(await sealedProv[game].searchSealed({ name, offset: Math.max(0, parseInt(offset, 10) || 0), limit: 30 }, ctx)); } catch (e) { return r.status(502).json({ error: e.message }); } }
    try { r.json(await P.search({ name, number, total, set, offset: Math.max(0, parseInt(offset, 10) || 0), limit: 30 }, ctx)); }
    catch (e) { r.status(502).json({ error: e.message }); }
  });
  ex.get('/api/identify', async (q, r) => {
    const { game = 'pokemon', name = '', number = '', total = '', setCode = '' } = q.query;
    const P = prov(r, game); if (!P) return;
    try { r.json(P.identify ? await P.identify({ name, number, total, setCode }, ctx) : await P.search({ name, number, total }, ctx)); }
    catch (e) { r.status(502).json({ error: e.message }); }
  });
  ex.get('/api/sets', async (q, r) => {
    const P = prov(r, q.query.game || 'pokemon'); if (!P) return;
    try { r.json(P.sets ? await P.sets(ctx) : { sets: [] }); } catch (e) { r.status(502).json({ error: e.message }); }
  });

  // ---- Copias de seguridad ----
  const listBackups = () => { try { return fs.readdirSync(BK_DIR).filter(f => /^JHStock-backup-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse(); } catch (e) { return []; } };
  ex.get('/api/backup/status', (q, r) => r.json({ lastAt: bk.lastAt, error: bk.error, files: q.user.admin ? listBackups() : [] }));
  ex.get('/api/backup/download', (q, r) => { r.set('Content-Disposition', `attachment; filename="JHStock-copia-${new Date().toISOString().slice(0, 10)}.json"`); r.json(backupData()); });
  ex.post('/api/backup/restore', admin, (q, r) => {
    let d = (q.body || {}).data; const file = (q.body || {}).file;
    if (file) {
      if (!/^JHStock-backup-\d{4}-\d{2}-\d{2}\.json$/.test(file)) return r.status(400).json({ error: 'nombre de copia no válido' });
      try { d = JSON.parse(fs.readFileSync(path.join(BK_DIR, file), 'utf8')); } catch (e) { return r.status(400).json({ error: 'No se pudo leer esa copia.' }); }
    }
    const okCard = c => c && typeof c.id === 'string' && providers[c.game || 'pokemon'] && c.qty >= 1;
    if (!d || d.app !== 'JHStock' || !Array.isArray(d.cards) || !Array.isArray(d.moves) || !d.cards.every(okCard)) return r.status(400).json({ error: 'El archivo no es una copia válida de JHStock.' });
    try { fs.mkdirSync(BK_DIR, { recursive: true }); atomicWrite(path.join(BK_DIR, `antes-de-restaurar-${Date.now()}.json`), JSON.stringify(backupData())); } catch (e) {}
    normalizeData(d.cards, d.moves, q.user.shop);     // copias de Windows (sin tienda): quedan a nombre de quien restaura
    db.cards = d.cards; db.moves = d.moves; db.meta.profit = d.profit && typeof d.profit === 'object' ? d.profit : {};
    save(); r.json({ ok: true, cards: db.cards.length, moves: db.moves.length });
  });
  ex.get('/api/catalog/status', (q, r) => {
    const P = q.query.kind === 'sealed' ? sealedProv[q.query.game] : providers[q.query.game];
    r.json(P && P.status ? P.status() : { ready: true });
  });

  // ---- Stock: cada línea pertenece a la tienda de quien la añade ----
  const move = (q, it, extra) => db.moves.unshift({ t: Date.now(), game: it.game, kind: it.kind || 'cards', key: it.key, name: it.name, variant: it.variant, shop: it.shop, user: q.user.username, ...extra });
  ex.post('/api/buy', (q, r) => {
    const { game = 'pokemon', card, variant, qty = 1, cost = 0, cond = 'NM', lang = 'ES', kind = 'cards', pvp = null } = q.body || {}, n = +qty, c = +cost, pv = pvp === '' || pvp == null ? null : +pvp;
    if (!providers[game] || !card || !card.id || !(n > 0) || !(c >= 0) || (pv !== null && !(pv >= 0))) return r.status(400).json({ error: 'datos incorrectos' });
    const shop = q.user.shop;
    const vs = Array.isArray(card.variants) ? card.variants : [];
    const v = vs.find(x => x.label === variant) || vs[0] || { label: variant || 'Normal', eur: null, src: null, at: null };
    const key = keyOf({ game, id: card.id, variant: v.label, cond, lang, shop });
    let it = db.cards.find(x => x.key === key);
    if (it) {
      it.cost = +(((it.cost * it.qty) + c * n) / (it.qty + n)).toFixed(2); it.qty += n; if (pv !== null) it.pvp = pv;
      if (v.eur != null && !it.manual) { it.price = v.eur; it.priceAt = v.at; it.priceSrc = v.src; it.priceMaxAgeH = v.maxAgeH || null; it.priceLow = v.low == null ? null : v.low; }
    } else {
      it = { key, game, shop, id: card.id, name: card.name, number: card.number, set: card.set, rarity: card.rarity, kind: kind === 'sealed' ? 'sealed' : 'cards', img: card.img, cmUrl: card.cmUrl, variant: v.label, cond, lang, qty: n, cost: c, price: v.eur, priceAt: v.at, priceSrc: v.src, priceMaxAgeH: v.maxAgeH || null, priceLow: v.low == null ? null : v.low, pvp: pv, added: Date.now() };
      db.cards.push(it);
    }
    move(q, it, { type: 'compra', qty: n, unit: c, profit: 0 });
    save(); r.json({ ok: true });
  });
  ex.post('/api/sell', (q, r) => {
    const { key, qty = 1, price = 0 } = q.body || {}, n = +qty, p = +price;
    const it = db.cards.find(x => x.key === key);
    if (!it || !(n > 0) || n > it.qty || !(p >= 0)) return r.status(400).json({ error: 'cantidad no válida' });
    const profit = +((p - it.cost) * n).toFixed(2);
    addProfit(it.game, profit);
    move(q, it, { type: 'venta', qty: n, unit: p, profit });
    it.qty -= n;
    const wasCm = !!it.cm;
    if (it.qty === 0) db.cards = db.cards.filter(x => x !== it);
    save(); r.json({ ok: true, cm: wasCm });
  });
  ex.post('/api/qty', (q, r) => {
    const { key, qty } = q.body || {}, it = db.cards.find(x => x.key === key), n = Math.floor(+qty);
    if (!it || !(n >= 1) || n > 100000) return r.status(400).json({ error: 'cantidad no válida (mínimo 1; para quitar usa Vender o ✕)' });
    const d = n - it.qty;
    if (d !== 0) move(q, it, { type: d > 0 ? 'ajuste +' : 'ajuste −', qty: Math.abs(d), unit: it.cost, profit: 0 });
    it.qty = n; save(); r.json({ ok: true, qty: n });
  });
  ex.post('/api/pvp', (q, r) => {
    const { key, pvp } = q.body || {}, it = db.cards.find(x => x.key === key);
    if (!it) return r.status(400).json({ error: 'carta no encontrada' });
    if (pvp === '' || pvp == null) { it.pvp = null; save(); return r.json({ ok: true }); }
    const p = +pvp; if (!(p >= 0)) return r.status(400).json({ error: 'precio no válido' });
    it.pvp = +p.toFixed(2); save(); r.json({ ok: true });
  });
  ex.post('/api/price', (q, r) => {
    const { key, price } = q.body || {}, it = db.cards.find(x => x.key === key);
    if (!it) return r.status(400).json({ error: 'carta no encontrada' });
    if (price === '' || price == null) { it.manual = false; save(); return r.json({ ok: true, auto: true }); }
    const p = +price; if (!(p >= 0)) return r.status(400).json({ error: 'precio no válido' });
    it.price = +p.toFixed(2); it.priceSrc = 'Manual'; it.priceAt = new Date().toISOString(); it.manual = true; it.priceMaxAgeH = null; it.priceLow = null;
    save(); r.json({ ok: true });
  });
  ex.post('/api/cm', (q, r) => {
    const { key, listed } = q.body || {}, it = db.cards.find(x => x.key === key);
    if (!it) return r.status(400).json({ error: 'carta no encontrada' });
    it.cm = !!listed; it.cmAt = listed ? Date.now() : null;
    move(q, it, { type: listed ? 'publicada CM' : 'retirada CM', qty: it.qty, unit: 0, profit: 0 });
    save(); r.json({ ok: true });
  });
  // Enlace exacto a la ficha de Cardmarket (Pokémon: se consulta el idProduct de la carta en ese momento)
  ex.get('/api/cmurl', async (q, r) => {
    const it = db.cards.find(x => x.key === q.query.key);
    if (!it) return r.status(400).json({ error: 'carta no encontrada' });
    let url = null;
    try { const P = providers[it.game]; if (P && P.cmUrl) url = await P.cmUrl(it.id); } catch (e) {}
    r.json({ url: url || it.cmUrl || null });
  });
  ex.post('/api/remove', (q, r) => {
    const { key, qty } = q.body || {}, it = db.cards.find(x => x.key === key), n = qty == null ? (it && it.qty) : +qty;
    if (!it || !(n > 0) || n > it.qty) return r.status(400).json({ error: 'cantidad no válida' });
    move(q, it, { type: 'baja', qty: n, unit: 0, profit: 0 });
    const wasCm = !!it.cm; it.qty -= n;
    if (it.qty === 0) db.cards = db.cards.filter(x => x !== it);
    save(); r.json({ ok: true, cm: wasCm });
  });

  // Actualizar precios del stock de un juego (todas las tiendas). Si una carta falla se conserva su último precio.
  const refreshing = new Set();
  ex.post('/api/refresh', async (q, r) => {
    const game = (q.body && q.body.game) || 'pokemon', P = prov(r, game); if (!P) return;
    if (refreshing.has(game)) return r.status(409).json({ error: 'Ya se están actualizando los precios de este juego. Espera a que termine.' });
    refreshing.add(game);
    try {
      const items = db.cards.filter(c => c.game === game && !String(c.id).startsWith('custom-')), ids = [...new Set(items.map(c => (c.kind === 'sealed' ? 'S|' : 'C|') + c.id))];
      let updated = 0, failed = 0; const errors = [];
      for (const gid of ids) {
        const sealed = gid.startsWith('S|'), id = gid.slice(2), same = c => c.id === id && (c.kind === 'sealed') === sealed;
        try {
          const res = sealed ? await sealedProv[game].getSealedPrice(id, ctx) : await P.getPrice(id, ctx);
          if (!res) { failed++; if (errors.length < 3) errors.push(`${id}: carta no encontrada`); continue; }
          if (res.stale) { failed++; if (errors.length < 3) errors.push(`${items.find(same).name}: la API no respondió, se mantiene el último precio`); continue; }
          items.filter(same).forEach(c => {
            const v = res.variants.find(x => x.label === c.variant) || res.variants[0];
            if (v && v.eur != null && !c.manual) { c.price = v.eur; c.priceLow = v.low == null ? null : v.low; c.priceAt = v.at; c.priceSrc = v.src; c.priceMaxAgeH = v.maxAgeH || null; }
          });
          updated++;
        } catch (e) { failed++; if (errors.length < 3 && !errors.includes(e.message)) errors.push(e.message); }
        await sleep(Number(process.env.JH_GAP_MS || 150));
      }
      save(); r.json({ updated, failed, total: ids.length, errors });
    } finally { refreshing.delete(game); }
  });

  ex.get('/api/export.csv', (q, r) => {
    const name = id => (GAMES.find(g => g.id === id) || {}).name || id;
    const rows = ['Tienda;Juego;Tipo;Nombre;Set;Numero;Acabado;Estado;Idioma;Cantidad;Coste;PVP;Precio mercado;Fuente;Fecha precio', ...db.cards.map(c => [c.shop, name(c.game), c.kind === 'sealed' ? 'Sellado' : 'Carta', c.name, c.set, c.number, c.variant, c.cond, c.lang, c.qty, c.cost, c.pvp == null ? '' : c.pvp, c.price == null ? '' : c.price, c.priceSrc || '', c.priceAt || ''].map(x => String(x == null ? '' : x).replace(/;/g, ',')).join(';'))];
    r.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename=stock.csv' }).send('\ufeff' + rows.join('\n'));
  });

  let server = null;
  const port = Number(process.env.PORT || 3000);
  function listen() { server = ex.listen(port, '0.0.0.0'); return server; }
  function close() { if (server) server.close(); server = null; }
  return { ex, db, auth, providers, listen, close, port };
}

module.exports = { createServer, GAMES };
