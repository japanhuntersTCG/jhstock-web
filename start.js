// Arranque de JHStock Web. Variables útiles: PORT (3000), DATA_DIR (./data), JH_USERS, DEFAULT_SHOP
const path = require('path');
const { createServer } = require('./server');
const srv = createServer({ dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'), uiDir: path.join(__dirname, 'ui') });
srv.listen();
console.log(`JHStock Web escuchando en el puerto ${srv.port}`);
if (!srv.auth.list().length) console.log('AVISO: no hay usuarios. Crea uno con "npm run adduser -- usuario \\"Nombre tienda\\" --admin" o define JH_USERS.');
const stop = () => { srv.close(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
