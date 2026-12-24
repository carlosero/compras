---
name: trabaja
description: Ciclo de desarrollo de compras. Úsalo cuando el usuario diga «trabaja», «sigue», «continúa», «dale», «avanza», «a trabajar» o «/trabaja», cuando pregunte por dónde va el desarrollo, o cuando diga que ya hizo su parte del cierre de la v1, el #15 (crear su cuenta, instalar la app, conectar Claude), o pregunte por él. Lee el estado en los issues de GitHub (carlosero/compras, milestone actual), retoma o toma el siguiente issue, lo implementa con pruebas, hace commit y push a main, lo despliega con la skill despliega y sigue con el siguiente, hasta que la versión esté desplegada y verificada en Coolify.
---

# Ciclo «trabaja»

El avance vive en GitHub, no en la conversación: repo `carlosero/compras`, milestone `v2` (aquí, «el milestone actual»; no tiene issue de mapa). Cada issue cerrado deja `main` en buen estado y desplegable.

Si el usuario solo pregunta por dónde vamos, haz el paso 1 y responde con un resumen. No empieces a trabajar hasta que lo pida.

Del milestone `v1` solo quedan abiertos el #15 (su cierre, que espera al usuario) y el #1 (su mapa). Al decir «trabaja» no se toman, aunque el #15 tenga la etiqueta `en-curso`. Si el usuario dice que ya hizo su parte del #15, o pregunta por él, haz los puntos 1 a 3 del paso 1 y ve a «Pendiente: el cierre de la v1», en el paso 6.

## 1. Orientarse

1. Lee `CLAUDE.md` y `CLAUDE.local.md` (lo privado: Coolify y proyectos de referencia en esta máquina; no está en el repo).
2. `git status -sb`: tienes que estar en `main`. Si hay cambios sin commit, vienen de una sesión anterior. Si corresponden al issue `en-curso` del milestone actual, sigue con ellos; si no sabes de dónde salen, pregunta antes de tocarlos.
3. `git pull --rebase origin main`.
4. Estado de los issues del milestone actual:

   ```bash
   gh issue list --milestone v2 --state all --limit 100 --json number,title,state,labels \
     --jq 'sort_by(.number)[] | "#\(.number)\t\(.state)\t\([.labels[].name] | join(","))\t\(.title)"'
   ```

5. CI: `gh run list --branch main --limit 3`. Si la última ejecución falló, arreglarla va primero (commit `fix(ci): …`).
6. Elige qué hacer, solo con los issues de esa lista:
   - el issue con la etiqueta `en-curso`, si hay uno (lee sus comentarios: ahí está lo avanzado);
   - si no, el abierto de número más bajo cuyas dependencias («Depende de») estén todas cerradas;
   - si todo lo abierto está `bloqueado`, pregúntale al usuario lo que dice el último comentario del issue;
   - si no queda ninguno abierto, ve al paso 6.
7. Dile al usuario en una línea dónde estás: «Voy con #N · título (X de Y cerrados)».

## 2. Empezar un issue

- `gh issue edit N --add-label en-curso` y un comentario corto con el plan (2 a 4 líneas).
- Lee el issue completo y las secciones de `docs/SPEC.md` y `docs/ARCHITECTURE.md` que toque. La referencia visual es `docs/boceto.html`.
- Si `CLAUDE.local.md` señala un proyecto de referencia para esa parte, léelo y reutiliza lo que sirva, adaptado a compras: nombres, rutas y textos propios, y nada que nombre al otro proyecto.
- Antes de suponer la API de una librería, consulta su documentación actual (context7).

## 3. Implementar

- Sigue las convenciones de `CLAUDE.md`. Escribe primero las pruebas de la lógica pura (`src/shared`, la cola del cliente) y de la API.
- Si una decisión cambia la especificación o la arquitectura, actualiza `docs/` en el mismo commit y cuéntalo en el issue.
- Si algo solo lo puede decidir o hacer el usuario (un acceso, una variable en Coolify, una preferencia de producto): pon la etiqueta `bloqueado`, comenta la pregunta concreta en el issue y házsela al usuario. Mientras tanto, si hay otro issue desbloqueado, sigue con ese.
- Si descubres trabajo necesario que no está en ningún issue, crea uno en el milestone actual en lugar de meterlo a escondidas en otro.

