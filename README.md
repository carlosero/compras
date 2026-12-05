# compras

Lista de compras personal que se ordena sola por secciones de la tienda (Produce, Dairy, Carnes y Pasillos), se instala como app desde Chrome, aguanta la mala señal y se maneja también hablando con Claude, a través de su servidor MCP.

> En desarrollo: la v1 se sigue en el milestone `v1` (mapa en el issue #1).

- Qué es y cómo se usa: [docs/SPEC.md](docs/SPEC.md)
- Cómo está hecho: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Boceto visual de referencia: [docs/boceto.html](docs/boceto.html) (descárgalo y ábrelo en el navegador)

## Cómo desplegar

compras vive en Coolify, en https://compras.carlosero.dev, con su base Postgres `compras-db`. Coolify construye el `Dockerfile` de este repo público y **no despliega solo**: no hay webhook, así que un push a `main` no cambia producción. Tras subir a `main`, Claude lanza el despliegue con el MCP de Coolify (skill `despliega`), o el dueño lo hace desde el panel con «Redeploy».

- La app recibe la base en `DATABASE_URL` (la «Postgres URL (internal)» de `compras-db`, secreta), que pone el dueño en Coolify, y su dirección pública en `APP_URL`. Sin `DATABASE_URL` no arranca.
- Las migraciones corren solas al arrancar. El `HEALTHCHECK` de la imagen llama a `/api/health`, que también pregunta a la base: si la versión nueva no llega a Postgres, Coolify mantiene la anterior.
- Cloudflare pone el HTTPS y llega al origen por HTTP; la app redirige a `https` lo que llega por `http` y no se deja indexar (`robots.txt` y `X-Robots-Tag`).
- Comprobación rápida: `curl https://compras.carlosero.dev/api/health` debe responder `{"ok":true,…}`.

Para probar la imagen en local contra el Postgres de `compose.yaml`:

```bash
docker build -t compras:local .
docker run --rm -p 3200:3000 -e DATABASE_URL=postgres://compras:compras@host.docker.internal:5434/compras compras:local
```

## Desarrollo

Requisitos: Node 24 (`.nvmrc`), npm y Docker (para el Postgres de desarrollo).

```bash
npm install
cp .env.example .env
docker compose up -d --wait db   # Postgres 17 en 127.0.0.1:5434
npm run dev                      # http://localhost:5173 (Vite) con el servidor en :3000
```

Vite reenvía `/api`, `/mcp`, `/oauth` y `/.well-known` al servidor, conservando el `Host`. Sin `DATABASE_URL` el servidor no arranca; las migraciones se aplican solas al arrancar.

Las pruebas (`npm run check`) no necesitan Docker: usan PGlite, un Postgres en WebAssembly. Las de punta a punta (`npm run e2e`) sí: borran y vuelven a crear la base `compras_e2e` en el Postgres de `compose.yaml` en cada ejecución.

| Comando | Qué hace |
|---|---|
| `npm run dev` | cliente (Vite, 5173) y servidor (3000) con recarga |
| `npm run check` | tipos + lint + pruebas; obligatorio antes de cada commit |
| `npm test` | pruebas con Vitest |
| `npm run e2e` | Playwright contra el build de producción local |
| `npm run build` | compila cliente y servidor en `dist/` |
| `npm start` | sirve `dist/` en http://localhost:3000 |
| `npm run format` | formatea con Biome |

Con Claude Code, di «trabaja» para avanzar issue por issue y «despliega» para publicar `main`.
