# compras · especificación

> La v1 se definió el 2026-12-05; la v2 añade el historial de compras. El avance se sigue en GitHub: milestone `v2`.
> Referencia visual: [`docs/boceto.html`](boceto.html) (descárgalo y ábrelo en el navegador).

## Qué es

compras es una lista de compras personal. Escribes lo que hace falta («leche», «2 aguacates», «pechuga de pollo») y la lista lo ordena sola por secciones de la tienda: **Produce**, **Dairy**, **Carnes** y **Pasillos**. En la tienda vas tocando lo que ya echaste al carrito.

Se instala como app desde Chrome (en el ordenador y en el teléfono), aguanta la mala señal dentro de la tienda y también se maneja hablando con Claude, a través de su servidor MCP: «añade huevos y café», «¿qué me falta de Dairy?», «ya compré la leche», «¿cuánto café compré este mes?», «vacía la lista».

Cada persona tiene su cuenta (correo y contraseña) y su lista. Vive en el servidor del dueño (Coolify), en https://compras.carlosero.dev.

## Principios

1. **Rápida.** Añadir es escribir y pulsar Intro; marcar es un toque. Nada se interpone entre acordarte de algo y apuntarlo.
2. **Ordenada como la tienda.** Las secciones siguen el recorrido de la tienda, para no volver atrás por algo olvidado.
3. **Hecha para la tienda.** Filas grandes, se usa con una mano y no falla aunque no haya señal.
4. **Privada.** Cada cuenta ve solo su lista. Sin analítica, sin servicios de terceros, sin indexación.

## Secciones

| Sección | Qué va ahí | Ejemplos |
|---|---|---|
| **Produce** | frutas, verduras, hierbas frescas, flores y plantas | aguacate, plátano, tomate, cilantro, lechuga · avocado, banana, onion |
| **Dairy** | leche y bebidas vegetales, yogur, quesos, mantequilla, crema y huevos | leche, yogur, queso, huevos · milk, cheese, eggs |
| **Carnes** | res, cerdo, aves, pescado, mariscos y embutidos | pollo, carne molida, chuleta, salmón, camarón, tocino · chicken, ground beef |
| **Pasillos** | todo lo de los estantes: despensa, bebidas, panadería, congelados, limpieza e higiene | arroz, café, pan, cereal, helado, detergente, papel de baño · rice, coffee |

- La lista siempre sigue ese orden. Las secciones vacías no se muestran.
- **Pasillos** es la sección por defecto: lo que la lista no reconoce va ahí, y moverlo es un toque.
- Las secciones y su orden son fijos.

### Clasificación automática

Al añadir un artículo, compras elige su sección así:

1. **Lo que ya sabe de ti.** Si ese artículo ya estuvo en tu lista, va a la sección que tenía la última vez. Si alguna vez lo cambiaste de sección a mano, tu corrección manda.
2. **Su diccionario.** Un diccionario propio de palabras y frases en español y en inglés. No distingue mayúsculas, acentos ni plurales («Plátanos» = «platano»). En una frase decide la palabra principal: «jugo de naranja» va a Pasillos (por «jugo»), «pechuga de pollo» a Carnes y «orange juice» a Pasillos (por «juice»). Un sabor no manda («yogurt fresa» va a Dairy), y lo enlatado, congelado o en polvo va a Pasillos («fresas congeladas», «atún en lata»).
3. **Si nada coincide**, Pasillos.

Mover un artículo de sección le enseña a la lista: la próxima vez irá directo a la nueva. Todo pasa en el servidor y en el propio teléfono, sin IA ni servicios externos. Cuando Claude añade algo puede indicar la sección; si no la indica, se usa esta misma clasificación.

## Artículos

