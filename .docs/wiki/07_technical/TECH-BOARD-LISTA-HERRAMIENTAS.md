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

## Qué publica

Con `BOARD_CAVERNA_API=on`, `POST /api/board/mcp` (y `/mcp`) responde `initialize`, `ping`, `tools/list` y `tools/call`, para que un conector común ofrezca Board sin código propio. Apagado, la ruta no existe.

Cada herramienta es una ruta que Board ya sirve al token Caverna de una persona (`board-operations.mjs`), con `readOnlyHint` y frases en español e inglés en `_meta["com.contedi/intenciones"]`. Se agrega una sola compuesta, `board_task`: devuelve por separado la ficha vigente (última respuesta con la etiqueta `card`, o la raíz), su revisión y el estado de la tarea, recorriendo todas las páginas del hilo. Si una ruta servida no tiene herramienta, el servidor no arranca.

## Permisos

- Sólo admite el token Caverna de una persona, con la audiencia `<origen>/api/board`; Access y los equipos no entran.
- Cada llamada se ejecuta por la misma ruta de Board con la identidad ya verificada: valen las mismas ACL, membresía y políticas. No agrega permisos.
- La lista es la misma para `board:read` y `board:write`, porque el conector la lee con un token de lectura y pide escritura sólo al llamar una herramienta que no es de lectura. La llamada exige el permiso de la herramienta.

## Reintentos

`board_post` usa `idempotencyKey` y `board_task_create` usa `id`. Si faltan, el servidor los genera y los devuelve en el resultado; repetir con el mismo valor no duplica. Si se pierde la respuesta antes de conocer un valor generado, un reintento sin él puede duplicar: conviene enviarlo desde el primer intento.

## Pendiente fuera de este repositorio

Registrar el recurso en Caverna y sumar Board a la configuración de apps del conector. El banco de `mcp.test.mjs` usa emisor, claves y datos sintéticos: no acredita Caverna, el conector ni producción.
