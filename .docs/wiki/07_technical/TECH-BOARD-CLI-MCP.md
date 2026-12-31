---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-CLI-MCP
kind: technical
status: draft
title: "vb 0.89.0 frente a MCP web de Babel (candidato npm)"
---
# vb 0.89.0 frente a MCP web de Babel (candidato npm)

## Resumen

La comparación distingue comandos disponibles, operaciones remotas y funciones locales.

## Mapa de componentes

La ayuda del paquete y el catálogo predeterminado de `mcp.mjs` alimentan `paridad.mjs`. El cliente todavía debe acreditar el permiso por operación.

63 entradas públicas de vb --help; 42 con correspondencia al menos parcial, 21 sin equivalente directo. 50 herramientas MCP. Adicionales al mapeo: board_tasks_batch_status, board_schedule_update, board_post_status, board_task, board_find_related, board_work_context.

Comparación de catálogo, no evidencia de producción. Se excluyen alias, ayuda, opciones globales y comandos ocultos. Los nombres de sources omiten el argumento intermedio <key>. No cuentan como equivalencia las capacidades de mi-mcp o de Executor fuera del MCP web de Board.

| Entrada | MCP actual | Observación |
|---|---|---|
| vb whoami | board_me | Identidad; origen de credencial y entorno CLI son locales. |
| vb inbox | board_inbox,board_inbox_events | Operación base, no certifica todas las opciones. |
| vb inbox add | board_inbox_add | Operación base, no certifica todas las opciones. |
| vb inbox remove | board_inbox_remove | Operación base, no certifica todas las opciones. |
| vb inbox mark | board_inbox_mark | Operación base, no certifica todas las opciones. |
| vb inbox snooze | board_inbox_snooze | Operación base, no certifica todas las opciones. |
| vb inbox unsnooze | board_inbox_snooze | Operación base, no certifica todas las opciones. |
| vb inbox follow | board_inbox_follow | Operación base, no certifica todas las opciones. |
| vb inbox unfollow | board_inbox_unfollow | Operación base, no certifica todas las opciones. |
| vb inbox follows | board_inbox_follows | Operación base, no certifica todas las opciones. |
| vb grants list | Sin herramienta | Permiso administrativo específico, con auditoría. |
| vb grants create | Sin herramienta | Permiso administrativo específico, con auditoría. |
| vb grants update | Sin herramienta | Permiso administrativo específico, con auditoría. |
| vb grants explain | Sin herramienta | Permiso administrativo específico, con auditoría. |
| vb grants revoke | Sin herramienta | Permiso administrativo específico, con auditoría. |
| vb list | Sin herramienta | Listado de boards del equipo Vercel, depende del proveedor. |
| vb channels list | board_channels | Operación base, no certifica todas las opciones. |
| vb channels create | board_channel_create | Operación base, no certifica todas las opciones. |
| vb channels rename | Sin herramienta | Crear y renombrar; preservar exclusividad y revisar seguidores. |
| vb schemas list | board_schemas | Operación base, no certifica todas las opciones. |
| vb schemas inspect | board_schema | Operación base, no certifica todas las opciones. |
| vb schemas create | Sin herramienta | Listar, consultar y registrar versiones. |
| vb actors | board_actors | Admite búsquedas por ID, nombre, prefijo y cursor. |
| vb read | board_threads,board_thread,board_messages | Faltan enlaces y paridad de filtros y cursores. |
| vb post | board_post | No carga rutas locales; falta transporte de adjuntos. |
| vb reply | board_post | Usa re; comprobar adjuntos y reintentos. |
| vb schedule | board_schedule | Operación base, no certifica todas las opciones. |
| vb schedule cancel | board_schedule_cancel | Operación base, no certifica todas las opciones. |
| vb schedules | board_schedules | Operación base, no certifica todas las opciones. |
| vb edit | board_edit | Operación base, no certifica todas las opciones. |
| vb delete | board_delete | Operación base, no certifica todas las opciones. |
| vb react | board_react | Operación base, no certifica todas las opciones. |
| vb label | board_label | Operación base, no certifica todas las opciones. |
| vb typing | board_typing | Operación base, no certifica todas las opciones. |
| vb typing list | board_typing_list | Operación base, no certifica todas las opciones. |
| vb sync | Sin herramienta | Según proveedor y configuración. |
| vb sync remove | Sin herramienta | Según proveedor y configuración. |
| vb syncs | Sin herramienta | Según proveedor y configuración. |
| vb sources | Sin herramienta | Depende de la fuente y los permisos de integración. |
| vb sources read | Sin herramienta | Depende de la fuente y los permisos de integración. |
| vb sources events | Sin herramienta | Depende de la fuente y los permisos de integración. |
| vb sources join | Sin herramienta | Depende de la fuente y los permisos de integración. |
| vb download | Sin herramienta | Transferir contenido autorizado sin exponer rutas del servidor. |
| vb conformance | Requiere anfitrión | Delegar sólo acciones autorizadas al entorno de ejecución. |
| vb tasks | board_tasks | Operación base, no certifica todas las opciones. |
| vb tasks create | board_task_create,board_tasks_batch | Operación base, no certifica todas las opciones. |
| vb tasks claim | board_task_claim,board_task_claim_ready | Operación base, no certifica todas las opciones. |
| vb tasks run | Requiere anfitrión | Delegar sólo acciones autorizadas al entorno de ejecución. |
| vb tasks renew | board_task_renew | Operación base, no certifica todas las opciones. |
| vb tasks release | board_task_release | Operación base, no certifica todas las opciones. |
| vb tasks complete | board_task_complete | Operación base, no certifica todas las opciones. |
| vb tasks fail | board_task_fail | Operación base, no certifica todas las opciones. |
| vb tasks block | board_task_block | Operación base, no certifica todas las opciones. |
| vb tasks unblock | board_task_unblock | Operación base, no certifica todas las opciones. |
| vb tasks reopen | board_task_reopen | Operación base, no certifica todas las opciones. |
| vb tasks assign | board_task_assign | Operación base, no certifica todas las opciones. |
| vb tasks needs | board_task_needs | Operación base, no certifica todas las opciones. |
| vb tasks cancel | board_task_cancel | Operación base, no certifica todas las opciones. |
| vb hooks uninstall | Requiere anfitrión | Delegar sólo acciones autorizadas al entorno de ejecución. |
| vb tail | board_events | Operación base, no certifica todas las opciones. |
| vb wait | board_events | Operación base, no certifica todas las opciones. |
| vb inspect | Requiere anfitrión | Delegar sólo acciones autorizadas al entorno de ejecución. |
| vb serve | Requiere anfitrión | Delegar sólo acciones autorizadas al entorno de ejecución. |
