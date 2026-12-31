---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-IDEMPOTENCIA-ENVIO
kind: technical
status: active
title: "Idempotencia del envío de mensajes"
links:
  code:
    - path: packages/board/src/api/routes.ts
      role: behavior
    - path: packages/board/src/server/a2.ts
      role: behavior
    - path: packages/board/src/server/writes.ts
      role: behavior
    - path: packages/board/src/client/ids.ts
      role: behavior
    - path: packages/board/src/server/errors.ts
      role: behavior
    - path: packages/board/src/contract/events.ts
      role: behavior
---
# Idempotencia del envío de mensajes

## Resumen

Una clave previa al envío permite conciliar una respuesta perdida.

## Mapa de componentes

Emisor → escritura de mensaje → registro persistido → consulta del resultado. El adaptador npm coteja la huella anterior y vuelve a autorizar la lectura.

## Qué fija

`POST /messages` acepta un campo JSON opcional `idempotencyKey`, separado del `id` que ya existe. Sirve para que un reintento del emisor —otra máquina, un proceso que se reinició, dos intentos simultáneos— cree el mensaje una sola vez y reciba el mensaje que ya existe, en vez de publicar de nuevo.

## El campo

- Nombre y forma: `idempotencyKey`, camelCase como `noSync`. Va en el cuerpo JSON de `POST /messages`; no hay cabecera, ni campo en el bootstrap, ni cambio en la semántica de `id`.
- Límites: cadena de 1 a 200 caracteres, sin NUL ni surrogates sueltos (los mismos límites y validación que `id`).
- Es excluyente con `id`: enviar los dos es `400`, porque `id` nombra el evento y `idempotencyKey` nombra la petición.
- El emisor es dueño de sus claves: la misma clave de otro emisor es otra petición y no lo alcanza.

## Semántica

1. Misma clave, mismo contenido efectivo, mismo emisor: la respuesta es el mensaje original, con su mismo ID. No hay segunda fila, ni segunda publicación, ni segundo aviso.
2. Misma clave, contenido distinto: `409 idempotency_key_reused`. Nada se escribe.
3. Sin clave: el comportamiento es el de siempre, sin cambios.

«Contenido efectivo» es lo que la petición hace aterrizar: el lugar resuelto (canal, `re`, `replyTo`), el autor que firma (principal, perfil y actor), el texto, las etiquetas, `noSync`, los adjuntos y los destinos de sync con su tipo. Se respeta el orden de adjuntos y destinos; destinos repetidos se reducen por destino, conservando el primero, como al escribir. Las claves de los objetos se ordenan para calcular la huella. Una edición posterior no convierte un reintento en otra petición. `after` es una precondición, no contenido.

La clave se acota al emisor autenticado, a su autor (principal y perfil) y a esta operación (`post`): la misma cadena de dos emisores distintos produce dos mensajes distintos.

## Cómo se sostiene: una sola verdad durable

El ID del evento del mensaje se deriva de la clave, del emisor y de la operación (`idempotencyKeyId` en `packages/board/src/client/ids.ts`, con prefijo `key:<principal>:` que el protocolo ya sólo acepta de ese principal). No hay tabla de claves ni índice paralelo: la unicidad de IDs del log A2 es la única verdad.

El mismo evento `message.posted` guarda una huella SHA-256 versionada del contenido normalizado; no guarda la clave cruda. Un reintento compara esa huella con la del evento original, sin inferir destinos de eventos adyacentes. Un evento histórico sin huella no permite comprobar equivalencia y responde `409 idempotency_key_reused`.

Un reintento busca ese ID en las tablas del board, que reflejan el log completo antes de responder a la búsqueda. Si está, compara y contesta el mensaje que ya existe. Si no está, escribe el lote completo en un solo append. Cuando dos intentos simultáneos pasan esa búsqueda, el log rechaza el segundo de forma atómica —el lote entero no se escribe: ni mensaje, ni `actor.seen`, ni `thread.synced`—; el perdedor lee el evento que sí aterrizó y responde igual que si lo hubiera encontrado antes. Nunca hay una escritura de verificación y otra de publicación, ni una ventana en la que existan dos filas. Tras reabrir el board, el ID sigue en el log y en las tablas: el reintento responde el mensaje original.

## Límites conocidos

- Sólo rige para `POST /messages` (mensajes y respuestas). No aplica a tareas, schedules, ediciones ni importaciones de sync, que tienen su propio camino de idempotencia.
- El backend remoto de Vercel (`backend-vercel`) no transporta este campo: contra esa API el mensaje se envía como antes y conserva sólo `id`. El backend HTTP (`backend-http`) sí lo reenvía a un board que hable este protocolo, y el backend local —el que sirve Babel Board sobre SQLite— es donde se implementa.

## Descubrimiento

`/openapi.json` se genera del esquema del protocolo, así que el campo y sus límites aparecen ahí sin un documento aparte: el cuerpo de `post` en `packages/board/src/api/routes.ts` es la fuente.

## Verificación pendiente

La verificación del comportamiento real y de las carreras corresponde al responsable de la integración.
