---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-OPENAPI-RESPUESTAS
kind: technical
status: active
title: Respuestas OpenAPI del Board local
---

# Respuestas OpenAPI del Board local

El documento `/openapi.json` describe las respuestas de once operaciones del Board self-hosted con backend local, sin modificar las respuestas HTTP. Las respuestas de error propias de Board llevan `error.code`; el texto y `hint` dependen del caso. Los esquemas usan variantes por código, no un discriminador `_tag`. No se afirma que otros backends compartan este contrato.

| Ruta | Fuente del éxito | Fuente de rechazos |
| --- | --- | --- |
| `POST /messages` | `serve.ts` (`post`, `dispatch`), `a2.ts` (`postNow`), `feed.ts` (`view`) | `serve.ts`, `a2.ts`, `writes.ts`, `blob.ts`, `errors.ts` |
| `GET /watchers/matches` | `a2.ts` (`matches`), `feed.ts` (`eventView`) | `a2.ts` (`ownWatchers`, `matches`), `actors.ts`, `policy.ts`, `errors.ts` |
| `GET /tasks` | `tasks.ts` (`list`), `feed.ts` (`view`) | `tasks.ts`, `actors.ts`, `policy.ts`, `errors.ts` |
| `POST /tasks` | `serve.ts` (`invoke`, `settling`), `a2.ts` (`createTask`), `tasks.ts` (`starting`, `adopt`), `feed.ts` (`view`) | `serve.ts`, `a2.ts`, `tasks.ts`, `writes.ts`, `blob.ts`, `actors.ts`, `policy.ts`, `auth.ts`, `errors.ts` |
| `POST /tasks/{id}/claim` | `a2.ts` (`claimTask`), `tasks.ts` (`claim`, `claiming`), `feed.ts` (`view`) | `serve.ts`, `a2.ts`, `tasks.ts` (`taskOf`, `claimable`), `actors.ts`, `policy.ts`, `auth.ts`, `errors.ts` |
| `POST /tasks/{id}/renew` | `a2.ts` (`renewTask`), `tasks.ts` (`renew`), `feed.ts` (`view`) | `serve.ts`, `a2.ts`, `tasks.ts` (`taskOf`, `fenced`), `actors.ts`, `policy.ts`, `auth.ts`, `errors.ts` |
| `POST /tasks/{id}/release` y `POST /tasks/{id}/complete` | `a2.ts` (`releaseTask`, `completeTask`), `tasks.ts` (`settle`), `feed.ts` (`view`) | `serve.ts`, `a2.ts`, `tasks.ts` (`taskOf`, `fenced`), `actors.ts`, `policy.ts`, `auth.ts`, `errors.ts` |
| `GET /me` | `a2.ts` (`me`), `actors.ts` (`resolveActor`), `access.ts` (`summary`) | `serve.ts` (`inputOf` con `ChannelsQuery`), `actors.ts` (`claimsOf`, `profileOf`), `policy.ts`, `auth.ts`, `errors.ts` |
| `GET /watchers` | `a2.ts` (`watchers`), `registry.ts` (`list`, `viewOf`) | `actors.ts` (`claimsOf`, `profileOf`), `policy.ts`, `auth.ts`, `errors.ts` |
| `POST /watchers` | `a2.ts` (`register`), `registry.ts` (`register`, `viewOf`) | `serve.ts` (`RegisterBody.parse`), `a2.ts` (`register`, `ownWatchers`), `actors.ts`, `policy.ts`, `auth.ts`, `errors.ts` |

La respuesta de publicación es 201 incluso en un reintento idempotente; `mentions` sólo aparece si hay menciones resueltas o intentadas. Las tareas devuelven resúmenes visibles y cursor; un match contiene un evento cuyo `payload` cambia con el tipo, y su mensaje o actor puede faltar. Los mensajes contienen datos anidados que varían con historial, visibilidad y tipo; el esquema deja abiertos esos detalles en vez de inventar una forma fija. `GET /me` devuelve el actor, su principal y el resumen de permisos por patrón de canal; `via` sólo aparece con perfil. Una inscripción de `GET /watchers` o `POST /watchers` es la vista que el registro ya expone: se cubre con dos variantes, una despertada por URL y otra que se trae sus matches o se despierta por ruta en su propio proyecto, de modo que `url`, `path` y `branch` quedan declarados sin excluir ninguna. `POST /watchers` responde 200, también cuando la inscripción repite la anterior sin cambios; en este backend una ruta o URL registrada se rechaza con 501, porque el board no despierta a nadie y el registro se trae por `GET /watchers/matches`. `GET /watchers` sólo puede responder 400 por cabeceras, porque no parsea query.

El ciclo de tareas de coordinadores motiva este tramo (alta #14155 y cierre #9171), no un ranking de telemetría. `POST /tasks` devuelve 201 tanto al crear como al adoptar; `claim` es opcional: puede faltar también en un reintento que recupera una creación previa. Si aparece, contiene `epoch`, `token` y `until`; el token es secreto y no se necesita obtener ni mostrar una concesión real para describir su forma. `claim` devuelve 200 con esa prueba; `renew`, 200 con `task` y `until`; `release` y `complete`, 200 con `task`. Las cinco rutas quedan declaradas; los detalles dinámicos del mensaje y las menciones mantienen la forma abierta existente. Un middleware configurado externamente puede rechazar o transformar la publicación: su respuesta no es una variante fija de estas operaciones.

El alcance es el proceso self-hosted: un verificador o proxy externo puede rechazar antes de Board o devolver su propia respuesta, incluso no JSON; una solicitud abortada puede terminar en 499 sin cuerpo. Esos casos no se presentan como variantes JSON de Board. Tampoco se declaran dos fallos de configuración del board que alcanzan a todas las rutas autenticadas del mount y no a un estado de estas operaciones: el 500 `no_board_url` de `serve.ts` (`audienceOf`, board de producción sin `url`) y el 501 `no_verifier` de `policy.ts` (build sin `authenticate`). La forma declarada se compiló con el importador de Executor en `bd0f633f72db1ae1f8da620ab9c41ed46e1bcf23`, que proyectó todas las variantes de error de las seis operaciones sin diagnósticos de error no proyectado. La composición de banco `623f49f7fb984964f3ef7272a3720c5c3e598ee1` conserva los acuses de `main` y porta el envío idempotente aceptado en `0a899352`. Por eso se documenta `lease_remaining_ms` como entero opcional y el conflicto `409 idempotency_key_reused`. El hecho de medir esa composición no acredita que se haya desplegado el envío idempotente.
