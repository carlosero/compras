# compras · arquitectura

> Decisiones técnicas. Si una cambia, se actualiza aquí en el mismo commit y se comenta en el issue.

## Decisiones

| Tema | Decisión | Por qué |
|---|---|---|
| Lenguaje | TypeScript estricto en cliente, servidor y código compartido | Un solo lenguaje; el modelo, la validación y la clasificación se comparten |
| Cliente | React 19 + Vite 8, SPA instalable (PWA) | Respuesta inmediata y funciona sin conexión |
| Estado del cliente | Zustand, con la lista local y una cola de cambios guardadas en `localStorage` | Cambios optimistas y tolerancia a la mala señal sin librerías de sincronización |
| Servidor | Hono sobre Node 24 (`@hono/node-server`) | Pequeño y tipado; se prueba con `app.request()` sin levantar puertos |
| Datos | Postgres 17 (driver `pg`) con tablas normales; PGlite en las pruebas | Base gestionada por Coolify con copias diarias; las pruebas no necesitan Docker |
| Validación | Zod 4, compartido entre cliente, API y MCP, con mensajes en español (`z.locales.es()`) y sin compilar (`jitless`) | El mismo contrato en las tres puertas; compilar usa `new Function`, que la CSP no deja en el navegador |
| Acceso | Cuentas con correo y contraseña (`bcryptjs`) y sesiones guardadas en Postgres | Sin correos que enviar ni secretos fuera de la base |
| MCP | `@modelcontextprotocol/server` 2.x, Streamable HTTP sin estado (`createMcpHandler`) montado en la app Hono | SDK oficial; una instancia por petición, ligada a la cuenta que llama |
| Autorización del MCP | Servidor OAuth 2.1 propio (registro dinámico RFC 7591, PKCE S256, metadatos RFC 8414 y RFC 9728) + tokens personales | Claude en la web, el escritorio y el teléfono conecta por OAuth; Claude Code admite una cabecera |
| PWA | `vite-plugin-pwa` (Workbox, `generateSW`), manifiesto e iconos propios | Instalable desde Chrome y abre sin conexión; el precache con hashes no se escribe a mano |
| Clasificación | Diccionario propio (`src/shared/sections/`) + lo aprendido por lista (tabla `products`) | Predecible, con pruebas, sin IA ni terceros; funciona también sin conexión |
| Calidad | Biome (lint y formato), Vitest, Testing Library, Playwright, axe | Pocas herramientas y rápidas |
| Ramas | Solo `main` (trunk-based), commits pequeños por issue | Proyecto de una persona |
| Despliegue | Dockerfile multietapa → Coolify, siempre manual (lo lanza Claude) | El dueño decide cuándo cambia producción |
| Estilos | CSS Modules + variables de `styles/tokens.css` (colores del boceto) | Sin dependencias; claro y oscuro con `prefers-color-scheme` |
| Rutas del cliente | wouter | Pequeño y con hooks; la app tiene seis rutas |
| Compilación | Vite (cliente) y tsup (servidor en un solo `dist/server/index.js`); `tsc` solo para comprobar tipos | Rápido y sin configuración extra |
| Gestor de paquetes | npm (Node 24) | Sin instalar nada extra |

En `dependencies` solo va lo que el servidor necesita en producción (Hono, `@hono/node-server`, Zod, `pg`, `bcryptjs` y el SDK de MCP, `@modelcontextprotocol/server`). Lo del cliente lo empaqueta Vite, así que va en `devDependencies` y no entra en la imagen; ahí va también `@modelcontextprotocol/client`, que solo usan las pruebas.

## Estructura

```
src/
  shared/          modelo, esquemas Zod, texto (parseEntry, itemKey), cuentas, match.ts (findItem, findSection: lo que nombra el MCP), timezone.ts (la zona horaria y el día en ella), purchases.ts (lo que responde el historial, meses y días, «cada cuánto»), tokens.ts (tokens personales)
    sections/      SECTIONS, dictionary.ts, classify.ts
  server/          index.ts (arranque), app.ts (Hono), config.ts, sql.ts, migrations.ts, security.ts, https.ts
    domain/        list.ts, purchases.ts (guardar el historial), history.ts (consultarlo), products.ts, accounts.ts, tokens.ts, oauth.ts (clientes, códigos, tokens y conexiones): la única capa que toca la base
    routes/        auth, list (la lista y sus artículos), products, history (el historial de la app), tokens, connections, oauth; request.ts (leer el cuerpo y los parámetros con Zod, ids uuid), timeZone.ts (guardar la zona horaria que dice la app)
    mcp/           server.ts (herramientas), http.ts (POST /mcp: host, credencial y límite), credentials.ts (token personal u OAuth), rateLimit.ts (cubeta por cuenta)
    oauth/         metadata.ts (descubrimiento), clients.ts (registro y credenciales del cliente), authorize.ts (validar la petición, página de error), grants.ts (POST /oauth/token), tokens.ts (prefijos, duraciones y PKCE)
  client/
    main.tsx, App.tsx, api.ts, session.ts, storage.ts (lo que guarda el dispositivo)
    routes/        Login, Register, List, History, Settings, Connect
    list/          ops.ts (los cambios como datos, puros), store.ts (la lista, lo aprendido, la cola y su envío), outbox.ts (la copia y la cola guardadas, por cuenta), sync.ts (conexión, vuelta a la app y refresco), suggest.ts (las sugerencias, puras), shortcuts.ts (los atajos de teclado), AddForm (combobox), ItemRow, ItemSheet, ShortcutsHelp
    history/       view.ts (lo que pide la dirección, puro), useHistory.ts (pedirlo y guardar lo ya visto), MonthHistory, ProductDetail, SearchForm, labels.ts (veces, compras y días en texto)
    settings/      ConnectClaude, PersonalTokens, copy.ts (copiar y la dirección del MCP), when.ts (fechas de los tokens)
    pwa/           state.ts (lo que saben las pantallas), register.ts (service worker y versión nueva), install.ts, badge.ts
    ui/            Button, Dialog (también hoja inferior), TextField, Menu, Toaster…; viewport.ts (lo que deja ver el teclado del teléfono)
    styles/        tokens.css, global.css
scripts/           icons.ts: los iconos PNG a partir de public/favicon.svg
tests/e2e/         Playwright
docs/              SPEC.md, ARCHITECTURE.md, boceto.html
public/            favicon.svg e iconos de la app
index.html         entrada del cliente para Vite
```

## Modelo

```ts
type SectionId = 'produce' | 'dairy' | 'meat' | 'aisles'

// En el orden de la tienda. 'aisles' es la sección por defecto.
const SECTIONS = [
  { id: 'produce', label: 'Produce' },
  { id: 'dairy', label: 'Dairy' },
  { id: 'meat', label: 'Carnes' },
  { id: 'aisles', label: 'Pasillos' },
] as const

interface Item {
  id: string               // uuid; lo genera el cliente al añadir (idempotente) o el servidor
  name: string             // 1..80, sin espacios de sobra
  quantity: string         // 0..30, texto libre
  section: SectionId
  boughtAt: string | null  // ISO 8601; null = pendiente
  createdAt: string        // orden de llegada: estrictamente creciente en cada lista
  updatedAt: string
}

interface ListSnapshot {
  revision: number         // sube con cada cambio de la lista
  items: Item[]
}
```

### Texto y clasificación (`src/shared`, puro y con tabla de pruebas)

- `parseEntry(text)` → `{ name, quantity }[]`: separa por comas y saltos de línea; reconoce una cantidad al principio (número, decimal, fracción o «un/una/dos/tres…», con unidad opcional en español o inglés: g, kg, lb, oz, galón, litro, ml, paquete, caja, bolsa, lata, botella, docena, pack, box, bag, can, bottle, dozen…, y un «de» opcional) o un «x2» al final. Un entero seguido de una fracción es una sola cantidad («1 1/2 kg de arroz» → Arroz · 1 1/2 kg), y también «y medio» o «y media» justo después de la unidad («un kilo y medio de carne» → Carne · 1 kilo y medio). El nombre queda con la primera letra en mayúscula.
- `itemKey(name)`: minúsculas, sin acentos ni signos, espacios simples y cada palabra de más de 3 letras reducida a una raíz sencilla para que singular y plural coincidan: quitar una `s` final, luego una `e` final, y cambiar una `z` final por `c` y una `y` final por `i` («tomates» = «tomate», «limones» = «limón», «nueces» = «nuez», «berries» = «berry»). Es la clave de los duplicados, de lo aprendido, del diccionario y de las búsquedas por nombre. No tiene que ser perfecta: su tabla de pruebas manda.
- `classify(name, learned)`: (1) lo aprendido de la lista por `itemKey`; (2) una palabra de estante («lata», «congelado», «en polvo», «frozen», «canned»…) → `aisles`; (3) la frase conocida más larga que empiece antes del primer conector («de», «con», «sin», «para», «en», «al», «a», «sabor», «of», «with», «for», «in»…): «crema de cacahuate crujiente» → Pasillos, «hot dogs» → Carnes, pero «pan para hot dog» → Pasillos; (4) la palabra núcleo: la última conocida antes de ese conector (o de todo el nombre): «jugo de naranja» → jugo, «orange juice» → juice, «pechuga de pollo» → pechuga. Los sabores (frutas, hierbas, chocolate, café…) solo cuentan si no hay otra palabra conocida: «yogurt fresa» → yogurt, «leche chocolate» → leche. Si antes del conector no hay ninguna conocida, decide lo que viene después («bolsa de manzanas»); (5) `aisles`. El cliente la usa para mostrar la sección al instante, también sin conexión; el servidor tiene la última palabra.
- El diccionario (`src/shared/sections/dictionary.ts`) tiene más de 300 palabras de las cuatro secciones, en español y en inglés (también las de Pasillos, para que «jugo», «salsa» o «pan» ganen como núcleo); frases para las excepciones («crema de cacahuate» y «papas fritas» → Pasillos, «leche de almendra» → Dairy, «leche condensada» → Pasillos), y las listas de sabores, palabras de estante y conectores. Su tabla de pruebas (`classify.test.ts`) tiene casos reales de las cuatro secciones.

