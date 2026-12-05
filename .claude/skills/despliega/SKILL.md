---
name: despliega
description: Despliega compras en Coolify y lo verifica. Úsalo cuando el usuario diga «despliega», «deploy», «sube a producción» o «publica», y cuando el ciclo «trabaja» cierra un issue. Coolify no despliega solo (no hay webhook): siempre lo lanza Claude con el MCP de Coolify.
---

# Despliegue de compras

Producción: https://compras.carlosero.dev. En Coolify (MCP `Coolify_MCP`): app `compras` y base `compras-db`. Los identificadores están en `CLAUDE.local.md`; si no lo tienes, encuentra la app con `diagnose_app` (`compras.carlosero.dev`) o `list_applications`.

## 1. Antes

- `git status -sb`: en `main` y sin cambios sin commit. Lo que no está en `main` no se despliega.
- `npm run check` en verde.
- `git push origin main` si hay commits sin subir. Anota el commit: `git rev-parse --short HEAD`.

## 2. Variables

- `env_vars` (`resource: application`, `action: list`, **sin** `reveal`): tienen que existir `DATABASE_URL` y `APP_URL`.
- Si falta `DATABASE_URL`, para y pídele al dueño que copie la «Postgres URL (internal)» de `compras-db` en la variable `DATABASE_URL` de la app `compras` (marcada como secreta). Nunca le pidas el valor ni lo leas.

## 3. Lanzar

- `deploy` con `tag_or_uuid` = uuid de la app, `wait: true` y `timeout_seconds: 900`.
- Si falla: lee el final del log que devuelve (o `deployment` / `logs`), arregla la causa con un commit `fix(despliegue): …` y vuelve al paso 1. Tras dos intentos fallidos, cuéntale al usuario lo que ves antes de seguir.

## 4. Verificar sin sesión

Comprueba lo que ya exista según los issues cerrados:

```bash
curl -sS https://compras.carlosero.dev/api/health                                    # 200 {"ok":true,…}
curl -sSI http://compras.carlosero.dev/ | head -3                                     # 301 a https
curl -sSI https://compras.carlosero.dev/ | grep -iE 'content-security|x-robots|strict-transport'
curl -sS -o /dev/null -w '%{http_code}\n' https://compras.carlosero.dev/api/list      # 401
curl -sS -o /dev/null -w '%{http_code}\n' https://compras.carlosero.dev/manifest.webmanifest      # 200 (desde #9)
curl -sSi -X POST https://compras.carlosero.dev/mcp -H 'content-type: application/json' -d '{}' \
  | grep -i '^www-authenticate'                                                       # Bearer resource_metadata=… (desde #11)
curl -sS https://compras.carlosero.dev/.well-known/oauth-authorization-server         # metadatos (desde #12)
```

Si algo falla, arreglarlo es lo siguiente (`fix(…)`), antes de seguir con otros issues.

## 5. Contar

Una línea al usuario: «Desplegado <commit> en https://compras.carlosero.dev · salud ok».

## Reglas

- Nunca actives el despliegue automático ni webhooks en Coolify, ni toques otras apps o bases del servidor.
- Nunca leas ni muestres secretos (nada de `reveal`), ni crees cuentas o entres en producción.
- La base no se toca desde aquí: las migraciones corren solas al arrancar la app.
