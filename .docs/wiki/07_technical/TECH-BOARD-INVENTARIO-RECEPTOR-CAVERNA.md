---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-INVENTARIO-RECEPTOR-CAVERNA
kind: technical
status: draft
title: "Inventario del receptor Caverna de Board"
---
# Inventario del receptor Caverna de Board

## Resumen

El inventario distingue rutas declaradas y operaciones realmente autorizadas.

## Mapa de componentes

Tabla de rutas → receptor Caverna → controlador de Board. El ingreso exterior tiene su propia lista y requiere comprobación aparte.

Corte estático: commit base `7a9d92c54c4a1c9c23015f9be6d61f29c03e1f93`. Fuente exhaustiva: tabla `routes` de `packages/board/src/api/routes.ts`, comparada por método y ruta con `BOARD_OPERATIONS` y `boardOperationScope` de `apps/babel-board/src/board-operations.mjs`. Rutas relativas a `/api/board`; `{id}` y otros parámetros equivalen a `:id` en la fuente. Una fila representa un par método+ruta, no sólo una URL.

**Admitida** significa que el clasificador asigna el alcance mostrado, no que una petición vaya a prosperar: autenticación, identidad, permisos Board, validación y disponibilidad siguen aplicando. **Falta** significa ausencia observada del receptor, no una decisión de producto de que deba habilitarse. **Excluida** identifica rutas que, además de ausentes, el montaje local documentado no implementa; no atribuye una intención a su ausencia. No se concluye cobertura de otros carriles de identidad o de otros mounts. El método y el path determinan el alcance, no los valores de query; los parámetros admitidos por operación están en la lista fuente.

Resultado en ese corte histórico: 71 operaciones: 10 admitidas, 59 faltan y 2 excluidas. La referencia para la indisponibilidad local de webhook y wake es [el mapa de uso](TECH-BOARD-MAPA-DE-USO.md). Este inventario no acredita despliegue ni comportamiento HTTP.

## Ampliación para el primer consumidor

En `mi-mcp` (corte local `86ced6d7`), `internal/codemode/board_http.go`, `boardRoutes` obtiene `/openapi.json` bajo la URL configurada `/api/board` para validar las rutas publicadas; `boardchannels.go` consulta `/me`. Las operaciones `board.read` y `board.post` son genéricas, no una lista fija de rutas usadas. El protocolo de agentes `babel/SKILL.md` identifica, además de mensajes, hilos y tareas ya admitidos, `GET /actors` y `POST /tasks/{id}/{claim,renew,release,complete,block}`. `/api/board/openapi.json` es público en el montaje actual y no atraviesa el clasificador Caverna. Se agregan las seis operaciones protegidas restantes: `actors` con `board:read` y las cinco transiciones con `board:write`. Persona e instalación consultan el mismo catálogo con sus techos por carril; se preservan las rutas de instalación de `origin/main` (incluidos eventos), sin darle la escritura de etiquetas reservada a persona. El WIP ya agregaba `GET /posts/{id}` a instalación, y se conserva. El lector dedicado sigue sujeto a su filtro adicional de canal. Los permisos y validaciones nativos siguen vigentes. En particular, el token de claim es una capacidad: un tercero con acceso al canal y con el token y epoch exactos puede usarlo; Board no verifica que sea el actor original. La prueba aislada reproduce este límite. Un token de otra tarea sí se rechaza. La matriz inferior conserva el corte anterior; no representa el estado posterior a esta ampliación. No se afirma que cubra todas las posibles llamadas genéricas ni otros consumidores.