### Reglas

- El nombre es único en la lista por `itemKey`, sin importar el estado. Añadir uno que ya existe: si está pendiente, actualiza la cantidad (si trae una); si está comprado, vuelve a pendiente.
- Lo que se añade sin sección va donde dice `classify`, con lo aprendido de esa lista. Cada nombre añadido (o que vuelve a pendiente) suma una vez en `products` y guarda su sección con origen `auto`, también lo que `mark_bought` apunta ya comprado; lo que vuelve con «Deshacer» no enseña nada.
- Cambiar la sección a mano guarda la corrección en `products` con origen `user` (con el nombre nuevo, si también se renombró), que gana a `auto` hasta otra corrección.
- Límites: ≤ 500 artículos por lista, ≤ 50 por petición, ≤ 2000 entradas en `products` por lista (al pasarse, se olvidan las `auto` más antiguas).
- Cada cambio sube `lists.revision` en la misma transacción. Lo que no cambia nada (marcar algo ya comprado, añadir un duplicado igual, borrar lo que ya no está) no la sube.
- Orden de llegada: cada artículo nuevo recibe un `created_at` estrictamente creciente dentro de su lista (`max(ahora, último + 1 ms)`), y el cliente hace lo mismo al pintarlo. Lo que se añade de una vez, o en peticiones seguidas de 50, queda en el orden en que se escribió.
- «Deshacer» vuelve a añadir lo borrado con su `id`, `boughtAt` y `createdAt`: vuelve a su sitio y a su estado. Esas fechas solo cuentan al crear y nunca quedan en el futuro. Un `id` que ya usa otra lista no se reutiliza: el servidor da uno nuevo.
- Cada cambio bloquea la fila de la lista (`SELECT … FOR UPDATE`) y cada lectura la comparte (`FOR SHARE`): dos cambios a la vez no se pisan la revisión y una lectura nunca ve un cambio a medias.

#### Historial de compras (`domain/purchases.ts`)

- **Cuándo se registra:** al pasar de pendiente a comprado, en la misma transacción que el cambio y con el artículo tal como queda. `Lists` llama a `Purchases` desde `updateItem` (la app; también si el artículo ya no está, ver abajo) y `markByName` (el MCP); nada más escribe en `purchases`. Lo que `markByName` apunta sin que estuviera en la lista (`addMissing`, ver «MCP») nace comprado y registra su compra igual. Añadir (`addItems`) no registra nada, tampoco cuando «Deshacer» devuelve algo ya comprado: su compra sigue ahí.
- **Reintentos:** marcar lo ya comprado no cambia nada. Si entre el envío y el reintento el artículo volvió a pendiente, el reintento lo marca otra vez, pero trae la misma hora: la clave única (lista, artículo, `marked_at`) no deja contar dos veces la compra. `marked_at` es la hora que dijo el dispositivo, sin recortar; con un reloj adelantado, `bought_at` se recorta a la del servidor y sería otra en cada envío.
- **La compra actual** de un artículo comprado es la que tiene su mismo `bought_at`; si no hay ninguna, la última de ese artículo (con un reloj adelantado, un reintento o «Deshacer» pueden traer una hora que el servidor había recortado). Las anteriores no se corrigen.
- **Margen de 12 horas** (`CORRECTION_WINDOW_MS`), desde el `bought_at` de la compra hasta la hora en que se hizo el cambio, no la de llegada: antes, desmarcar borra la compra y editar corrige su nombre, cantidad y sección (nunca su fecha); a las 12 horas justas ya no se toca.
- **Lo hecho antes de la compra que llega después:** un desmarcado sin señal anterior a una compra hecha desde otro sitio no la borra, porque hablaba de otra (con 5 minutos de margen por los relojes, `CLOCK_SKEW_MS`); una edición así sí la corrige.
- **Lo que ya no está en la lista** (alguien lo quitó mientras el teléfono estaba sin señal): si el `PATCH` trae `item`, cómo quedó en el dispositivo, lo que dice de su compra se guarda igual (`updateGone`). El artículo no vuelve, no enseña nada a `products` y la revisión no cambia; tampoco se toca otro con el mismo nombre añadido después. Un id de otra cuenta se comporta como uno que no existe.
  - **Marcar** guarda la compra con lo que dice `item` y la hora del toque. Si ese artículo ya tiene una a menos de 12 horas, antes o después, es la misma (Claude lo marcó y lo quitó) y no se apunta otra.
  - **Desmarcar** borra solo la compra de `item.boughtAt` (su `bought_at` o su `marked_at`), con los mismos márgenes; un reintento no borra otra. Igual si sigue en la lista pero ya estaba pendiente, porque alguien lo volvió a añadir.
  - **Otro cambio** corrige la compra si `item.boughtAt` no es nulo; si lo es, no hace nada.
- **No lo tocan** volver a añadir, borrar, quitar lo comprado ni vaciar. Tras volver a añadir algo, marcarlo es otra compra.
- **Tope:** 50 000 compras por lista; al pasarse, se borran las de `bought_at` más antiguo.

#### Consultas del historial (`domain/history.ts`)

`History` solo lee, y suma la base. Responde a la pantalla «Historial» (`routes/history.ts`) y a `purchase_history` (MCP). Los tipos y la aritmética de fechas están en `shared/purchases.ts`, sin zonas horarias: un día es `AAAA-MM-DD` y un mes `AAAA-MM`, ya en la zona de la lista (los esquemas aceptan de 2000 a 2100), y un periodo incluye sus dos extremos. «Hoy» es el día en la zona de la lista (UTC si aún no se conoce).

- **`period`**, lo comprado en un periodo: un producto por `name_key`, así que singular y plural son uno, con el nombre, la sección y el último día de su compra más reciente en el periodo. Va de más a menos veces; en un empate, primero el comprado más recientemente (por `bought_at`, también dentro del mismo día) y luego por `name_key`.
- **`product`**, uno o varios productos sumados, en un periodo o en todo el historial: por su nombre (`name`, el mismo `itemKey`) o por textos (`search`). Con textos entra cada `name_key` que tiene todas las palabras de alguno, enteras y en cualquier orden, como en `findItem`; lo que encaja con varios textos cuenta una vez, y un texto sin letras ni números no encuentra nada. Devuelve los nombres sumados, las veces, el último día, «cada cuánto», las veces por mes (los 12 últimos meses del periodo, o este y los 11 anteriores; los vacíos, con 0) y las últimas compras hasta `limit`. Va en una transacción con la fila de la lista en `FOR SHARE`, para que no entre una compra entre una consulta y la siguiente.
- **Veces:** cada compra vale 1; `quantity` es texto libre y solo se muestra.
- **Cada cuánto** (`everyDays`): los días entre la primera y la última compra de los últimos 12 meses, entre los días distintos menos uno, redondeado; `null` con menos de 3 días distintos (`MIN_DAYS_FOR_AVERAGE`). Siempre sale de los 12 meses hasta hoy (lo de hace justo un año ya no entra), aunque se pregunte por otro periodo. De varios nombres juntos se calcula con los días de todos, no con el promedio de sus promedios. No tiene tope por arriba: una compra puede caer en un día posterior a hoy si se hizo más al este y luego se volvió.
- **`firstMonth`**: el mes de la primera compra, o `null` si no hay ninguna.

### Base de datos

Postgres 17. En producción, `compras-db` en Coolify; en desarrollo y en las pruebas de punta a punta, el de `compose.yaml` (puerto 5434).