## 4. Verificar (definición de hecho)

- Se cumplen todos los criterios de aceptación del issue.
- `npm run check` pasa en verde.
- Si toca la interfaz: arranca la app (`preview_start` con `compras-dev`), revisa los criterios en el navegador interno a 375 px de ancho y en escritorio, y mira la consola. Entra con la cuenta de desarrollo de `.env.example`.
- Si el issue lo pide: `npm run e2e`.
- Repo público: antes de cada commit, revisa `git diff --cached`. Nada personal (ver «Repo público» en `CLAUDE.md`).

## 5. Cerrar el issue

- Commits en `main`, en español: `feat(lista): marcar como comprado (closes #N)`. El último commit del issue lleva `(closes #N)`.
- `git push origin main`.
- Comentario de cierre en el issue: qué se hizo, cómo se verificó y notas para después. Quita la etiqueta: `gh issue edit N --remove-label en-curso`. Comprueba que el issue quedó cerrado.
- Despliega con la skill `despliega` (desde el #4; antes no hay nada que desplegar). Mientras Coolify compila puedes empezar el siguiente issue, pero confirma que el despliegue terminó bien antes de cerrar otro.
- Una línea al usuario: «Cerrado #N · título. Sigo con #M».
- Vuelve al paso 1.6 sin esperar al usuario.

Solo dejas de encadenar issues si el usuario te interrumpe, si todo lo que queda está bloqueado o si llegas al cierre. Si tienes que parar a mitad de un issue, no subas trabajo roto a `main`: deja los cambios en el árbol de trabajo y comenta en el issue lo avanzado y lo que falta.

## 6. Cierre: la versión está lista cuando…

- todos los issues del milestone actual están cerrados;
- el último despliegue quedó verificado (ver la skill `despliega`).

Entonces cierra el milestone con un resumen y dile al usuario «Listo», con la URL y qué probar primero. Si el usuario vuelve a decir «trabaja» con el milestone ya cerrado, dile que esa versión está lista y propón la siguiente a partir de «Fuera de alcance» en `docs/SPEC.md`. Cuando la apruebe y tenga su milestone, cambia el nombre del actual en esta skill (la introducción y el comando del paso 1), en `CLAUDE.md` y en `README.md`.

### Pendiente: el cierre de la v1

Va aparte del milestone actual: ninguno de los dos espera al otro. Lee el #15 con sus comentarios. La v1 está lista cuando…

- todos los issues del milestone `v1` están cerrados, salvo el #1 y el propio #15;
- el despliegue final quedó verificado (ver #15 y la skill `despliega`);
- el usuario confirmó que creó su cuenta en producción, instaló la app y conectó Claude (pregúntale lo que no haya dicho: tú no entras en producción). Si conectó Claude, ya tiene cuenta.

Si falta algo, dile qué y deja el #15 abierto. Si está todo, cierra el #15 (comentario de cierre y sin las etiquetas `bloqueado` y `en-curso`), el #1 y el milestone `v1` con un resumen, y dile al usuario «Listo», con la URL y qué probar primero. Después quita de esta skill y de `CLAUDE.md` lo que habla de este cierre.

## Reglas fijas

- Nunca pidas ni escribas en el chat, en el repo ni en los logs secretos de producción: contraseñas de cuentas, tokens ni la `DATABASE_URL`.
- En producción no se crean cuentas ni se entra desde las herramientas: se verifica sin sesión. Lo que necesita sesión se prueba en local.
- Coolify no despliega solo, y así se queda: no actives webhooks ni el despliegue automático.
- No borres `console.log` con textos en MAYÚSCULAS.
- No cambies el stack de `docs/ARCHITECTURE.md` sin anotarlo allí y en el issue.
