# compras

Lista de compras personal que se ordena sola por secciones de la tienda (Produce, Dairy, Carnes y Pasillos), se instala como app desde Chrome, aguanta la mala señal y se maneja también hablando con Claude, a través de su servidor MCP.

> En desarrollo: la v1 se sigue en el milestone `v1` (mapa en el issue #1).

- Qué es y cómo se usa: [docs/SPEC.md](docs/SPEC.md)
- Cómo está hecho: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Boceto visual de referencia: [docs/boceto.html](docs/boceto.html) (descárgalo y ábrelo en el navegador)

## Cómo desplegar

compras vive en Coolify, en https://compras.carlosero.dev, con su base Postgres `compras-db`. Coolify lee este repo público y **no despliega solo**: tras subir a `main`, Claude lanza el despliegue con el MCP de Coolify (skill `despliega`), o el dueño lo hace desde el panel con «Redeploy».

- La app recibe la base en `DATABASE_URL` (la «Postgres URL (internal)» de `compras-db`, secreta), que pone el dueño en Coolify, y su dirección pública en `APP_URL`.
- Cuando exista (desde el #4), comprobación rápida: `curl https://compras.carlosero.dev/api/health` debe responder `{"ok":true,…}`.

## Desarrollo

Requisitos: Node 24 (`.nvmrc`), npm y Docker (para el Postgres de desarrollo). Los comandos llegan con los issues #2 y #3 y están listados en [CLAUDE.md](CLAUDE.md).

Con Claude Code, di «trabaja» para avanzar issue por issue y «despliega» para publicar `main`.