```sql
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE,           -- en minúsculas y sin espacios (CHECK)
  password_hash  text NOT NULL,                  -- bcrypt ($2a$ o $2b$)
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,                  -- SHA-256 del token de la cookie
  user_id     uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE TABLE lists (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL UNIQUE REFERENCES users ON DELETE CASCADE,   -- una por cuenta
  revision    bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  time_zone   text                               -- nombre IANA; NULL: la app aún no la ha dicho (UTC)
);

CREATE TABLE items (
  id          uuid PRIMARY KEY,
  list_id     uuid NOT NULL REFERENCES lists ON DELETE CASCADE,
  name        text NOT NULL,
  name_key    text NOT NULL,                     -- itemKey(name)
  quantity    text NOT NULL DEFAULT '',
  section     text NOT NULL CHECK (section IN ('produce', 'dairy', 'meat', 'aisles')),
  bought_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (list_id, name_key)
);

CREATE TABLE purchases (                         -- el historial: qué se compró y cuándo
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list_id    uuid NOT NULL REFERENCES lists ON DELETE CASCADE,
  item_id    uuid NOT NULL,                      -- sin clave foránea: el artículo se borra y la compra se queda
  name       text NOT NULL,                      -- nombre, cantidad y sección, como estaban al comprarlo
  name_key   text NOT NULL,
  quantity   text NOT NULL DEFAULT '',
  section    text NOT NULL CHECK (section IN ('produce', 'dairy', 'meat', 'aisles')),
  bought_at  timestamptz NOT NULL,
  bought_on  date NOT NULL,                      -- el día en la zona horaria de la lista
  marked_at  timestamptz NOT NULL,               -- la hora que dijo el dispositivo, sin recortar
  UNIQUE (list_id, item_id, marked_at)           -- un reintento no cuenta dos veces
);
CREATE INDEX purchases_by_day ON purchases (list_id, bought_on);

CREATE TABLE products (                          -- lo que la lista ha aprendido
  list_id         uuid NOT NULL REFERENCES lists ON DELETE CASCADE,
  name_key        text NOT NULL,
  name            text NOT NULL,                 -- cómo se escribió la última vez
  section         text NOT NULL,
  section_source  text NOT NULL CHECK (section_source IN ('auto', 'user')),
  times_added     integer NOT NULL DEFAULT 1,
  last_added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list_id, name_key)
);

CREATE TABLE personal_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  token_hash    text NOT NULL UNIQUE,            -- SHA-256 de cpat_…
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

CREATE TABLE oauth_clients (
  client_id                   text PRIMARY KEY,  -- un uuid
  client_name                 text,              -- 1..100; sin nombre, «App sin nombre»
  redirect_uris               jsonb NOT NULL,
  token_endpoint_auth_method  text NOT NULL,     -- none | client_secret_post | client_secret_basic
  secret_hash                 text,              -- solo en clientes confidenciales
  created_at                  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_codes (
  code_hash       text PRIMARY KEY,
  client_id       text NOT NULL REFERENCES oauth_clients ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,                 -- S256
  scope           text NOT NULL,
  resource        text,
  expires_at      timestamptz NOT NULL,          -- 60 s
  used_at         timestamptz                    -- un segundo uso revoca todo lo emitido
);

CREATE TABLE oauth_tokens (
  token_hash    text PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id     text NOT NULL REFERENCES oauth_clients ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  scope         text NOT NULL,
  expires_at    timestamptz NOT NULL,          -- access: 1 h; refresh: 90 días
  revoked_at    timestamptz,
  rotated_at    timestamptz,                     -- refresh ya usado: presentarlo otra vez revoca todo
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz                    -- como mucho una vez por minuto
);
```

- `sql.ts` es la única puerta a la base: `query` (una sentencia con `$1…`), `exec`, `transaction` y `close`. En producción va sobre un `pg.Pool` (5 conexiones); en las pruebas, sobre PGlite.
- Migraciones en `migrations.ts`: una lista de SQL que solo crece, registrada en `schema_migrations`, aplicada al arrancar en una transacción con `pg_advisory_xact_lock` (por si durante un despliegue arrancan dos contenedores). Si fallan, el servidor no arranca.
- La migración 7 crea `purchases` y carga como primeras compras lo que estaba comprado, con su `bought_at` y el día en UTC (aún no se conoce ninguna zona). Su `ALTER TABLE lists` va antes de leer los artículos: espera a los cambios en curso del contenedor anterior y frena los siguientes hasta terminar, para que lo copiado esté completo.
- `pgcrypto` (para `crypt()` y `gen_salt()`) y el trigger `users_password_changed`, que borra las sesiones, los tokens personales y los códigos y tokens de OAuth de una cuenta cuando cambia su `password_hash`: restablecer una contraseña desde `psql` cierra todo lo abierto y desconecta sus apps. La receta va en el README.
- Todas las consultas filtran por la lista de quien llama: lo de otra cuenta responde 404, igual que lo que no existe. Un id que no es un uuid no existe (404) sin llegar a Postgres. Los textos con el carácter NUL se rechazan (400).
- Las sesiones caducadas, los códigos de OAuth que vencieron hace más de un día (un código usado que vuelve tiene que seguir revocando un tiempo) y los tokens de OAuth caducados (también los revocados y los ya rotados) se borran al arrancar y una vez al día. Los clientes de OAuth (`oauth_clients`) no se borran nunca: Claude reutiliza su `client_id`, y si desapareciera habría que quitar el conector y añadirlo otra vez; el registro tiene su límite por IP.

## API

Todo bajo `/api`, en JSON y con `Cache-Control: no-store`. Un cuerpo o unos parámetros que no pasan la validación responden 400 `bad_request` con `details` (los mensajes, en español).

| Método | Ruta | Sesión | Qué hace |
|---|---|---|---|
| GET | `/api/health` | no | `{ ok, version }`; 503 con `ok: false` si la base no responde en 3 s |
| GET | `/api/auth/session` | no | `{ authenticated, user: { id, email } \| null, signupOpen }` (con el `id`, el dispositivo guarda la copia de esa cuenta) |
| POST | `/api/auth/register` | no | `{ email, password }` → 201 con sesión y cookie (crea también su lista); 400 con `details`, 409 `email_taken`, 403 `signup_closed`, 429 |
| POST | `/api/auth/login` | no | `{ email, password }` → sesión y cookie; 401 `wrong_credentials` (igual para un correo sin cuenta), 429 |
| POST | `/api/auth/logout` | no | borra la sesión de la base y la cookie → 204 |
| GET | `/api/list` | sí | `{ revision, items }` con `ETag: "<revision>"`; con `If-None-Match` igual → 304 |
| POST | `/api/items` | sí | `{ items: [{ id?, name, quantity?, section?, boughtAt?, createdAt? }] }` (1–50) → `{ revision, results: [{ item, outcome }] }`, con `outcome` = `added` · `updated` · `restored` · `unchanged`. Con el `id` de un artículo que ya no existe, lo vuelve a crear con su estado y su sitio (así funciona «Deshacer»); con un `id` que ya está en la lista, es un reintento (`unchanged`). 409 `list_full` si pasaría de 500 artículos (entonces no añade nada) |
| PATCH | `/api/items/:id` | sí | `{ name?, quantity?, section?, bought?, at?, item? }` → `{ revision, item, changed }` (`changed`: si cambió la lista; si la revisión sube más de lo que eso explica, cambió algo más y la cola pide la lista entera); 409 `name_taken` si el nombre nuevo ya está en la lista. `item` en la petición (`{ name, quantity, section, boughtAt }`) es cómo quedó el artículo en el dispositivo; al volver a pendiente, su `boughtAt` es cuándo estaba comprado. Si ya no está en la lista, con él responde `item: null` y guarda lo que toca a su compra (ver «Historial de compras»); sin él (una versión anterior de la app), 404. `bought: true` conserva la hora de compra si ya estaba comprado. `at` (ISO 8601 con zona) es cuándo se hizo el cambio en el dispositivo: da la hora de compra y mide el margen de 12 horas. Nunca queda en el futuro (se recorta a la hora del servidor) y, si falta (una versión anterior de la app), es la de llegada |
| DELETE | `/api/items/:id` | sí | `{ revision, changed }`, también si ya no existía (así la cola sabe en qué revisión quedó) |
| POST | `/api/list/clear` | sí | `{ scope: 'bought' \| 'all' }` → `{ revision, removed }` |
| GET | `/api/products` | sí | `{ products: [{ name, section, timesAdded, lastAddedAt }] }`, para sugerencias y clasificación sin conexión |
| GET | `/api/purchases` | sí | `?month=AAAA-MM` (sin él, el mes en curso) → `{ month, currentMonth, firstMonth, from, to, times, products: [{ name, section, times, lastBoughtOn, everyDays }] }`: todo lo comprado en ese mes, lo más comprado primero. `currentMonth` es el de hoy en la zona de la lista y `firstMonth`, el de la primera compra (`null`: aún no hay historial). Un mes sin compras responde 200 con `products` vacío; 400 si el mes no vale o llega repetido |
| GET | `/api/purchases/product` | sí | `?name=…` (un producto) o `?search=…` (todos los que tienen esas palabras, sumados), solo uno de los dos y de hasta 80 caracteres → `{ today, products, times, everyDays, lastBoughtOn, months: [{ month, times }], purchases: [{ name, quantity, boughtOn }] }`, de todo el historial: `months`, los 12 últimos del más antiguo al más nuevo, sin los anteriores a la primera compra de la lista (antes no se guardaba nada: un 0 sería inventado), y `purchases`, las 200 últimas (`MAX_PRODUCT_PURCHASES`; `times` las cuenta todas), la más reciente primero. Si nada encaja, 200 con `products` vacío; 400 sin ninguno, con los dos, repetido o sin letras ni números |
| GET | `/api/tokens` | sí | tokens personales, del más nuevo al más antiguo: `{ tokens: [{ id, name, createdAt, lastUsedAt }] }` |
| POST | `/api/tokens` | sí | `{ name }` (1–60) → 201 `{ id, name, createdAt, lastUsedAt, token }` (la única vez que se ve el token); 409 `too_many_tokens` si la cuenta ya tiene 20 |
| DELETE | `/api/tokens/:id` | sí | revoca → 204; 404 si no existe (o es de otra cuenta) |
| GET | `/api/connections` | sí | apps conectadas por OAuth, la más reciente primero: `{ connections: [{ clientId, clientName, connectedAt, lastUsedAt }] }` (ver «OAuth 2.1») |
| DELETE | `/api/connections/:clientId` | sí | revoca los tokens de ese cliente para la cuenta → 204; 404 si no estaba conectado (o es de otra cuenta) |
| GET | `/api/oauth/client` | sí | `?client_id=…&redirect_uri=…` → `{ clientName, redirectHost }` para la pantalla «Conectar»: el nombre que dio el cliente (`App sin nombre` si no registró uno) y el host al que va el código, como lo lee el parser de URL (el registro es abierto: cualquiera puede llamarse «Claude»); 404 si el cliente no existe, 400 `bad_request` si esa `redirect_uri` no es exactamente una de las suyas |
| POST | `/api/oauth/authorize` | sí | `{ approve, query }`: la decisión de «Conectar» con la petición tal como llegó → `{ redirectTo }` (con `code`, o con `error`: `access_denied` al cancelar); 400 `bad_request` si la petición no vale antes de poder confiar en su `redirect_uri` |

