import type { Sql } from './sql'

/**
 * Schema migrations, applied in order. The list only grows: never edit one
 * that is already deployed, add a new one at the end.
 */
export const MIGRATIONS: readonly string[] = [
  // 1 · pgcrypto: crypt() and gen_salt() let the owner reset a password from psql.
  'CREATE EXTENSION IF NOT EXISTS pgcrypto;',

  // 2 · accounts: the email is the user name; every account has one list.
  // Changing a password (the owner, from psql) ends every open session.
  `CREATE TABLE users (
     id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     email          text NOT NULL UNIQUE
                    CHECK (email <> '' AND email = lower(btrim(email))),
     password_hash  text NOT NULL CHECK (password_hash LIKE '$2_$%'),
     created_at     timestamptz NOT NULL DEFAULT now(),
     last_login_at  timestamptz
   );

   CREATE TABLE sessions (
     token_hash  text PRIMARY KEY,
     user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     created_at  timestamptz NOT NULL DEFAULT now(),
     expires_at  timestamptz NOT NULL
   );
   CREATE INDEX sessions_by_user ON sessions (user_id);
   CREATE INDEX sessions_by_expiry ON sessions (expires_at);

   CREATE TABLE lists (
     id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id     uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
     revision    bigint NOT NULL DEFAULT 0,
     created_at  timestamptz NOT NULL DEFAULT now()
   );

   CREATE FUNCTION on_password_changed() RETURNS trigger
   LANGUAGE plpgsql AS $$
   BEGIN
     DELETE FROM sessions WHERE user_id = NEW.id;
     RETURN NEW;
   END;
   $$;

   CREATE TRIGGER users_password_changed
     AFTER UPDATE OF password_hash ON users
     FOR EACH ROW
     WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash)
     EXECUTE FUNCTION on_password_changed();`,

  // 3 · items: a name appears once per list (by itemKey, whatever its state).
  // The ids come from the client, so a retry does not add twice.
  `CREATE TABLE items (
     id          uuid PRIMARY KEY,
     list_id     uuid NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
     name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
     name_key    text NOT NULL CHECK (name_key <> ''),
     quantity    text NOT NULL DEFAULT '' CHECK (char_length(quantity) <= 30),
     section     text NOT NULL CHECK (section IN ('produce', 'dairy', 'meat', 'aisles')),
     bought_at   timestamptz,
     created_at  timestamptz NOT NULL DEFAULT now(),
     updated_at  timestamptz NOT NULL DEFAULT now(),
     UNIQUE (list_id, name_key)
   );`,

  // 4 · products: what each list learned of the names added to it: the
  // section of the last time (a change by hand, `user`, wins over `auto`),
  // and how often and when, for the suggestions.
  `CREATE TABLE products (
     list_id         uuid NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
     name_key        text NOT NULL CHECK (name_key <> ''),
     name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
     section         text NOT NULL CHECK (section IN ('produce', 'dairy', 'meat', 'aisles')),
     section_source  text NOT NULL CHECK (section_source IN ('auto', 'user')),
     times_added     integer NOT NULL DEFAULT 1 CHECK (times_added >= 1),
     last_added_at   timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (list_id, name_key)
   );`,

  // 5 · personal tokens (cpat_…), for the tools that let you set a header:
  // only their SHA-256 is kept. Changing a password revokes them too.
  `CREATE TABLE personal_tokens (
     id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
     token_hash    text NOT NULL UNIQUE,
     created_at    timestamptz NOT NULL DEFAULT now(),
     last_used_at  timestamptz
   );
   CREATE INDEX personal_tokens_by_user ON personal_tokens (user_id, created_at);

   CREATE OR REPLACE FUNCTION on_password_changed() RETURNS trigger
   LANGUAGE plpgsql AS $$
   BEGIN
     DELETE FROM sessions WHERE user_id = NEW.id;
     DELETE FROM personal_tokens WHERE user_id = NEW.id;
     RETURN NEW;
   END;
   $$;`,

  // 6 · OAuth 2.1, for connecting Claude: the clients that registered, the
  // codes of «Permitir» (60 s, single use) and the access and refresh tokens.
  // Only SHA-256 hashes of the credentials are kept. A used code and a rotated
  // refresh token stay until they expire: presenting one again revokes the
  // whole grant. Changing a password removes the account's codes and tokens.
  `CREATE TABLE oauth_clients (
     client_id                   text PRIMARY KEY,
     client_name                 text CHECK (char_length(client_name) BETWEEN 1 AND 100),
     redirect_uris               jsonb NOT NULL CHECK (jsonb_typeof(redirect_uris) = 'array'),
     token_endpoint_auth_method  text NOT NULL
                                 CHECK (token_endpoint_auth_method IN
                                   ('none', 'client_secret_post', 'client_secret_basic')),
     secret_hash                 text,
     created_at                  timestamptz NOT NULL DEFAULT now(),
     CHECK ((token_endpoint_auth_method = 'none') = (secret_hash IS NULL))
   );

   CREATE TABLE oauth_codes (
     code_hash       text PRIMARY KEY,
     client_id       text NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
     user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     redirect_uri    text NOT NULL,
     code_challenge  text NOT NULL,
     scope           text NOT NULL,
     resource        text,
     expires_at      timestamptz NOT NULL,
     used_at         timestamptz
   );
   CREATE INDEX oauth_codes_by_grant ON oauth_codes (user_id, client_id);
   CREATE INDEX oauth_codes_by_expiry ON oauth_codes (expires_at);

   CREATE TABLE oauth_tokens (
     token_hash    text PRIMARY KEY,
     kind          text NOT NULL CHECK (kind IN ('access', 'refresh')),
     client_id     text NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
     user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
     scope         text NOT NULL,
     expires_at    timestamptz NOT NULL,
     revoked_at    timestamptz,
     rotated_at    timestamptz CHECK (rotated_at IS NULL OR kind = 'refresh'),
     created_at    timestamptz NOT NULL DEFAULT now(),
     last_used_at  timestamptz
   );
   CREATE INDEX oauth_tokens_by_grant ON oauth_tokens (user_id, client_id);
   CREATE INDEX oauth_tokens_by_expiry ON oauth_tokens (expires_at);

   CREATE OR REPLACE FUNCTION on_password_changed() RETURNS trigger
   LANGUAGE plpgsql AS $$
   BEGIN
     DELETE FROM sessions WHERE user_id = NEW.id;
     DELETE FROM personal_tokens WHERE user_id = NEW.id;
     DELETE FROM oauth_codes WHERE user_id = NEW.id;
     DELETE FROM oauth_tokens WHERE user_id = NEW.id;
     RETURN NEW;
   END;
   $$;`,

  // 7 · purchases: what was bought and when. It stays when the item is removed
  // or goes back to pending, so `item_id` is not a foreign key. `bought_on` is
  // the day in the time zone of the list; NULL there: the app has not said it
  // yet, and the days are in UTC. `marked_at` is the moment the device said,
  // even if its clock runs ahead: a retry brings the same. What is bought right now goes in first. The
  // ALTER comes before reading it: it waits for the changes in progress (the
  // previous container is still up) and holds the next ones back.
  `ALTER TABLE lists ADD COLUMN time_zone text;

   CREATE TABLE purchases (
     id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     list_id    uuid NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
     item_id    uuid NOT NULL,
     name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
     name_key   text NOT NULL CHECK (name_key <> ''),
     quantity   text NOT NULL DEFAULT '' CHECK (char_length(quantity) <= 30),
     section    text NOT NULL CHECK (section IN ('produce', 'dairy', 'meat', 'aisles')),
     bought_at  timestamptz NOT NULL,
     bought_on  date NOT NULL,
     marked_at  timestamptz NOT NULL,
     UNIQUE (list_id, item_id, marked_at)
   );
   CREATE INDEX purchases_by_day ON purchases (list_id, bought_on);

   INSERT INTO purchases
     (list_id, item_id, name, name_key, quantity, section, bought_at, bought_on, marked_at)
   SELECT list_id, id, name, name_key, quantity, section, bought_at,
          (bought_at AT TIME ZONE 'UTC')::date, bought_at
   FROM items WHERE bought_at IS NOT NULL
   ORDER BY bought_at, id;`,
]

// Any constant works: it only has to be the same in every copy of the app.
const MIGRATION_LOCK = 51_240_417

/**
 * Brings the schema up to date in one transaction. The advisory lock makes a
 * second container (during a deployment both can be up) wait for the first.
 * Returns how many migrations it applied. The tests pass only the first ones,
 * to put data in the schema as it was.
 */
export async function migrate(
  sql: Sql,
  migrations: readonly string[] = MIGRATIONS,
): Promise<number> {
  return sql.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    await tx.exec(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version     integer PRIMARY KEY,
         applied_at  timestamptz NOT NULL DEFAULT now()
       )`,
    )
    const [row] = await tx.query<{ version: number | null }>(
      'SELECT max(version) AS version FROM schema_migrations',
    )
    const current = row?.version ?? 0
    for (let version = current; version < migrations.length; version++) {
      await tx.exec(migrations[version] as string)
      await tx.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version + 1])
    }
    return Math.max(0, migrations.length - current)
  })
}
