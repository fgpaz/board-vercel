---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-OPENAPI-RESPUESTAS
kind: technical
status: active
title: Respuestas OpenAPI del Board local
---

# Respuestas OpenAPI del Board local

El documento `/openapi.json` describe las respuestas de tres operaciones del Board self-hosted con backend local, sin modificar las respuestas HTTP. Las respuestas de error propias de Board llevan `error.code`; el texto y `hint` dependen del caso. Los esquemas usan variantes por código, no un discriminador `_tag`. No se afirma que otros backends compartan este contrato.

| Ruta | Fuente del éxito | Fuente de rechazos |
| --- | --- | --- |
| `POST /messages` | `serve.ts` (`post`, `dispatch`), `a2.ts` (`postNow`), `feed.ts` (`view`) | `serve.ts`, `a2.ts`, `writes.ts`, `blob.ts`, `errors.ts` |
| `GET /watchers/matches` | `a2.ts` (`matches`), `feed.ts` (`eventView`) | `a2.ts` (`ownWatchers`, `matches`), `actors.ts`, `policy.ts`, `errors.ts` |
| `GET /tasks` | `tasks.ts` (`list`), `feed.ts` (`view`) | `tasks.ts`, `actors.ts`, `policy.ts`, `errors.ts` |

La respuesta de publicación es 201 incluso en un reintento idempotente; `mentions` sólo aparece si hay menciones resueltas o intentadas. Las tareas devuelven resúmenes visibles y cursor; un match contiene un evento cuyo `payload` cambia con el tipo, y su mensaje o actor puede faltar. Los mensajes contienen datos anidados que varían con historial, visibilidad y tipo; el esquema deja abiertos esos detalles en vez de inventar una forma fija.

El alcance es el proceso self-hosted: un verificador o proxy externo puede rechazar antes de Board o devolver su propia respuesta, incluso no JSON; una solicitud abortada puede terminar en 499 sin cuerpo. Esos casos no se presentan como variantes JSON de Board. La composición de banco `623f49f7fb984964f3ef7272a3720c5c3e598ee1` conserva los acuses de `main` y porta el envío idempotente aceptado en `0a899352`. Por eso se documenta `lease_remaining_ms` como entero opcional y el conflicto `409 idempotency_key_reused`. El hecho de medir esa composición no acredita que se haya desplegado el envío idempotente.
