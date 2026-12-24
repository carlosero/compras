# compras

Lista de compras personal que se ordena sola por secciones de la tienda (Produce, Dairy, Carnes y Pasillos), se instala como app desde Chrome, aguanta la mala señal y se maneja también hablando con Claude, a través de su servidor MCP.

> En desarrollo: la v2 se sigue en el milestone `v2`.

- Qué es y cómo se usa: [docs/SPEC.md](docs/SPEC.md)
- Cómo está hecho: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Boceto visual de referencia: [docs/boceto.html](docs/boceto.html) (descárgalo y ábrelo en el navegador)

## Cómo desplegar

compras vive en Coolify, en https://compras.carlosero.dev, con su base Postgres `compras-db`. Coolify construye el `Dockerfile` de este repo público y **no despliega solo**: no hay webhook, así que un push a `main` no cambia producción. Tras subir a `main`, Claude lanza el despliegue con el MCP de Coolify (skill `despliega`), o el dueño lo hace desde el panel con «Redeploy».

- La app recibe la base en `DATABASE_URL` (la «Postgres URL (internal)» de `compras-db`, secreta), que pone el dueño en Coolify, y su dirección pública en `APP_URL` (`https://compras.carlosero.dev`): es el emisor de OAuth y la dirección del MCP, que solo atiende a ese host. Sin `DATABASE_URL` no arranca; sin `APP_URL` arranca con `http://localhost:PORT`, avisa en el log y Claude no puede conectarse.
- Las migraciones corren solas al arrancar. El `HEALTHCHECK` de la imagen llama a `/api/health`, que también pregunta a la base: si la versión nueva no llega a Postgres, Coolify mantiene la anterior.
- Cloudflare pone el HTTPS y llega al origen por HTTP; la app redirige a `https` lo que llega por `http` y no se deja indexar (`robots.txt` y `X-Robots-Tag`).
- Comprobación rápida: `curl https://compras.carlosero.dev/api/health` debe responder `{"ok":true,…}`.

Para probar la imagen en local contra el Postgres de `compose.yaml`:

```bash
docker build -t compras:local .
docker run --rm -p 3200:3000 -e DATABASE_URL=postgres://compras:compras@host.docker.internal:5434/compras compras:local
```

Para pasarle las pruebas de punta a punta a esa imagen: con `E2E_BASE_URL`, Playwright no arranca ningún servidor ni vacía la base, así que cada pasada necesita la base `compras_e2e` vacía y un contenedor recién arrancado (el límite de 3 cuentas nuevas por IP y hora vive en su memoria). `APP_URL` es la dirección de las pruebas: de ella salen el emisor de OAuth y el host al que atiende el MCP.

```bash
npm run e2e:reset   # vacía la base compras_e2e en el Postgres de compose.yaml
docker build -t compras:local .
docker run -d --rm --name compras-e2e -p 3200:3000 \
  -e DATABASE_URL=postgres://compras:compras@host.docker.internal:5434/compras_e2e \
  -e APP_URL=http://localhost:3200 \
  compras:local
until curl -sf http://localhost:3200/api/health > /dev/null; do sleep 1; done
E2E_BASE_URL=http://localhost:3200 npm run e2e
docker stop compras-e2e
```

## Cambiar una contraseña o borrar una cuenta

compras no envía correos: si alguien pierde su contraseña, el dueño le pone una nueva desde la base. En Coolify, abre la terminal de `compras-db` y entra con:

```bash
psql -n -U postgres compras
```

(`-n` apaga el historial de `psql`, para que la contraseña no quede guardada en el servidor.)

Poner una contraseña nueva (de 10 a 72 caracteres, como en la app; una comilla simple se escribe doble, `''`). Cierra todas las sesiones de esa cuenta y revoca sus tokens personales y las apps conectadas por OAuth (lo hace un trigger de la base), así que lo que estuviera conectado tendrá que usar un token nuevo o volver a conectarse:

```sql
UPDATE users SET password_hash = crypt('la-contraseña-nueva', gen_salt('bf', 12)) WHERE email = 'persona@example.com';
```

Borrar una cuenta, con su lista, su historial de compras, sus sesiones, sus tokens personales y sus apps conectadas:

```sql
DELETE FROM users WHERE email = 'persona@example.com';
```

El correo va en minúsculas, como se guarda. Cada orden responde `UPDATE 1` o `DELETE 1`; con `0`, ese correo no tiene cuenta.

## Desarrollo

Requisitos: Node 24 (`.nvmrc`), npm y Docker (para el Postgres de desarrollo).

```bash
npm install
cp .env.example .env
docker compose up -d --wait db   # Postgres 17 en 127.0.0.1:5434
npm run dev                      # http://localhost:5173 (Vite) con el servidor en :3000
```

Vite reenvía `/api`, `/mcp`, `/oauth` y `/.well-known` al servidor, conservando el `Host`. Sin `DATABASE_URL` el servidor no arranca; las migraciones se aplican solas al arrancar.

Al arrancar en desarrollo (nunca en producción), el servidor crea la cuenta de `COMPRAS_DEV_EMAIL` y `COMPRAS_DEV_PASSWORD` de `.env.example` si no existe. Con `COMPRAS_SIGNUP=closed` no se pueden crear cuentas nuevas.

Las pruebas (`npm run check`) no necesitan Docker: usan PGlite, un Postgres en WebAssembly. Las de punta a punta (`npm run e2e`) sí: borran y vuelven a crear la base `compras_e2e` en el Postgres de `compose.yaml` en cada ejecución.

| Comando | Qué hace |
|---|---|
| `npm run dev` | cliente (Vite, 5173) y servidor (3000) con recarga |
| `npm run check` | tipos + lint + pruebas; obligatorio antes de cada commit |
| `npm test` | pruebas con Vitest |
| `npm run e2e` | Playwright contra el build de producción local (o contra `E2E_BASE_URL`) |
| `npm run e2e:reset` | vacía la base `compras_e2e` (`npm run e2e` lo hace solo; a mano, para probar la imagen Docker) |
| `npm run build` | compila cliente y servidor en `dist/` |
| `npm start` | sirve `dist/` en http://localhost:3000 |
| `npm run format` | formatea con Biome |
| `npm run icons` | rehace los iconos de la app a partir de `public/favicon.svg` |

Con Claude Code, di «trabaja» para avanzar issue por issue y «despliega» para publicar `main`.