**Zona horaria** (`x-time-zone`, un nombre IANA como `America/New_York`): la app la envía al pedir la lista y al cambiar un artículo, leída cada vez porque el teléfono puede viajar con la app abierta. El servidor la acepta en cualquier ruta con sesión y la guarda en `lists.time_zone` antes de atender la petición, así que lo que esa petición marca ya cuenta en su día. Con ella se calcula `bought_on`, también para lo que marca Claude, que no tiene zona propia.

- Si falta o no vale (un nombre inventado, un desfase como `-05:00`), se ignora sin error y la lista sigue con la que tenía; sin ninguna, UTC.
- La primera vez que se conoce, los días de las compras ya guardadas, que estaban en UTC, se recalculan en ella. Los cambios siguientes (un viaje) solo valen para las compras que lleguen desde entonces.
- No sube la revisión, porque la lista no cambió (un `If-None-Match` igual sigue dando 304), y repetir la misma ni escribe ni bloquea: llega cada 15 s.

Fuera de `/api`:

| Método | Ruta | Qué hace |
|---|---|---|
| POST | `/mcp` | servidor MCP (ver «MCP»); cualquier otro método → 405 `method_not_allowed` con `Allow: POST` |
| GET | `/.well-known/oauth-protected-resource` (y `/…/mcp`) | metadatos del recurso protegido (RFC 9728), con CORS abierto |
| GET | `/.well-known/oauth-authorization-server` (y `/…/*`) | metadatos del servidor de autorización (RFC 8414), con CORS abierto |
| POST | `/oauth/register` | registro dinámico de clientes (RFC 7591) → 201; 400 `invalid_redirect_uri` o `invalid_client_metadata`; 429 pasados 10 por IP y hora |
| GET | `/oauth/authorize` | valida la petición y redirige (302) a `/conectar` con los mismos parámetros; si no vale, una página de error (400) o vuelta al cliente con `error` |
| POST | `/oauth/token` | `authorization_code` y `refresh_token` (`application/x-www-form-urlencoded`), con `Cache-Control: no-store`; errores de RFC 6749 §5.2 |

En producción, el servidor sirve también `dist/client`, con *fallback* a `index.html` para las rutas del cliente: `/`, `/entrar`, `/registro`, `/historial`, `/ajustes` y `/conectar`. Sin sesión solo se ven `/entrar` y `/registro`.

## MCP

- `POST /mcp`, Streamable HTTP **sin estado** (`mcp/http.ts`): en cada petición se resuelve la cuenta y se crea un `McpServer` cuyas herramientas trabajan sobre la lista de esa cuenta y nada más. Las herramientas llaman a `src/server/domain/`, igual que la API: el MCP no tiene SQL propio. Todas las respuestas llevan `Cache-Control: no-store`.
- **Orden de las comprobaciones:** host, método, credencial y límite; solo entonces la petición llega al SDK.
- **Host:** la protección contra DNS rebinding del SDK solo admite el host de `APP_URL` y `localhost`; cualquier otro → 403.
- **Método:** solo POST; cualquier otro → 405 `method_not_allowed` con `Allow: POST`.
- **Credenciales**, en este orden: `x-api-key: cpat_…` (token personal) y `Authorization: Bearer …` (`cpat_…` o `coa_…`, el access token de OAuth). Si llegan las dos, gana `x-api-key`: los clientes MCP gestionan `Authorization` por su cuenta y pueden pisarla. La clase se distingue por el prefijo, así que cada una es una sola búsqueda por hash; lo que no tiene la forma de un token (prefijo y 43 caracteres base64url) no llega a la base.
- **401** (`unauthorized`): sin credencial, con `WWW-Authenticate: Bearer resource_metadata="${APP_URL}/.well-known/oauth-protected-resource"`; con una credencial que no vale (inventada, revocada, caducada o mal formada; también un refresh token), la misma cabecera con `error="invalid_token"` delante. Sin esa cabecera, Claude no descubre el OAuth.
- **Último uso:** `last_used_at` de un token personal o de un access token de OAuth se escribe como mucho una vez por minuto, no en cada petición. El del access token se anota también en el refresh token vivo de su conexión: los access duran una hora y se limpian, y «Apps conectadas» no pierde el último uso.
- **Límite** por cuenta (`mcp/rateLimit.ts`): una cubeta con ráfaga de 60 que se rellena a 1 por segundo; pasado el límite → 429 `too_many_requests` con `Retry-After` (en memoria: la app corre en un solo contenedor). Además, por IP, tras 60 credenciales rechazadas en 10 minutos, las que se rechacen desde esa IP durante los 10 minutos siguientes reciben 429 en vez de 401. La credencial se resuelve siempre primero: una que vale entra aunque su IP esté bloqueada y no cuenta, porque las apps de Claude (web, escritorio y teléfono) salen por IP compartidas y un bloqueo dejaría fuera a todos los que hay detrás. Una petición sin credencial sigue recibiendo su 401.
- **Sin suscripciones:** las herramientas no cambian nunca, así que el servidor anuncia `tools.listChanged: false` y rechaza cada `subscriptions/listen` del protocolo 2026 (`maxSubscriptions: 0`): no quedan flujos abiertos sin nada que enviar.
- **Herramientas** (descripciones en español; `section` acepta el id o la etiqueta, sin importar mayúsculas, acentos ni plurales: «carne», «Meat»). Cada una responde con un texto para el modelo y los mismos datos en `structuredContent`; en la salida, `section` va con su etiqueta (Produce, Dairy, Carnes, Pasillos):

  | Herramienta | Entrada | `structuredContent` |
  |---|---|---|
  | `list_items` | `{ section?, status?: 'pending' \| 'bought' \| 'all' }` (por defecto `pending`) | `{ items: [{ id, name, quantity, section, bought }] }`: lo pendiente en el orden de la tienda y luego lo comprado; el texto lo agrupa por sección |
  | `add_items` | `{ items: [{ name, quantity?, section? }] }` (1–50) | `{ results: [{ id, name, quantity, section, outcome }] }`, con `outcome` = `added` · `updated` · `unchanged`. Lo que estaba comprado vuelve a pendiente y sale como `added`: al modelo no se le dice |
  | `mark_bought` | `{ items: string[] (1–50, nombre o id), bought?: boolean, addMissing?: boolean }` (por defecto, `true` y `false`) | `{ changed, added, unchanged, notFound, ambiguous: [{ name, candidates }] }` (nombres); `added`, lo que no estaba y se apuntó |
  | `remove_items` | `{ items: string[] }` (1–50, nombre o id) | `{ removed, notFound, ambiguous: [{ name, candidates }] }` (nombres) |
  | `clear_list` | `{ scope: 'bought' \| 'all' }` | `{ removed }` (cuántos quitó) |
  | `purchase_history` | `{ search?: string[] (1–10), month?: 'AAAA-MM', from?, to?: 'AAAA-MM-DD' }` | `{ today, from, to, historyStart, times, products: [{ name, section, times, lastBoughtOn, everyDays }], moreProducts }` y, con `search`, `detail: { everyDays, lastBoughtOn, months: [{ month, times }], purchases: [{ name, quantity, boughtOn }], morePurchases, allTime? }` |

