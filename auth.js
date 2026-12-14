// JHStock Web: usuarios, contraseñas y sesiones. Sin dependencias externas.
// - Contraseñas: scrypt con sal propia (nunca se guardan en claro).
// - Sesión: cookie firmada con HMAC (HttpOnly, SameSite=Lax, Secure si hay HTTPS). Dura 30 días.
// - Cambiar la contraseña de un usuario o borrarlo cierra sus sesiones abiertas.
const crypto = require('crypto'), fs = require('fs'), path = require('path');

const COOKIE = 'jh_session';
const DAYS = 30;

function createAuth(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const usersFile = path.join(dataDir, 'users.json'), secretFile = path.join(dataDir, 'secret.key');

  let secret = '';
  try { secret = fs.readFileSync(secretFile, 'utf8').trim(); } catch (e) {}
  if (secret.length < 32) { secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(secretFile, secret, { mode: 0o600 }); }

  let users = [], mtime = 0, checkedAt = 0;
  const load = () => {
    try { users = JSON.parse(fs.readFileSync(usersFile, 'utf8')); mtime = fs.statSync(usersFile).mtimeMs; } catch (e) { users = []; mtime = 0; }
  };
  // Si alguien añade un usuario con adduser.js mientras el servidor funciona, se recoge solo (máx. cada 2 s)
  const refresh = () => {
    if (Date.now() - checkedAt < 2000) return; checkedAt = Date.now();
    try { if (fs.statSync(usersFile).mtimeMs !== mtime) load(); } catch (e) { if (mtime) load(); }
  };
  const persist = () => {
    fs.writeFileSync(usersFile + '.tmp', JSON.stringify(users, null, 2), { mode: 0o600 });
    fs.renameSync(usersFile + '.tmp', usersFile);
    try { mtime = fs.statSync(usersFile).mtimeMs; } catch (e) {}
  };
  load();

  const norm = s => String(s || '').trim().toLowerCase();
  const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
  const find = name => { refresh(); return users.find(u => u.username === norm(name)); };

  // Crea o actualiza un usuario. Devuelve 'creado' | 'actualizado'.
  function setUser({ username, password, shop, admin }) {
    username = norm(username); shop = String(shop || '').trim();
    if (!/^[a-z0-9._-]{2,30}$/.test(username)) throw new Error('El usuario debe tener de 2 a 30 caracteres (letras, números, punto, guion).');
    if (String(password || '').length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
    if (!shop) throw new Error('Falta el nombre de la tienda.');
    refresh();
    const salt = crypto.randomBytes(16).toString('hex'), rec = { username, shop, admin: !!admin, salt, hash: hashPw(password, salt) };
    const i = users.findIndex(u => u.username === username);
    if (i >= 0) users[i] = rec; else users.push(rec);
    persist();
    return i >= 0 ? 'actualizado' : 'creado';
  }
  function removeUser(username) {
    refresh(); const n = users.length; users = users.filter(u => u.username !== norm(username)); if (users.length !== n) persist(); return users.length !== n;
  }

  // Comprueba usuario y contraseña (tiempo constante, y también cuando el usuario no existe)
  function check(username, password) {
    const u = find(username), salt = u ? u.salt : '00'.repeat(16), h = Buffer.from(hashPw(password, salt), 'hex');
    const ok = u && crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'));
    return ok ? { username: u.username, shop: u.shop, admin: !!u.admin } : null;
  }

  const sign = body => crypto.createHmac('sha256', secret).update(body).digest('base64url');
  function makeToken(u) {
    const rec = find(u.username);
    const body = Buffer.from(JSON.stringify({ u: u.username, v: rec.hash.slice(0, 10), exp: Date.now() + DAYS * 864e5 })).toString('base64url');
    return body + '.' + sign(body);
  }
  function readToken(tok) {
    if (!tok || typeof tok !== 'string') return null;
    const [body, sig] = tok.split('.');
    if (!body || !sig) return null;
    const good = Buffer.from(sign(body)), got = Buffer.from(sig);
    if (good.length !== got.length || !crypto.timingSafeEqual(good, got)) return null;
    let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (e) { return null; }
    if (!p || !(p.exp > Date.now())) return null;
    const u = find(p.u);
    if (!u || u.hash.slice(0, 10) !== p.v) return null;      // usuario borrado o contraseña cambiada
    return { username: u.username, shop: u.shop, admin: !!u.admin };
  }
  const parseCookies = h => Object.fromEntries(String(h || '').split(';').map(x => x.trim()).filter(Boolean).map(x => { const i = x.indexOf('='); return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))]; }));
  const fromCookie = header => readToken(parseCookies(header)[COOKIE]);
  const cookie = (u, secure) => `${COOKIE}=${makeToken(u)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
  const clearCookie = secure => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

  // Usuarios iniciales desde la variable JH_USERS="usuario:clave:Tienda:admin;otro:clave:Otra tienda"
  // Solo crea los que NO existen (nunca pisa contraseñas ya guardadas).
  function bootstrap(spec) {
    const made = [];
    String(spec || '').split(';').map(s => s.trim()).filter(Boolean).forEach(item => {
      const [username, password, shop, role] = item.split(':').map(x => x.trim());
      if (!find(username)) { setUser({ username, password, shop, admin: role === 'admin' }); made.push(username); }
    });
    return made;
  }

  const list = () => { refresh(); return users.map(u => ({ username: u.username, shop: u.shop, admin: !!u.admin })); };
  const shops = () => [...new Set(list().map(u => u.shop))];

  return { check, setUser, removeUser, fromCookie, cookie, clearCookie, bootstrap, list, shops };
}

module.exports = { createAuth, COOKIE };
