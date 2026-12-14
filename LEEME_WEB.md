# JHStock Web

Versión web de JHStock: un servidor al que se entra desde cualquier navegador (Mac, tablet Android, iPhone) con usuario y contraseña.
Todas las tiendas ven el mismo stock; cada línea pertenece a la tienda de quien la añadió y el historial guarda quién hizo cada movimiento.
La versión de Windows no se toca: esta carpeta es independiente.

## 1. Probar en tu Mac (5 minutos)

Hace falta Node.js 20 o superior (nodejs.org, versión LTS).

    cd jhstock-web
    npm install
    JH_USERS="ana:clave-de-prueba-1:Tienda Ana:admin" npm start

Abre http://localhost:3000 y entra con `ana` / `clave-de-prueba-1`.
Ojo: desde el móvil en esa misma wifi **no** podrás usar la cámara, porque los navegadores solo la permiten con HTTPS (o en localhost).
Para el escáner del móvil hace falta el despliegue del punto 2.

## 2. Ponerlo en internet (servidor con Docker + HTTPS automático)

Necesitas: un servidor pequeño con Linux y Docker (un VPS básico sirve) y un dominio o subdominio.

1. En el panel de tu dominio, crea un registro **A** (por ejemplo `stock.mitienda.com`) apuntando a la IP del servidor.
2. Copia esta carpeta al servidor (sin `node_modules`).
3. `cp .env.example .env` y edítalo: dominio y usuarios.
4. `docker compose up -d`

En un minuto o dos Caddy consigue solo el certificado HTTPS y la web queda en `https://tu-dominio`.
Los datos viven en un volumen de Docker (`jhdata`) y sobreviven a reinicios y actualizaciones.
Para actualizar el programa: copia los archivos nuevos y `docker compose up -d --build`.

Otros hostings (Railway, Fly.io, Render…) valen si ejecutan Node o Docker **y tienen disco persistente**.
Monta ese disco en `/data` (o define `DATA_DIR`). Si el disco se borra al reiniciar, perderías el stock.

## 2b. Alternativa sin servidor propio: Railway (desde GitHub)

1. Sube el contenido de esta carpeta a un repositorio **privado** de GitHub (sin `node_modules` ni `data`).
2. En Railway: **New Project → GitHub repo** y elige ese repositorio. Detecta el `Dockerfile` solo.
3. En el servicio, pestaña **Variables**, añade:
   - `JH_USERS` = `ana:clave-1234:Tienda Ana:admin;luis:clave-5678:Tienda Luis`
   - `DATA_DIR` = `/data`
   - `RAILWAY_RUN_UID` = `0` (los volúmenes de Railway se montan como root; sin esto no se puede escribir en ellos)
4. Crea un **Volume** (clic derecho en el lienzo del proyecto o ⌘K), conéctalo al servicio y ponle como ruta de montaje `/data`. **Sin este paso el stock se borra en cada reinicio.**
5. En **Settings → Networking** genera un dominio público (viene con HTTPS) o añade el tuyo.

Comprueba antes los planes y límites en railway.com/pricing: el plan gratuito tiene muy poca memoria y 0,5 GB de volumen.

## 3. Usuarios

- Los de `JH_USERS` se crean al arrancar (solo si no existen; nunca pisan una contraseña ya guardada).
- Crear o cambiar uno después, con el servidor en marcha:
  `docker compose exec app node adduser.js luis "Tienda Luis" --password=clave-nueva-123`
  (sin Docker: `npm run adduser -- luis "Tienda Luis"`). Añade `--admin` para un administrador.
- Cambiar la contraseña cierra las sesiones abiertas de ese usuario.
- Los administradores pueden restaurar copias, borrar historial y reiniciar el beneficio acumulado. El resto puede comprar, vender y editar stock.

## 4. Pasar el stock que ya tienes (versión de Windows)

1. En JHStock de Windows: **Copia de seguridad → Descargar copia ahora**.
2. En la web, entra como administrador: **Copia de seguridad → Restaurar desde archivo…**
3. Todas esas líneas quedan a nombre de la tienda del administrador que restaura.

**Importante:** restaurar *sustituye* todo. Si cada tienda ya tiene su propio stock en Windows, no restaures los dos archivos uno tras otro (el segundo borraría el primero). Para juntar dos stocks hace falta una importación que los *fusione*; pídela y se añade.

## 5. Copias de seguridad

El servidor guarda copias automáticas (una por hora como mucho, últimos 30 días) en `/data/backups`.
Están en el mismo disco que los datos, así que protegen de errores humanos, no de perder el servidor:
descarga una copia a mano de vez en cuando o activa las copias/instantáneas de tu proveedor de servidor.

## 6. Seguridad

- Contraseñas guardadas con scrypt; sesión en cookie firmada (HttpOnly, SameSite, Secure con HTTPS) de 30 días.
- Bloqueo temporal tras 10 intentos fallidos desde una misma IP.
- Sirve la web **siempre con HTTPS** (la configuración de Docker ya lo hace). Con HTTP las contraseñas viajarían sin cifrar.
- Los archivos `users.json` y `secret.key` de `/data` no deben compartirse.

## Variables

| Variable | Para qué | Por defecto |
|---|---|---|
| `PORT` | puerto del servidor | 3000 |
| `DATA_DIR` | dónde se guardan datos y catálogos | `./data` |
| `JH_USERS` | usuarios iniciales | — |
| `DEFAULT_SHOP` | tienda para stock antiguo sin tienda | primera tienda de los usuarios |
| `JH_BACKUP_EVERY_MS` / `JH_BACKUP_KEEP` | frecuencia y número de copias | 1 h / 30 |