- **Nombre** (hasta 80 caracteres) y **cantidad** opcional (texto libre, hasta 30: «2», «1 galón», «500 g»).
- Al escribir, una cantidad al principio o un «x2» al final se separan solos: «2 aguacates» → Aguacates · 2; «1 galón de leche» → Leche · 1 galón; «tortillas x3» → Tortillas · 3. También con medios: «un kilo y medio de carne molida» → Carne molida · 1 kilo y medio; «1 1/2 kg de arroz» → Arroz · 1 1/2 kg.
- Se pueden añadir varios a la vez, separados por comas o saltos de línea: «leche, huevos, 2 aguacates».
- **Sin duplicados.** Si añades algo que ya está pendiente, no se repite: se resalta y, si trae otra cantidad, se actualiza. Si ya estaba comprado, vuelve a pendiente.
- **Estado:** pendiente o comprado. Lo comprado se queda tachado al final hasta que lo quitas.

## Pantallas

### Entrar (`/entrar`) y Crear cuenta (`/registro`)

- **Entrar:** correo y contraseña, y un enlace a «Crear cuenta» (si el registro está abierto). El mismo mensaje sirve para un correo sin cuenta y para una contraseña equivocada.
- **Crear cuenta:** correo, contraseña (al menos 10 caracteres) y repetirla. Avisa de que no hay forma de recuperarla. Al crearla, entras directamente con tu lista vacía. No se envía ningún correo. Si el registro está cerrado, lo dice y enlaza a «Entrar».

### La lista (`/`)

```
┌─────────────────────────────────────┐
│ Compras            6 por comprar  ⋯ │
│ ┌─────────────────────────────┐  ＋ │
│ │ Añadir… (leche, 2 aguacates)│     │
│ └─────────────────────────────┘     │
│ ● PRODUCE · 2                       │
│   ○ Aguacates                 2   ⋯ │
│   ○ Cilantro                      ⋯ │
│ ● DAIRY · 1                         │
│   ○ Leche               1 galón   ⋯ │
│ ● CARNES · 1                        │
│   ○ Pechuga de pollo              ⋯ │
│ ● PASILLOS · 2                      │
│   ○ Café                          ⋯ │
│   ○ Papel de baño                 ⋯ │
│ ▸ COMPRADO · 3     Quitar comprados │
└─────────────────────────────────────┘
```

- **Añadir…** arriba, siempre a mano. Mientras escribes sugiere lo que ya añadiste antes, con su sección («en la lista» si ya está pendiente). Con las flechas eliges una e Intro la añade (sin elegir ninguna, Intro añade lo escrito); en el teléfono, un toque. Esc las cierra. La cantidad escrita delante se conserva: «2 agu» → Aguacates · 2.
- **Secciones** en orden, cada una con su color y cuántos artículos le quedan. Dentro de cada sección, por orden de llegada.
- **Tocar una fila** la marca como comprada: se tacha y baja al grupo «Comprado», plegado al final. Tocar una comprada la devuelve a pendiente.
- **⋯ en la fila** abre la ficha del artículo (hoja inferior en el teléfono, diálogo en el ordenador): nombre, cantidad, sección (cuatro botones) y «Borrar». Cambiar la sección enseña a la lista.
- **Borrar** quita el artículo y muestra «Borrado · Deshacer» durante 5 segundos.
- **Quitar comprados** borra todo lo comprado, con «Deshacer» igual que al borrar.
- **Menú ⋯** de arriba: «Vaciar la lista» (con confirmación: borra pendientes y comprados), «Historial», «Ajustes» y «Salir».
- **Lista vacía:** invita a añadir lo primero y recuerda que también puedes pedírselo a Claude.
- Un aviso discreto bajo la cabecera cuando hace falta: «Sin conexión», «Sin conexión · 3 cambios por enviar», «Enviando…», «Nueva versión · Actualizar».
- **Con el teclado** (en el ordenador): `/` o `N` lleva a «Añadir…»; las flechas arriba y abajo recorren la lista; Espacio marca o desmarca; `E` abre la ficha; Supr (o ⌫) borra, con «Deshacer»; `?` muestra los atajos (también en el menú ⋯ cuando hay ratón o trackpad). Ninguna tecla suelta actúa mientras escribes en un campo, con un diálogo o un menú abierto, ni con Ctrl, Cmd o Alt.

### Historial (`/historial`)

Lo que más compras cada mes y, al tocar un producto, cuándo lo compraste y cada cuánto. Qué cuenta como compra y cómo se calcula está en «Historial de compras».