- En `add_items`, un nombre sin `quantity` pasa por `parseEntry`, como en la caja de la app: «2 aguacates» → Aguacates · 2, y con comas son varios. Una sección que no existe, un nombre que no pasa la validación o una lista que pasaría de 500 artículos no añaden nada y responden con `isError` y el motivo.
- **Nombres** (`findItem` en `shared/match.ts`): primero el id del artículo; luego el mismo `itemKey`; si no, una coincidencia parcial: los artículos que tienen todas las palabras, en cualquier orden («cilantro» → «Cilantro fresco»). Una sola coincidencia parcial cuenta como encontrada; si hay varias, la referencia es ambigua: esa parte no cambia nada y la respuesta da los candidatos. Lo que no aparece, igual: no cambia y la respuesta lo dice. `mark_bought` y `remove_items` hacen todo en un solo cambio, y un artículo nombrado dos veces cambia una sola vez.
- **`mark_bought` con `addMissing`** (`Lists.markByName`): sin la opción, o con `bought: false`, lo que no está no se toca. Con ella:
  - **Un texto, un artículo.** Un texto que no nombra ningún artículo pasa por `parseEntry` («2 cafés», «1,5 kg de queso») y su nombre se vuelve a buscar en la lista tal como estaba antes de la petición: el que está se marca (y conserva su cantidad), el ambiguo no crea nada y el que falta se añade ya comprado, en la sección de `classify` con lo aprendido, con su compra y sumando en `products`. Lo nombrado dos veces se apunta una.
  - No se marca ni se crea nada, y el texto sale entero en `notFound`, si `parseEntry` da varias entradas (nada distingue «pan, café» de «arroz, 1 kg»), si es solo una cantidad (`isOnlyQuantity`: «1 kg», «una docena», «2 kg de», y también «2 bolsas»; «bolsas» sí es un producto), si no tiene letras, si lleva un uuid (el id de algo que ya no está) o si no pasa la validación de la app. Un texto así solo marca un artículo si es su nombre completo o su id, nunca una parte del nombre: «1 galón» no marca «Agua 1 galón». La respuesta dice por qué y cómo repetirlo.
  - Todo o nada: si la lista pasaría de 500 artículos, no se marca ni se apunta nada y responde con `isError`.
- **Lo que ya estaba comprado** sale en `unchanged` y no cuenta otra compra, con `addMissing` o sin él. El texto distingue lo de hace menos de 12 horas (un reintento) de lo de otra vez (`CORRECTION_WINDOW_MS`, la frontera del historial): si es otra compra, el modelo lo añade con `add_items` y vuelve a marcarlo.
- **`purchase_history`** (de solo lectura, sobre `History`):
  - **Periodo:** `month`, o `from` y `to` (vale uno solo: hasta hoy, o desde la primera compra). `month` junto a los otros, o `from` después de `to`, responde con `isError`, igual que un `search` sin letras ni números. Sin periodo: este mes si no hay `search`, todo el historial si lo hay. El final se recorta a hoy, salvo en el mes en curso, que va entero; de un periodo que aún no llega, lo dice.
  - **Límites:** 30 productos y 50 compras por respuesta; `moreProducts` y `morePurchases` dicen cuántos quedaron fuera, y el texto, cómo verlos. `times` los cuenta todos.
  - **Varios nombres** con las mismas palabras pueden ser productos distintos («Mantequilla» y «Mantequilla de maní»): el texto da cada uno aparte (veces, última vez y cada cuánto) y después el total, como «todos juntos». `detail.everyDays` es el de todos los que llevan lo buscado; si en el periodo solo se compró uno, el de ese.
  - **Sin compras** no es un error. Con `search`, `allTime` distingue lo que no se compró en ese periodo de lo que no se ha comprado nunca, y lleva `times`, `lastBoughtOn` y los `products` con su detalle.
  - Cada respuesta dice qué día es hoy y en qué mes empieza el historial, que el modelo no sabe; `months` no trae meses anteriores a ese.
- Un error interno no se muestra: la herramienta responde con `isError` y un texto genérico, y el detalle queda en el log.
- El servidor declara `instructions` con las secciones, su orden y ejemplos, para que el modelo elija bien la sección cuando la indica. También dicen cuándo usar `addMissing` y `purchase_history`, cómo deshacer algo apuntado por error (primero `bought: false` y luego `remove_items`; solo con `remove_items` la compra se queda) y que no saque lo comprado ni el historial si no le preguntan.
- Cada cambio sube la revisión: la app abierta lo recoge en su siguiente actualización (≤ 15 s).

## OAuth 2.1 (para conectar Claude)

- **Emisor:** `APP_URL` (`https://compras.carlosero.dev`). El recurso protegido es `${APP_URL}/mcp`; hay un único alcance: `mcp`. Lo de los clientes va fuera de `/api` (`routes/oauth.ts` sobre `server/oauth/`); los datos, en `domain/oauth.ts`.
- **Metadatos** (RFC 8414 y RFC 9728), también en sus variantes con ruta (los clientes las prueban), con CORS abierto para `GET` y `OPTIONS`. El servidor anuncia `authorization_response_iss_parameter_supported` (RFC 9207): cada vuelta al cliente lleva `iss`.
- **Registro dinámico** (RFC 7591): clientes públicos (`none`) y confidenciales (`client_secret_post` / `client_secret_basic`; sin `token_endpoint_auth_method`, `client_secret_basic`, como dice el RFC). `redirect_uris` (1 a 10) en https, o en http solo para `localhost` y `127.0.0.1`, sin fragmento, sin usuario ni contraseña, y sin espacios, caracteres de control ni barras invertidas (se leen de una forma y el parser las entiende de otra: `https://evil.example\@good.example/`). Se guardan y se comparan como texto exacto. El `client_id` es un uuid; el secreto (`cocs_…`) se muestra solo en la respuesta 201. El nombre se guarda en una línea y con 100 caracteres como mucho. Como mucho 10 registros por IP y hora (429 con `Retry-After`). Los errores, `invalid_redirect_uri` o `invalid_client_metadata`.
- **Autorizar:** `GET /oauth/authorize` exige `response_type=code`, un `client_id` registrado, una `redirect_uri` idéntica a una registrada y `code_challenge` con `code_challenge_method=S256` (sin `plain`); acepta `state` (hasta 1000 caracteres), `scope` (solo `mcp`; sin él, `mcp`) y `resource` (RFC 8707: tiene que ser `${APP_URL}/mcp`). Un parámetro repetido no vale. Los errores anteriores a validar la redirección (falta el cliente o no existe, falta la `redirect_uri` o no es una registrada) se muestran en una página de error en español, sin scripts; los posteriores vuelven al cliente con `error` (`invalid_request`, `unsupported_response_type`, `invalid_scope`, `invalid_target`), `state` e `iss`. Si todo está bien, redirige a `/conectar` con los mismos parámetros.
- **Conectar** (`/conectar`, en la SPA): necesita sesión (si no, `/entrar?next=…`; `next` solo admite rutas propias). «Permitir» o «Cancelar» van por `POST /api/oauth/authorize`, que vuelve a validar todo, emite el código y responde `{ redirectTo }`; el cliente navega con `location.assign`, porque la CSP `form-action 'self'` bloquearía que un formulario redirija a otro origen.
- **Token** (`POST /oauth/token`, con CORS abierto como el registro: no usa cookies): el cliente se identifica con su `client_id` (públicos) o además con su secreto. A un cliente confidencial se le acepta el secreto por HTTP Basic o en el formulario, sea cual sea el método con el que se registró; a uno público se le ignora el secreto que mande (no tiene ninguno que probar: lo protege PKCE). `authorization_code` verifica PKCE, `redirect_uri` y cliente; el código dura 60 s y vale una sola vez: si se presenta otra vez, se revoca todo lo emitido a ese cliente para esa cuenta. `refresh_token` rota en cada uso; presentar uno ya rotado revoca igual (por eso los rotados se guardan hasta que caducan). Access: 1 hora; refresh: 90 días. Los errores, en el JSON de RFC 6749 §5.2 (`invalid_client` con 401; `invalid_grant`, `invalid_request`, `unsupported_grant_type`, `invalid_scope` e `invalid_target` con 400), y todo con `Cache-Control: no-store`.
- **Credenciales:** 32 bytes aleatorios en base64url con prefijo (`coc_` código, `coa_` access, `cor_` refresh, `cocs_` secreto de cliente, `cpat_` token personal); en la base solo su SHA-256. No hace falta ningún secreto en el entorno.
- **Apps conectadas:** una por cliente con algún token vivo (sin revocar, sin rotar y sin caducar) de la cuenta. «Desde» es su token más antiguo aún guardado (los rotados cuentan: vienen del mismo «Permitir»), así que rotar no lo mueve; «último uso», el más reciente de sus tokens. **Desconectar** revoca todos los tokens de ese cliente para la cuenta y borra sus códigos sin usar.
- **Revocar a la vez que se emite:** canjear un código y renovar con un refresh token bloquean primero la fila de la cuenta en `users` (`FOR SHARE`) y luego la del código o el token (`FOR UPDATE`); «Desconectar» bloquea la cuenta `FOR UPDATE` antes de revocar, y cambiar la contraseña la bloquea antes de que corra su trigger. Así una revocación espera a la renovación que está en curso (o al revés) y nunca deja vivo el par nuevo que esta inserta, cosa que en READ COMMITTED podría pasar bloqueando solo el token. Siempre en el mismo orden (cuenta, luego códigos o tokens), para que no haya interbloqueos.

