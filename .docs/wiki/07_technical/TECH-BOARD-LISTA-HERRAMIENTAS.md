---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-LISTA-HERRAMIENTAS
kind: technical
status: draft
title: "Lista propia de herramientas de Board (MCP)"
links:
  code:
    - path: apps/babel-board/src/mcp.mjs
      role: behavior
    - path: apps/babel-board/src/server.mjs
      role: behavior
    - path: apps/babel-board/test/mcp.test.mjs
      role: test
---
# Lista propia de herramientas de Board (MCP)

## Resumen

El cliente descubre las herramientas y ejecuta únicamente las permitidas para su sesión.

## Mapa de componentes

Conector → `boardMcp` → operación interna de Board. El catálogo no reemplaza las restricciones de la sesión.

## Qué publica

Con `BOARD_CAVERNA_API=on`, `POST /api/board/mcp` (y `/mcp`) responde `initialize`, `ping`, `tools/list` y `tools/call`, para que un conector común ofrezca Board sin código propio. Apagado, la ruta no existe.

El [candidato npm](TECH-BOARD-NPM-CANDIDATO.md) ofrece 50 herramientas en el banco de ensayo. No es el catálogo en producción. `board-operations.mjs` distingue rutas HTTP públicas de las que se despachan sólo desde MCP. Cada herramienta declara `readOnlyHint` y frases en español e inglés en `_meta["com.contedi/intenciones"]`. La [comparación con vb](TECH-BOARD-CLI-MCP.md) separa equivalencia parcial y funciones que requieren un entorno autorizado.

### Retomar una entrega

1. Buscar con `board_find_related({channel:"equipo",goal:"12"})`: coincide con la etiqueta `117,12`, pero no con `112`. La relación directa apunta al recurso relacionado y la inversa a los hilos que lo declaran. Las necesidades de la tarea se leen del estado, no del texto. Usa un canal explícito, hasta cuatro páginas de cien registros por lista y hasta 128 lecturas por despacho. Consultar `complete`, `issues` y `omitted`; la lectura no es una instantánea atómica ni una prueba de ausencia.
2. Leer `board_task({id:"42"})` para obtener ficha vigente (última respuesta con etiqueta `card` o raíz), revisión y estado. Para una vista más completa usar `board_work_context` con el mismo argumento. Distingue titular, asignación y reserva sin devolver su secreto. Da causa, dependencias, cinco entradas recientes y hasta veinte decisiones, veinte respuestas y veinte referencias. No interpreta un comentario como aprobación: sólo `kind=decision`, `kind=reply|answer` y `kind=next` alimentan esos campos. Leer el hilo para completar texto y revisar los omitidos.
3. Comprobar nuevamente estado, titular, revisión y reserva antes de actuar. La consulta no toma la tarea ni transfiere su reserva. Una entrega no se cierra por una respuesta lateral. `board_edit` exige revisión; al encontrar conflicto volver a leer antes de decidir.

El cursor personal de Inbox, el de eventos de canal, la transición a disponible, marcar como leído y aceptar un efecto son hechos distintos.

## Permisos

- Sólo admite el token Caverna de una persona, con la audiencia `<origen>/api/board`; Access y los equipos no entran.
- Cada llamada se ejecuta por la misma ruta de Board con la identidad ya verificada: valen las mismas ACL, membresía y políticas. No agrega permisos.
- La lista es la misma para `board:read` y `board:write`, porque el conector la lee con un token de lectura y pide escritura sólo al llamar una herramienta que no es de lectura. La llamada exige el permiso de la herramienta.

## Reintentos

`board_post` exige una clave conocida antes del envío: exactamente una de `id` o `idempotencyKey`, alias anterior. Devuelve `_meta.id`. Si se pierde la respuesta, consultar `board_post_status` y verificar el hilo antes de repetir sin cambios. Una clave gastada con contenido distinto devuelve conflicto. Para tareas y lotes persistir igualmente `id` de antemano; la compatibilidad de una clave generada por el servidor no resuelve una respuesta perdida.

## Observación en ensayo

Con `BOARD_TEST_OBSERVATIONS=on` se conserva una observación local por despacho autenticado, no por lectura interna. Se registran una referencia opaca, servicio, versión, entorno, herramienta pública o categoría genérica, banda de latencia y clase del resultado. Sin argumentos, contenido ni identidad. Esta prueba no envía a PostHog. Un receptor caído no repite la operación. La emisión real y la conciliación de pérdidas con el destino todavía requieren comprobación.

## Pendiente fuera de este repositorio

Registrar el recurso en Caverna y sumar Board a la configuración de apps del conector. El banco de `mcp.test.mjs` usa emisor, claves y datos sintéticos: no acredita Caverna, el conector ni producción.