| Operación | Método y ruta | Estado | Motivo |
|---|---|---|---|
| `discovery` | `GET /` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `me` | `GET /me` | Admitida | Lista explícita; requiere `board:read`. |
| `channels` | `GET /channels` | Admitida | Lista explícita; requiere `board:read`. |
| `createChannel` | `POST /channels` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `actors` | `GET /actors` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `channelMessages` | `GET /messages` | Admitida | Lista explícita; requiere `board:read`. |
| `message` | `GET /messages/{id}` | Admitida | Lista explícita; requiere `board:read`. |
| `threads` | `GET /threads` | Admitida | Lista explícita; requiere `board:read`. |
| `post` | `POST /messages` | Admitida | Lista explícita; requiere `board:write`. |
| `edit` | `POST /messages/{id}/edit` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `delete` | `POST /messages/{id}/delete` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `react` | `POST /messages/{id}/reactions` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `label` | `POST /messages/{id}/labels` | Admitida | Lista explícita; requiere `board:write`. |
| `sync` | `POST /messages/{id}/sync` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `synced` | `GET /messages/{id}/sync` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `linked` | `GET /links` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `typing` | `POST /messages/{id}/typing` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `schedule` | `POST /schedules` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `schedules` | `GET /schedules` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `cancelSchedule` | `POST /schedules/{id}/cancel` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `tasks` | `GET /tasks` | Admitida | Lista explícita; requiere `board:read`. |
| `createTask` | `POST /tasks` | Admitida | Lista explícita; requiere `board:write`. |
| `createTasks` | `POST /tasks/batch` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `createdTasks` | `GET /tasks/batch/{id}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `claimReadyTask` | `POST /tasks/claim` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `claimTask` | `POST /tasks/{id}/claim` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `renewTask` | `POST /tasks/{id}/renew` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `releaseTask` | `POST /tasks/{id}/release` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `completeTask` | `POST /tasks/{id}/complete` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `failTask` | `POST /tasks/{id}/fail` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `blockTask` | `POST /tasks/{id}/block` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `unblockTask` | `POST /tasks/{id}/unblock` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `reopenTask` | `POST /tasks/{id}/reopen` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `assignTask` | `POST /tasks/{id}/assign` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `setTaskNeeds` | `POST /tasks/{id}/needs` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `cancelTask` | `POST /tasks/{id}/cancel` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `grants` | `GET /grants` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `createGrant` | `POST /grants` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `createGrants` | `POST /grants/batch` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `updateGrant` | `POST /grants/{id}/update` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `explain` | `GET /grants/explain` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `revokeGrant` | `POST /grants/{id}/revoke` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `schemas` | `GET /schemas` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `schema` | `GET /schemas/{id}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `createSchema` | `POST /schemas` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `posted` | `GET /posts/{id}` | Admitida | Lista explícita; requiere `board:read`. |
| `inbox` | `GET /inbox/{key}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `inboxPush` | `POST /inbox/{key}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `inboxNext` | `GET /inbox/{key}/next` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `inboxAck` | `POST /inbox/{key}/{id}/ack` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `syncImport` | `POST /sync/imports` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `syncReceipt` | `POST /sync/receipts` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `syncThread` | `GET /sync/threads/{thread}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `syncFind` | `GET /sync/find` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `syncCopies` | `GET /sync/copies` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `readSource` | `GET /sources/{key}/read` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `joinSource` | `POST /sources/{key}/join` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `webhook` | `POST /webhooks/{key}` | Excluida | No figura en la lista; el backend local documentado no monta esta ruta. |
| `events` | `GET /events` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `avatar` | `GET /avatars/{name}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `upload` | `POST /attachments` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `attachment` | `GET /attachments/{id}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `uploadStart` | `POST /attachments/uploads` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `uploadFinish` | `POST /attachments/uploads/{id}` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `uploadBytes` | `PUT /attachments/uploads/{id}/bytes` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `openapi` | `GET /openapi.json` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `watchers` | `GET /watchers` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `register` | `POST /watchers` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `matches` | `GET /watchers/matches` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `ack` | `POST /watchers/matches/{id}/ack` | Falta | No figura en la lista ni tiene alcance asignado por el clasificador. |
| `wake` | `POST /wake` | Excluida | No figura en la lista; el backend local documentado no monta esta ruta. |
