// Crear o cambiar un usuario:  node adduser.js usuario "Nombre de la tienda" [--admin] [--password=clave]
// Si no pones --password, te la pide (no se ve al escribir). Respeta DATA_DIR.
const path = require('path'), readline = require('readline');
const { createAuth } = require('./auth');
const args = process.argv.slice(2), flags = args.filter(a => a.startsWith('--')), pos = args.filter(a => !a.startsWith('--'));
const [username, shop] = pos, admin = flags.includes('--admin'), pwArg = (flags.find(f => f.startsWith('--password=')) || '').slice(11);
if (!username || !shop) { console.log('Uso: node adduser.js usuario "Nombre de la tienda" [--admin] [--password=clave]'); process.exit(1); }
const auth = createAuth(process.env.DATA_DIR || path.join(__dirname, 'data'));
function ask(q) {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(q)) rl.output.write(s); };      // no muestra lo que se teclea
    rl.question(q, a => { rl.close(); console.log(''); res(a); });
  });
}
(async () => {
  try {
    const password = pwArg || await ask('Contraseña (mínimo 8 caracteres): ');
    console.log(`Usuario ${auth.setUser({ username, password, shop, admin })}: ${username} · ${shop}${admin ? ' · administrador' : ''}`);
  } catch (e) { console.error('Error:', e.message); process.exit(1); }
})();