## PWA y sin conexión

- **Manifiesto** (vite-plugin-pwa): `name` y `short_name` «Compras», `id` y `start_url` «/», `scope` «/», `display: standalone`, colores del tema, iconos PNG de 192, 512 y 512 *maskable* hechos a partir de `public/favicon.svg`, y `apple-touch-icon` de 180 con las metas de iOS. Los PNG están en `public/` y se rehacen con `npm run icons`, que dibuja el SVG con el Chromium de Playwright (sin librerías de imágenes nativas): el *maskable* y el de iOS van a sangre, con el dibujo dentro del círculo seguro.
- **Service worker** (`generateSW`): precache del build (HTML, JS, CSS, iconos, manifiesto y solo los subconjuntos latinos de la fuente) y *fallback* de navegación a `index.html`, salvo `/api`, `/mcp`, `/oauth` y `/.well-known`. La API nunca se cachea en el service worker: los datos sin conexión los guarda la app. El servidor sirve `sw.js` y el manifiesto con `no-cache`, para que una versión nueva se note.
- **Actualizaciones:** registro en modo *prompt* (`pwa/register.ts`); la app abierta pregunta si hay versión nueva cada hora y al volver a ella. Cuando la hay aparece «Nueva versión · Actualizar» bajo la cabecera de la lista; la app no se recarga sola.
- **Instalar:** en Ajustes, «Instalar» abre el diálogo del navegador cuando lo ofrece (`beforeinstallprompt`, Chrome y Edge); si no, los pasos para Chrome y para iPhone. Dentro de la app instalada (`display-mode: standalone`) dice que ya está instalada. El navegador conserva también su propia forma de ofrecerla.
- **Lista local** (`list/outbox.ts`, sobre `storage.ts`): la última `ListSnapshot` con `products` (`compras:v1:<userId>:list`) y la cola (`compras:v1:<userId>:outbox`), en `localStorage`, guardadas después de cada cambio. Al leerlas se validan con Zod; lo que no encaja se deja de lado, como si no hubiera copia. Si el navegador no deja guardar, la app funciona igual, sin copia.
- **Abrir sin conexión:** se recuerda la última cuenta que entró en el dispositivo (`compras:v1:account`: id y correo; la sesión sigue siendo solo la cookie `HttpOnly`). Con ella, la app abre al instante con esa cuenta y su copia, y el servidor confirma la sesión mientras tanto: si terminó, la página se queda y pide entrar de nuevo (como cuando caduca usándola), sin perder lo pendiente. Sin cuenta recordada y sin red, «Sin conexión» con «Reintentar». «Salir» borra del dispositivo la copia, la cola y la cuenta, aunque no haya red. Al entrar otra cuenta se borra lo de la anterior.
- **Cola de cambios** (`list/store.ts`, con las operaciones puras de `list/ops.ts`): cada cambio se aplica al momento en la interfaz y se guarda como operación (`add` con el id del cliente, `patch` con el estado final, `delete`, `clear`), así que repetir una es inofensivo. Un `patch` lleva también la hora del toque (`at`): enviado horas después, la compra queda con su hora real, y marcar y desmarcar sin señal no deja ninguna. Y lleva cómo quedó el artículo (`item`), por si ya no está en la lista al llegar. Se envían en orden y de una en una, en cuanto se hacen; mientras se carga la lista no sale ninguna, para que una copia anterior no deshaga un cambio. Si no se puede, se reintenta al volver la conexión (`online`), al volver a la app, con cada cambio nuevo y en cada refresco con la app a la vista; si no, tras 1, 2, 5, 10, 20 y 40 s, y luego cada minuto. Una respuesta que no llega entera en 20 s, cuerpo incluido, cuenta como sin conexión, igual que una buena con el cuerpo cortado o que no es JSON (`api.ts`).
- **Ids que cambian:** si lo añadido aquí ya estaba en la lista con otro id (Claude lo añadió antes), la respuesta trae ese artículo, y lo que queda en la cola para el id de aquí pasa al suyo (`answeredIds`, `withIds`). La copia y la cola, ya con los ids nuevos, se guardan a la vez, así que cerrar la app entre medias no pierde nada. Lo mismo pasa en la pantalla si la copia nueva llega antes que la respuesta (`aliases`). `moved` recuerda los ids que tenía lo que se ve, para la ficha abierta, «Deshacer», el resaltado y el foco.
- **Cambios sobre algo que ya no está:** marcar, desmarcar o editar algo que se quitó en otro sitio responde `item: null`. El cambio sale de la cola sin aviso, el artículo se va de la copia y su compra queda en el historial.
- **Errores al enviar:** sin red o con el servidor caído un momento (502, 503, 504 y los 52x de Cloudflare) el cambio espera sin límite y el aviso dice «Sin conexión»; un 408 o 429 espera igual; un 500 se reintenta y a la tercera se descarta con un aviso; un 401 detiene la cola y pide entrar sin perderla; otro 4xx de la app descarta ese cambio y dice por qué (un 404, en silencio). Un 4xx sin el motivo que da siempre la app viene de otro (el proxy, mientras arranca una versión nueva) o llegó cortado: no rechaza nada, así que el cambio espera como sin conexión y solo se descarta, con un aviso, tras 10 intentos y 10 minutos.
- **Avisos** bajo la cabecera: «Sin conexión» (el navegador perdió la conexión o el servidor no responde; mientras el navegador diga que no hay red, el aviso se queda aunque llegue una respuesta que ya venía en camino), «Sin conexión · N cambios por enviar» y «Enviando…» mientras sale lo que esperaba.
- **Lo que se ve** = la última lista del servidor + la cola aplicada encima. Al abrir, primero la copia guardada con su cola; si llega una revisión nueva mientras hay cola, la cola se vuelve a aplicar sobre ella; en un mismo artículo gana el último cambio.
- **Sección al instante:** al añadir, el cliente calcula con `classify` y `products` la sección prevista (`guess`) y pinta el artículo ahí; no la envía, porque decide el servidor, y su respuesta pone la definitiva. Lo que la lista aprende (añadir, mover a mano) se aplica también en local con las mismas reglas, y `products` se vuelve a pedir cuando la lista cambió en otra parte.
- **Sugerencias** (`list/suggest.ts`, puro): mientras se escribe en «Añadir…», hasta 8 nombres de `products` que empiezan como lo escrito al principio de cualquier palabra, sin acentos ni mayúsculas, ordenados por veces y luego por lo más reciente; ninguna si hay una coma o un salto de línea (son varios). Salen de lo que el cliente ya tiene, así que funcionan sin conexión. La elegida se añade tal cual (su nombre no se vuelve a leer) con la cantidad escrita delante: «2 agu» → Aguacates · 2. `AddForm` es un *combobox* de ARIA 1.2: el foco se queda en el campo, `aria-activedescendant` señala la opción elegida con las flechas y un toque o un clic no le quitan el foco.
- **Actualización sola** (`list/sync.ts`): con la app visible, `GET /api/list` con `If-None-Match` cada 15 s y al volver a la app (`visibilitychange`); si hay cambios esperando, primero se envían.
- **Badge:** si existe `navigator.setAppBadge`, el icono de la app instalada muestra cuántos artículos faltan, cuando la lista está cargada; al salir de la cuenta se borra.

## Interfaz: teclado, accesibilidad y pantallas