```
┌─────────────────────────────────────┐
│ ‹ Lista                             │
│ Historial                           │
│ ┌─────────────────────────────┐     │
│ │ Buscar un producto          │  ⌕  │
│ └─────────────────────────────┘     │
│ ‹         Noviembre 2026          › │
│       23 productos · 41 compras     │
│ LO QUE MÁS COMPRASTE                │
│   Leche        ██████████         6 │
│                cada 5 días          │
│   Huevos       ███████            4 │
│                cada 8 días          │
│   Café         ███                2 │
│                la última, el 3 de…  │
│   Ver los 23                        │
└─────────────────────────────────────┘
```

- **El mes:** abre en el actual. Las flechas van de mes en mes, entre el de la primera compra y el actual. Arriba, cuántos productos distintos y cuántas compras.
- **Lo que más compraste:** por veces y, a igualdad, lo comprado más recientemente primero. Cada fila lleva una barra del color de su sección, las veces y cada cuánto; si aún no hay para un promedio, la última vez o, en un mes pasado, la última de ese mes («la última, el 3 de noviembre»). Salen los 10 primeros y «Ver los N» muestra el resto. Una nota al pie recuerda que cada cuánto es el promedio de los últimos 12 meses hasta hoy, también al mirar un mes antiguo.
- **Un producto** (al tocar su fila): su sección, las veces en total, cada cuánto, la última vez, las veces por mes de los últimos 12 meses (sin los anteriores a la primera compra de la lista: antes no se guardaba nada) y cada compra con su día y su cantidad (las 200 últimas; si hay más, lo dice). Al volver, sigues en el mes y en la fila donde estabas.
- **Buscar un producto:** una o varias palabras enteras de su nombre, sin importar mayúsculas, acentos ni plurales, en todo el historial. Abre ese mismo detalle. Si son varios productos, las cifras son de todos juntos y lo dice; debajo salen uno por uno, y al tocar uno se ven solo las suyas.
- **Sin nada que mostrar:** si aún no hay historial, explica que lo que marques como comprado en la lista aparecerá aquí. Un mes sin compras y una búsqueda sin resultados también lo dicen. Con cambios de la lista por enviar no dice que no hay historial: «Todavía no hay compras este mes, sin contar lo que falta por enviar».
- **Sin conexión:** «El historial necesita señal. La lista sigue funcionando sin ella», con «Reintentar»; al volver la señal se recupera solo.
- **Lo marcado en la lista que aún no se envió** se envía también desde aquí y luego sale en el historial. Mientras tanto lo dice igual que la lista: «Sin conexión · 2 cambios por enviar», «Enviando…».
- Al volver a la app o al volver la señal, se pone al día lo que se está viendo.

### En todas las pantallas

- Pensadas para una mano: objetivos táctiles de al menos 44 px, márgenes que respetan la muesca y la barra de inicio del iPhone, y campos con texto de 16 px o más (iOS no hace zoom al escribir). La ficha y los diálogos quedan por encima del teclado del teléfono.
- En el ordenador la lista no pasa de unos 640 px de ancho y la ficha es un diálogo centrado.
- Claro u oscuro según el sistema, con la barra del navegador a juego. Contraste AA en los dos.
- Accesible: casillas y encabezados con su nombre, foco siempre visible, y un lector de pantalla oye lo que pasa al añadir, marcar y deshacer. Si el sistema pide menos movimiento, no hay animaciones.

### Ajustes (`/ajustes`)

- **Cuenta:** tu correo y «Salir».
- **Instalar la app:** botón «Instalar» si el navegador ofrece la instalación; si no, los pasos (Chrome: menú ⋮ → Enviar, guardar y compartir → Instalar página como app; iPhone: Compartir → Añadir a pantalla de inicio).
- **Conectar con Claude:** la dirección del servidor MCP, `https://compras.carlosero.dev/mcp`, con botón «Copiar», y los pasos: en Claude (web, escritorio o teléfono) → Ajustes → Conectores → Añadir conector personalizado → pegar la dirección → Conectar → «Permitir» en compras.
- **Apps conectadas:** las que aprobaste (nombre, desde cuándo, último uso), cada una con «Desconectar».
- **Tokens personales** (para Claude Code u otras herramientas que dejan poner una cabecera): crear uno con un nombre (se muestra una sola vez, junto al comando listo para copiar), lista con el último uso y «Revocar».

