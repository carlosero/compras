# compras

Lista de compras personal: se ordena sola por secciones de la tienda (Produce, Dairy, Carnes, Pasillos), se instala como app desde Chrome, aguanta la mala señal y se maneja también desde Claude con su servidor MCP. Cada persona tiene su cuenta. Desplegada en el Coolify del dueño, en `compras.carlosero.dev`.

- Qué se construye: `docs/SPEC.md` · referencia visual: `docs/boceto.html`
- Cómo está hecho: `docs/ARCHITECTURE.md`
- Plan y avance: GitHub `carlosero/compras`, milestone `v2` (el actual, sin issue de mapa). Del `v1` solo queda su cierre, el #15 (con el mapa, #1), que espera al dueño: no se toma al decir «trabaja».
- Lo privado (identificadores de Coolify, servidor y proyectos de referencia en esta máquina) está en `CLAUDE.local.md`, que no se sube. Léelo al empezar a trabajar y antes de desplegar. Si no existe, búscalo en Coolify por nombre (`compras`, `compras-db`) y pregúntale al dueño lo que falte.

## Repo público

- Este repo es público. No subas nada personal: correos reales (en pruebas y ejemplos, solo `@compras.test` o `@example.com`), nombres de personas, identificadores o direcciones de Coolify y del servidor, IPs, rutas de esta máquina, nombres de otros proyectos del dueño, capturas con datos reales ni contenidos de listas.
- Lo privado va en `CLAUDE.local.md` o en `.env` (los dos en `.gitignore`). Antes de cada commit, revisa `git diff --cached` con esto en mente.
- Secretos: nunca en el repo ni en los logs. `.env.example` solo lleva valores de desarrollo.

## Ciclo de trabajo

- «trabaja» (o «sigue», «continúa», «dale», «avanza») → skill `trabaja` (`.claude/skills/trabaja/SKILL.md`): issue por issue, con commit y push a `main` de cada issue terminado y despliegue.
- «despliega» (o «deploy», «sube a producción») → skill `despliega` (`.claude/skills/despliega/SKILL.md`).
- Rama única: `main` (trunk-based).
- Todo trabajo va ligado a un issue. Si aparece trabajo nuevo, se crea un issue en el milestone actual (si ya está cerrado, se pregunta al dueño antes de crear uno).

## Comandos (los crea el #2)

```bash
npm run dev        # Vite (5173) + servidor (3000) con recarga; /api, /mcp, /oauth y /.well-known van por proxy
npm run check      # tipos + lint + pruebas: obligatorio antes de cada commit
npm test           # Vitest
npm run e2e        # Playwright contra el build de producción local
npm run build      # compila cliente y servidor en dist/
npm start          # sirve dist/ en :3000
npm run icons      # rehace los iconos PNG de la app desde public/favicon.svg
```

Para ver la app en el navegador interno: `preview_start` con la configuración `compras-dev` de `.claude/launch.json`. El Postgres de desarrollo se levanta con `docker compose up -d --wait db` (puerto 5434). La cuenta de desarrollo está en `.env.example` (cópialo a `.env`) y se crea sola al arrancar.

## Convenciones

- Interfaz, issues, docs y mensajes de commit en español neutro (tú; sin voseo ni vosotros). Código, identificadores y comentarios en inglés. Las secciones se llaman exactamente Produce, Dairy, Carnes y Pasillos.
- Commits: `tipo(área): descripción` (feat, fix, refactor, test, docs, chore, ci). El último commit de un issue termina con `(closes #N)`.
- TypeScript estricto; nada de `any` sin justificarlo.
- Lógica pura en `src/shared` (`parseEntry`, `itemKey`, `classify`) y en la cola del cliente, siempre con pruebas.
- Una sola capa de dominio (`src/server/domain/`) para la API y el MCP: ni las rutas ni las herramientas escriben SQL propio.
- Cero peticiones a terceros: fuentes autoalojadas, sin analítica ni CDNs.
- Antes de suponer la API de una librería, consulta su documentación actual (context7).
- No borres `console.log` con textos en MAYÚSCULAS: son del dueño.

## Despliegue

- Coolify (MCP `Coolify_MCP`): app `compras` y base `compras-db`; dominio `compras.carlosero.dev` detrás de Cloudflare. Identificadores en `CLAUDE.local.md`.
- Los despliegues nunca son automáticos (no hay webhook, y así se queda): los lanza Claude con la skill `despliega` cuando el dueño lo pide y el ciclo «trabaja» al cerrar cada issue.
- `DATABASE_URL` de producción la pone el dueño en Coolify. Nunca se pide, se lee ni se escribe en el chat; tampoco contraseñas ni tokens.
- En producción se verifica sin sesión (salud, cabeceras, 401, metadatos de OAuth, manifiesto). Lo que necesita sesión se prueba en local.