- **Atajos** (`list/shortcuts.ts`): un solo `keydown` en `document` mientras se ve la lista. `shortcutFor` (pura) traduce la tecla: `/` y `N` → «Añadir…», flechas → fila siguiente o anterior, `E` → ficha, Supr y ⌫ → borrar (con «Deshacer»), `?` → «Atajos de teclado» (`ShortcutsHelp`). No actúa con Ctrl, Cmd o Alt (Mayús sí: `?` y, en muchos teclados, `/` la necesitan), mientras se compone una palabra, si otro ya la atendió, en un campo de texto, un `textarea`, un `select` o un `contenteditable`, ni con un `dialog` abierto o un menú (`role="menu"`). Mantener pulsada una tecla solo repite las flechas. La tecla pierde su efecto normal solo si hizo algo: sin fila a la que ir, las flechas siguen desplazando la página. Espacio no es un atajo: las flechas dejan el foco en la casilla de la fila y Espacio la marca como cualquier botón. La fila «actual» es la que tiene el foco (su casilla o su ⋯); desde la página misma, ↓ va a la primera y ↑ a la última.
- **Foco**: al marcar o borrar con el teclado pasa a la fila siguiente (o a «Comprado» si no queda ninguna); «Deshacer» lo lleva a lo que vuelve. Las casillas y ⋯ muestran un anillo interior; lo demás, el contorno de `:focus-visible`; la sugerencia elegida con las flechas, un anillo (el foco sigue en el campo).
- **Anuncios**: una región `aria-live="polite"` de la lista dice lo añadido («Añadido a Produce: Aguacates»), lo marcado («Pan: comprado»), lo movido de sección y lo que vuelve con «Deshacer» («Pan vuelve a la lista», «3 vuelven a la lista»). Lo que sale en un aviso abajo («Borrado · Deshacer», «ya estaba en la lista») lo lee el `role="status"` del `Toaster`. Los errores de carga van en `role="alert"`.
- **Historial** (`routes/History.tsx` e `history/`):
  - Lo que se ve está en la dirección, así que «atrás» y recargar funcionan: `/historial` (el mes en curso), `?mes=2026-11`, `?producto=Leche` y `?buscar=leche`; en estas dos, `mes` es a dónde se vuelve. Lo que no vale se ignora, y un mes anterior a la primera compra o posterior al actual lleva al actual.
  - No se guarda en el dispositivo. Mientras la pantalla está abierta, `useHistory` conserva cada respuesta: volver a una la muestra al instante y la pide otra vez. Mientras llega otro mes se queda el que se estaba viendo, atenuado (`aria-busy`). El título del mes sale de la respuesta en cuanto la hay: con la app abierta, el mes en curso cambia.
  - Abre la lista de la cuenta y la mantiene al día igual que `List.tsx` (`open` y `keepInSync`), así que lo que esperaba en la cola se envía también desde aquí. Es el mismo almacén, con un solo envío en marcha: pasar de una pantalla a la otra ni repite ni reordena cambios, y solo la que está abierta sigue la conexión.
  - Con cambios en la cola, dice lo mismo que la lista («Sin conexión · 2 cambios por enviar»); «Enviando…» espera 600 ms si no estaban retenidos, porque casi siempre salen antes. Cuando la cola se vacía se vuelve a pedir lo que se ve, y las respuestas de antes quedan anticuadas: una con compras sigue a la vista mientras llega la nueva; una sin ninguna no, ni tampoco si la nueva falla.
  - Al volver a la app (`visibilitychange`) o la señal (el `offline` de la lista, que sabe del evento `online` y de sus propias peticiones), se vuelve a pedir lo que se ve sin tocar la pantalla hasta que llega. Si estaba «Sin conexión», así se recupera solo.
  - Sin red o sin respuesta, «Sin conexión» y «Reintentar», que reintenta también la lista; otro error, «No se pudo cargar el historial». Van en `role="alert"`. Un 401 pide entrar, como en la lista, y luego se pide de nuevo.
  - Las barras son CSS y no se leen (`aria-hidden`): el número va siempre en el texto, y cada fila se oye como se ve («Leche 6 veces, cada 5 días»), sin una etiqueta aparte: así también se puede nombrar con la voz.
  - El foco va al título al abrir un producto o una búsqueda, y a su fila al volver de un producto. En los extremos, las flechas de los meses usan `aria-disabled` y no `disabled`, para no perder el foco. Una región `aria-live="polite"` dice lo que llegó («Noviembre 2026: 23 productos y 41 compras»).
- **Pantallas pequeñas**: objetivos de al menos 44 px (`--tap`) y filas de 54 px; campos con texto de 17 px; márgenes `env(safe-area-inset-*)` en las cuatro direcciones (`viewport-fit=cover`). El teclado del teléfono: `interactive-widget=resizes-content` hace que Chrome en Android encoja la página; iOS no lo admite, así que `ui/viewport.ts` sigue a `visualViewport` y pone en la raíz `--visible-top`, `--visible-height`, `--keyboard-inset` y `data-keyboard` mientras está abierto. Con eso los diálogos se centran en lo que se ve, la hoja inferior se apoya sobre el teclado y los avisos quedan encima. Un zoom con los dedos no cuenta como teclado.
- **Ordenador**: la lista, el historial y Ajustes miden como mucho `--content-width` (640 px); desde 600 px la ficha es un diálogo centrado.
- **Claro y oscuro**: `prefers-color-scheme` en `styles/tokens.css`, `color-scheme: light dark` y dos `<meta name="theme-color">` con `media` (claro `#f6f5f1`, oscuro `#131614`). El manifiesto solo admite un `theme_color` (el claro); con la app abierta manda la meta. Los pares de texto pasan AA (4,5:1) en los dos modos, y los colores de sección, que nunca van solos, pasan 3:1 como elementos gráficos.
- **Menos movimiento**: con `prefers-reduced-motion` las duraciones valen 0 y no hay destello ni giro del indicador de carga.
- **axe** (`tests/e2e/a11y.spec.ts`): Entrar, Crear cuenta (con errores), la lista vacía y llena (con «Comprado» abierto y sugerencias), la ficha, los atajos, el aviso con «Deshacer», el historial (un mes con compras, un producto, y una búsqueda con varios nombres y otra sin resultados), Ajustes y «Conectar», en claro y en oscuro (`emulateMedia`), a 1280 y a 375 px: ninguna infracción seria ni crítica.

## Seguridad

- **Cuentas**: el usuario es el correo, validado (`shared/account.ts`, el mismo en cliente y servidor) y guardado en minúsculas. No se envía ningún correo ni hay recuperación de contraseña: el dueño la cambia en la base con `crypt()` (ver README), y eso cierra las sesiones de esa cuenta y revoca sus tokens personales.
- **Contraseñas**: de 10 a 72 caracteres (72 bytes es el límite de bcrypt), bcrypt con coste 12 (`bcryptjs`, sin módulos nativos). Si el correo no tiene cuenta, se compara igual contra un hash de relleno, para que el tiempo de respuesta no delate qué correos existen.
- **Sesión**: un token aleatorio de 32 bytes en la cookie `compras_session` (`HttpOnly`, `Secure` en producción, `SameSite=Lax`); en la base solo su SHA-256. Dura 30 días y se renueva sola (como mucho una vez al día) mientras se usa.
- **Registro**: abierto salvo con `COMPRAS_SIGNUP=closed`. Como mucho 3 cuentas nuevas por IP y hora.
- **Intentos**: en memoria, por IP (`CF-Connecting-IP` si existe; si no, la dirección del socket) y por cuenta: 5 fallos en 15 min bloquean esa IP 15 min y 10 fallos en 15 min bloquean esa cuenta 15 min. En `/mcp`, tras 60 credenciales rechazadas en 10 min desde una IP (también access tokens de OAuth), las que se rechacen desde ella durante 10 min reciben 429; una credencial válida entra siempre, porque las apps de Claude comparten IP. En `/oauth/register`, 10 registros por IP y hora. Responde 429 con `Retry-After`.
- **CSRF**: bajo `/api`, los métodos que cambian datos exigen `Content-Type: application/json` y, si llega `Origin`, que su host coincida con `Host`. `/mcp` y `/oauth/*` no usan cookies (credenciales en cabecera o PKCE), así que esta regla no se les aplica.
- **Cabeceras**: CSP `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow` y `robots.txt` con `Disallow: /`. Las páginas HTML llevan además `Cache-Control: no-transform`, para que Cloudflare no les añada nada (su *beacon* de Web Analytics, que la CSP bloquearía con un error en la consola). Solo el HTML: en lo demás también le quitaría la compresión, y el servidor no comprime.
- **HTTPS**: Cloudflare pone el certificado y llega al origen por HTTP. Si la cabecera `CF-Visitor` indica `http`, la app redirige (301) a `https`. HSTS solo cuando la petición llegó por https.
- Cuerpo máximo: 256 KB. Nada de secretos, tokens ni correos en los logs.

## Despliegue

- **Coolify** (autoalojado), build pack Dockerfile, puerto 3000, sin volúmenes: todo vive en Postgres. El health check es el `HEALTHCHECK` del Dockerfile contra `GET /api/health`, que también comprueba la base: si la versión nueva no llega a Postgres, Coolify mantiene la anterior.
- **Dominio**: `compras.carlosero.dev`, detrás de Cloudflare en modo proxy (Cloudflare pone el HTTPS y llega al origen por HTTP). Por eso en Coolify el dominio va como `http://compras.carlosero.dev`.
- **Fuente**: este repo público por HTTPS (`https://github.com/carlosero/compras`, rama `main`), sin deploy key ni GitHub App.
- **Despliegues**: nunca automáticos (no hay webhook). Los lanza Claude con el MCP de Coolify, siguiendo la skill `despliega`, cuando el dueño lo pide y cuando el ciclo «trabaja» cierra un issue.
- **Base**: `compras-db`, Postgres 17 (`postgres:17-alpine`) privada, base `compras`. La app la recibe en `DATABASE_URL` (la «Postgres URL (internal)» de la base), que pone el dueño en Coolify. Copia diaria con `pg_dump`; se guardan 14.
- **Imagen**: `node:24-bookworm-slim` multietapa, usuario sin privilegios, `NODE_ENV=production`. Sin módulos nativos, así que no necesita herramientas de compilación.
- Los identificadores de Coolify y los datos del servidor no están en este repo, que es público: viven en `CLAUDE.local.md`, en la máquina del dueño.
- **Verificación en producción**: sin sesión (salud, https, cabeceras, 401 en la API y en `/mcp`, metadatos de OAuth, manifiesto y páginas de entrada). Lo que necesita sesión se prueba en local.