### Conectar una app (`/conectar`)

Cuando Claude pide acceso: «Claude quiere usar tu lista de compras» y lo que podrá hacer: ver lo que falta y lo comprado, ver el historial de lo que has comprado, añadir artículos, marcarlos como comprados, y quitar artículos y vaciar la lista. Botones «Permitir» y «Cancelar», y con qué cuenta entraste. Si no hay sesión, primero «Entrar» y luego vuelve aquí.

## Con Claude (MCP)

| Herramienta | Qué hace | Ejemplo |
|---|---|---|
| `list_items` | lo que hay en la lista: solo lo pendiente (por defecto); lo comprado o todo, solo si lo preguntas; entera o de una sección | «¿qué me falta?», «¿qué falta de Dairy?» |
| `add_items` | añade uno o varios, con cantidad y sección opcionales (si no, la automática) | «añade huevos, café y 2 aguacates» |
| `mark_bought` | marca como comprados, o los devuelve a pendientes; lo que ya compraste sin tenerlo en la lista, lo apunta como comprado | «ya compré la leche y el pan», «compré café» |
| `remove_items` | quita artículos concretos | «quita el cilantro» |
| `clear_list` | quita lo comprado o vacía la lista entera | «limpia lo comprado», «vacía la lista» |
| `purchase_history` | consulta el historial, sin cambiar nada: lo más comprado de un periodo (por defecto, este mes) o el detalle de un producto (por defecto, en todo el historial) | «¿qué fue lo que más compré en noviembre?», «¿cada cuánto compro mantequilla?» |

- Claude se refiere a los artículos por su nombre (sin importar mayúsculas, acentos ni plurales). Basta con parte del nombre si solo un artículo la tiene («cilantro» para «Cilantro fresco»). Si un nombre no está o es ambiguo, la herramienta no cambia nada de eso y lo dice, con los candidatos. La única excepción es lo que dices que ya compraste sin que estuviera en la lista (ver «Historial de compras»); un nombre ambiguo no se apunta nunca.
- Claude no menciona lo comprado ni el historial si no le preguntas por ello: al añadir algo que estaba comprado, vuelve a pendiente y la respuesta solo dice que se añadió.
- Lo que hace Claude aparece solo en la app abierta en unos segundos.
- Se conecta con OAuth desde Claude en la web, el escritorio y el teléfono (conector personalizado), o con un token personal desde Claude Code.

## En la tienda, sin señal

- La app instalada abre aunque no haya conexión, con la última cuenta que entró en ese teléfono, y muestra la última lista que vio.
- Marcar, añadir, editar y borrar funcionan sin conexión: los cambios esperan en el teléfono (aunque se cierre la app) y se envían solos al volver la señal.
- Si mientras tanto la lista cambió en otro sitio (por ejemplo, Claude añadió algo), se juntan las dos cosas; si los dos tocaron el mismo artículo, gana el último cambio.
- Si añades sin señal algo que Claude ya había añadido, queda uno solo, con lo que le hiciste después (marcarlo, editarlo o borrarlo).
- Si marcas algo sin señal y mientras tanto se quitó de la lista en otro sitio, no vuelve a la lista, pero la compra queda en el historial.
- Con conexión y la app a la vista, la lista se actualiza sola.
- El historial sí necesita señal: no se guarda en el teléfono. Lo que marques sin ella entra en él al enviarse.

## Historial de compras

Cada vez que marcas algo como comprado, en la app o a través de Claude, queda guardada una compra: qué, cuánto, de qué sección y cuándo. Se consulta en la app, en «Historial» (ver «Pantallas»), o preguntándole a Claude:

- **Lo más comprado de un periodo** («¿qué fue lo que más compré en noviembre?»): este mes si no dices otro, un mes cualquiera o de un día a otro. De cada producto, su sección, cuántas veces, la última y cada cuánto. En un empate va primero lo comprado más recientemente.
- **Un producto** («¿cuánto café compré este mes?»): en todo el historial o en un periodo. Junta todos los nombres que llevan esa palabra («Café» y «Café molido»), sin importar mayúsculas, acentos ni plurales; también puede juntar varias palabras, como «café» y «coffee». Si son varios, da de cada uno las veces, la última y cada cuánto, y después el total de todos juntos: «Mantequilla» y «Mantequilla de maní» no son lo mismo. Da también las veces por mes (hasta 12 meses) y las últimas compras con su día y su cantidad.
- **Se cuentan veces, no unidades.** Cada compra vale 1, aunque fueran «3 bolsas»: la cantidad es texto libre y solo se muestra.
- **Cada cuánto** es el promedio de días entre las compras de los últimos 12 meses, sea cual sea el periodo por el que preguntes: va de la primera a la última y no dice que se siga comprando a ese ritmo. Hace falta haberlo comprado en tres días distintos: dos compras el mismo día cuentan aquí como una.
- Si la respuesta de Claude no cabe entera (más de 30 productos o de 50 compras), dice cuánto quedó fuera.

Y así se guarda:

- **«Compré café» cuenta aunque no estuviera en la lista.** Claude lo apunta ya comprado: queda en «Comprado» y en el historial, en la sección que le toca y con su cantidad si la dices («compré 2 cafés»). Si el nombre coincide con varios artículos de la lista, o no queda claro que sea un solo artículo («arroz, 1 kg», «una docena»), no apunta nada y lo dice.
- **Se corrige durante 12 horas.** Si desmarcas algo antes, fue un error y esa compra se borra; si cambias su nombre, su cantidad o su sección mientras sigue comprado, la compra cambia también. Pasadas las 12 horas el historial se queda como está: desmarcar es que hace falta otra vez.
- **Limpiar la lista no lo toca.** Volver a añadir algo comprado, «Borrar», «Quitar comprados» y «Vaciar la lista» dejan sus compras guardadas, y «Deshacer» no las repite.
- **Cuenta la hora del toque.** Lo que marcas sin señal queda con la hora en que lo tocaste, no con la hora en que se envía. Cuenta una sola vez, aunque el envío se repita o Claude también lo marcara antes de quitarlo de la lista.
- **El día es el de donde está tu teléfono:** lo comprado la última noche del mes cuenta en ese mes, y lo ya guardado no cambia de día si luego viajas. Lo que marca Claude usa la última zona horaria que dijo la app.
- Lo que ya estaba en «Comprado» al llegar esta función entra como primeras compras, con su fecha.

## Privacidad y datos

- Una cuenta por persona: el correo es el usuario y la contraseña se guarda con bcrypt. Sesiones de 30 días que se alargan mientras se usan; «Salir» la cierra y borra del teléfono la copia de la lista y lo que estuviera por enviar.
- Sin correos de ningún tipo: compras no usa ningún servicio de correo (ni verificación, ni códigos, ni enlaces, ni recuperación de contraseña). Cada persona recuerda su contraseña; si alguien la pierde, el dueño la cambia en la base (receta en el README).
- De cada compra se guarda qué, cuánto, la sección y cuándo, y de tu teléfono, su zona horaria (por ejemplo, `America/New_York`; nunca la ubicación), para saber en qué día cae. Como mucho 50 000 compras por lista: al pasarse, se borran las más antiguas. Si se borra la cuenta, se borran con ella.
- Las sesiones, los tokens personales y los de OAuth se guardan solo como hash.
- Datos en un Postgres del propio servidor (Coolify), con copia diaria automática (se guardan 14).
- La web no se indexa y no hace peticiones a terceros (las fuentes son propias).

## Fuera de alcance (ideas para después)

- Compartir una lista con otra persona de la casa.
- Varias listas o tiendas, con secciones propias o en otro orden.
- Precios, presupuesto y cupones.
- Avisos (por ejemplo, al llegar a la tienda) y listas que se repiten.
- De una receta a la lista; escanear códigos de barras o fotos.
- Clasificación con IA.