## Variables de entorno

| Variable | Para qué | Desarrollo | Producción |
|---|---|---|---|
| `DATABASE_URL` | conexión a Postgres (obligatoria: sin ella el servidor no arranca) | la de `compose.yaml` (`.env.example`) | la URL interna de `compras-db`; la pone el dueño en Coolify |
| `APP_URL` | origen público de la app: emisor de OAuth y dirección del MCP, que solo atiende a su host (y a `localhost`). Sin ella (o si no es una dirección http/https), `http://localhost:PORT`; en producción el servidor avisa en el log al arrancar | `http://localhost:5173` (la de Vite) | `https://compras.carlosero.dev` (ya puesta en Coolify) |
| `COMPRAS_SIGNUP` | `closed` cierra el registro de cuentas nuevas | abierto | abierto (el dueño puede cerrarlo) |
| `COMPRAS_DEV_EMAIL`, `COMPRAS_DEV_PASSWORD` | cuenta que se crea al arrancar si no existe | las de `.env.example` | se ignoran |
| `PORT` | puerto HTTP | `3000` | `3000` |
| `NODE_ENV` | modo | `development` | `production` (Dockerfile) |

## Pruebas

- **Unitarias** (Vitest): `shared` (`parseEntry`, `itemKey` y `classify` con sus tablas de casos, el diccionario sin palabras repetidas, esquemas, zonas horarias válidas y el día de un momento en ellas, con fin de mes, de año y cambios de hora; los días, meses y periodos del historial, sus textos y «cada cuánto») y cliente (`list/ops` y `list/store` contra un servidor falso: cambios optimistas, orden, reintentos y esperas, descartes, 401, ids que cambian, artículos que ya no están, revisión y fusión con una nueva, «Deshacer», sección prevista y lo aprendido, la hora de cada cambio enviada tal cual aunque salga horas después o tras cerrar la app; cuándo va la cabecera de la zona horaria; el límite de 20 s, también a mitad del cuerpo, y los cuerpos rotos; la copia y la cola guardadas al cerrar y abrir; la sesión con la cuenta recordada; búsqueda de sugerencias).
- **Servidor** (Vitest + `app.request()`): cada archivo migra una base PGlite una vez y cada prueba usa un clon, así que `npm run check` no necesita Docker. Incluye el MCP: el 401 sin credencial, con un token inventado y con uno revocado, el 403 de otro host, el 405, los dos 429 (por cuenta y por IP, que nunca frena una credencial válida), el rechazo de `subscriptions/listen`, el aislamiento entre dos cuentas y cada herramienta (duplicados, sección por id o por etiqueta, nombres parciales, ambiguos o inexistentes, vaciar, `addMissing` con la opción y sin ella, y `purchase_history` con sus periodos, sus límites y lo que no se ha comprado), con un cliente del SDK (`@modelcontextprotocol/client`) contra la app Hono; también `/api/tokens`, la cubeta del límite, `findItem` y `findSection`. Y OAuth: los dos metadatos con sus variantes y CORS; el registro (público, confidencial, `redirect_uri` no permitida o engañosa, metadatos no admitidos, el límite por IP); cada error de authorize, con su página o su vuelta al cliente; el nombre y el host de «Conectar»; «Permitir» y «Cancelar» (sesión, CSRF, revalidación); el token (PKCE incorrecto, otra `redirect_uri`, otro cliente, código caducado, código reutilizado → revocación (también ya caducado), rotación del refresh y su reutilización → revocación, clientes confidenciales por Basic y por formulario, cada error de §5.2); el 401 en `/mcp` con un access token caducado, revocado o inventado; el cambio de contraseña, `/api/connections` (lista, último uso, desconectar), el orden de los bloqueos (cuenta antes que código o token), la limpieza, el aislamiento entre dos cuentas y el flujo completo: registro, sesión, «Permitir», token y `tools/list` con el cliente del SDK.
- **Historial** (también con `app.request()`): `routes/history.test.ts` cubre las dos rutas de consulta (un mes, el actual en la zona de la lista, sin compras, el detalle por nombre y por texto, los meses desde la primera compra, el límite de compras, los parámetros que no valen, sin sesión y dos cuentas). `routes/purchases.test.ts` cubre lo que registra una compra y lo que no (reintentos, «Deshacer»), desmarcar y editar justo antes y a las 12 horas, lo que llega tarde, lo que llega cuando el artículo ya no está, lo que no toca el historial, la zona horaria (la última noche del mes al oeste de UTC, sin zona o con una que no vale, la primera vez y un viaje), el tope, el aislamiento entre dos cuentas y el borrado con la cuenta. `mcp.test.ts` comprueba las compras de `mark_bought` (una sola vez, en el día de la zona de la app, y el margen de 12 horas), y `migrations.test.ts`, que lo comprado antes de la migración queda como compra con su fecha. `offline.test.ts` une la cola real del cliente con el servidor real, sin dobles: lo marcado sin conexión y enviado horas después, las respuestas perdidas, «Deshacer», el reloj adelantado y dos teléfonos a la vez; y lo marcado sin señal que Claude también había añadido, o que se quitó en otro sitio: una sola compra, con la app abierta o cerrada entre medias, con cambios detrás en la cola y con respuestas perdidas o cortadas a mitad del cuerpo.
- **Dominio** (Vitest sobre PGlite, sin pasar por la API): `domain/history.test.ts` cubre las consultas (mes y rango, empates, acentos, plurales y varios textos, menos de tres compras, dos el mismo día, el límite de los 12 meses, un periodo sin compras y dos cuentas), y `domain/list.test.ts`, `markByName` con `addMissing` y sin él (cantidades, un artículo por texto, ambiguos, ids que ya no están, repetidos, la lista llena, la sección aprendida, el día de la compra y dos cuentas).
- **Componentes** (Testing Library + jsdom): piezas con lógica (formularios, campo de añadir con sugerencias, ficha del artículo) y la pantalla de la lista contra un servidor en memoria (`src/client/test/listServer.ts`), con sus atajos de teclado (que no actúan al escribir, con un diálogo abierto ni con modificadores) y sus anuncios. La del historial, con respuestas simuladas: cambiar de mes, «Ver los N», abrir un producto y volver, buscar, sin historial, sin conexión, volver a la app y respuestas que llegan tarde. Y las dos juntas con la cola real (`App.test.tsx`): abrir en el historial con cambios guardados, ir y volver con uno a medio enviar, y perder y recuperar la señal; cada cambio llega una vez y en orden. Aparte, `shortcutFor` y `visibleArea` con sus casos.
- **De punta a punta** (Playwright, Chromium): contra el build de producción y el Postgres de `compose.yaml`, en una base `compras_e2e` que se borra y se crea en cada ejecución. El flujo completo (`flow.spec.ts`), con una cuenta nueva creada desde «Crear cuenta»: añadir varios con cantidades, la clasificación, corregir una sección en la ficha y que al volver a añadirlo vaya directo a la nueva, las sugerencias (con la sección aprendida y con una cantidad delante), marcar, sin conexión y de vuelta, «Quitar comprados», «Vaciar la lista» y «Salir», mirando también el servidor. El aislamiento entre dos cuentas, en dos navegadores: cada una ve solo lo suyo, y con el id real de un artículo ajeno la API responde 404 al cambiarlo y no lo borra. El MCP con un token personal (`mcp.spec.ts`): se crea en Ajustes, `tools/list` y las seis herramientas con `x-api-key`, lo que hacen aparece en la lista en pantalla, y revocado responde 401. El historial (`history.spec.ts`): lo marcado en la lista sale en este mes, su detalle, la búsqueda, y sin conexión, el aviso con lo que falta por enviar, que al volver la señal se envía y sale solo. También sin conexión (`context.setOffline`: los cambios esperan aunque se recargue y se envían al volver; mientras tanto no se mira el servidor, porque con el service worker al mando Chromium puede dejar salir una petición que da por fallida), lo que cambia fuera apareciendo solo, service worker, OAuth y axe. Una ejecución crea como mucho tres cuentas (el límite por IP y hora del servidor): la compartida (`E2E_EMAIL`), la de `accounts.spec.ts` y la del flujo completo. Que Chrome pueda instalarla se comprueba con DevTools (`Page.getInstallabilityErrors`) en un perfil propio y con el Chromium completo: en los contextos de siempre de Playwright Chrome no lo evalúa. La misma suite pasa contra un contenedor de la imagen Docker con `E2E_BASE_URL` (sin servidor propio ni borrado de la base: receta en el README).
- `npm run check` = tipos + lint + pruebas. Tiene que pasar antes de cada commit; la CI de GitHub ejecuta lo mismo en cada push a `main`.
