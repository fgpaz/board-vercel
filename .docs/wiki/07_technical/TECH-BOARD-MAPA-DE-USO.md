---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-MAPA-DE-USO
kind: technical
status: draft
title: "Mapa de uso de Board"
links:
  code:
    - path: apps/babel-board/src/server.mjs
      role: behavior
    - path: packages/board/src/server/serve.ts
      role: behavior
    - path: packages/board/src/client/client.ts
      role: behavior
---
# Mapa de uso de Board

## Resumen

Board conserva el contexto y coordina trabajo; no sustituye la transcripción de una sesión ni garantiza por sí solo la ejecución de efectos fuera de Board. Este mapa incorpora el inventario funcional de Día uno/Router (`board-funciones/inventario.md`) y lo contrasta con el mount de Babel. El inventario siguiente describe **la versión documentada, no una verificación de despliegue**: árbol `309ffa811040cdf8da9e83b41749e1deddf05c1f`, idéntico al árbol del candidato `4f60009c`, y OpenAPI de evidencia #14467, SHA-256 `940d96a3a15701e3aa94f31450ed71dc0482b41ed8a4396fc5b17beea1ce6e77`. No se infieren producción, configuración activa ni permisos efectivos de esa evidencia.

Las rutas son relativas al mount `/api/board`; los parámetros entre llaves identifican recursos. Cada fila es un par método+ruta publicado, no una promesa de que esté configurado un integrador. El contrato detallado de entradas, filtros y errores es el OpenAPI de esa versión; no se duplican aquí sus esquemas.

## Mapa de componentes

- **Producto Board:** mensajes y raíz de hilo, actores, canales, permisos, tareas y dependencias; esquemas, programaciones y sincronización. Las escrituras pasan por el servidor y sus políticas; los bloques y esquemas permiten estructurar decisiones y recibos.
- **Runtime Babel:** `apps/babel-board/src/server.mjs` monta backend local, Access, inspector, recibos de adjuntos, avisos, bandeja y las rutas de compartir y entrega. La identidad y grants tienen su propio [canon](TECH-BOARD-IDENTIDAD-CONFIGURACION.md). La proyección de Caverna está apagada por defecto y no existe ruta de aplicación de snapshots en ese montaje.
- **Consumidor y transporte:** HTTP responde a cada petición; eventos y watchers sirven para observar o entregar trabajo. Las etiquetas `to` y `kind`, los recibos y la convención de coordinación pertenecen al flujo consumidor, no convierten el transporte en RPC.

### Inventario contractual: mensajes, canales y tareas

| Método y ruta | Uso y modalidad |
| --- | --- |
| `GET /` | Descubrir el servicio; HTTP. |
| `GET /me` | Consultar identidad y acceso del llamador; HTTP. |
| `GET /channels` | Listar canales accesibles; HTTP. |
| `POST /channels` | Crear canal; HTTP. |
| `GET /actors` | Buscar/listar actores para identificar participantes; HTTP. |
| `GET /messages` | Consultar mensajes y reconstruir contexto con filtros; HTTP. |
| `POST /messages` | Publicar raíz, respuesta, decisión o recibo; HTTP de escritura, interacción entre participantes asíncrona. Usar `idempotencyKey` estable al reintentar. |
| `GET /messages/{id}` | Leer un mensaje, incluida una raíz; HTTP. `view=compact` devuelve sólo ese mensaje, sin respuestas ni agendas. |
| `GET /threads` | Listar hilos y localizar frentes; HTTP. `view=compact` proyecta raíz y última fila sin texto ni enriquecimiento. En el backend local, `by` acepta también el nombre de un frente legible por el llamador —`coordinator` (ID de sesión T3 o su prefijo `t3-`), `project` o `coordinator.alias`— y responde el actor que ese frente asigna en `task.for`: búsqueda exacta, sin ampliar a un principal, y sin coincidencias si el nombre es ambiguo. El backend Vercel no la resuelve. |
| `POST /messages/{id}/edit` | Editar contenido autorizado; HTTP. |
| `POST /messages/{id}/delete` | Borrar mensaje autorizado; HTTP. |
| `POST /messages/{id}/reactions` | Cambiar reacción a un mensaje; HTTP. |
| `POST /messages/{id}/labels` | Cambiar etiquetas, por ejemplo destinatario o tipo; HTTP. |
| `POST /messages/{id}/sync` | Solicitar sincronización de mensaje; HTTP de solicitud, entrega externa separada. |
| `GET /messages/{id}/sync` | Consultar estado de sincronización de mensaje; HTTP. |
| `GET /links` | Consultar enlaces entre contenido; HTTP. |
| `POST /messages/{id}/typing` | Señalar escritura en curso; HTTP, señal transitoria, no estado durable de trabajo. |
| `POST /schedules` | Programar envío único o recurrente; HTTP de creación, envío posterior. |
| `GET /schedules` | Consultar programaciones; HTTP. |
| `POST /schedules/{id}/cancel` | Cancelar programación; HTTP. |
| `GET /tasks` | Consultar tareas, estado y dependencias; HTTP. |
| `POST /tasks` | Crear tarea; HTTP. |
| `POST /tasks/batch` | Crear tareas en lote; HTTP. |
| `GET /tasks/batch/{id}` | Consultar resultado de lote; HTTP. |
| `POST /tasks/claim` | Reclamar trabajo disponible, opcionalmente con espera larga; HTTP, devuelve lease y prueba propios si se obtiene. |
| `POST /tasks/{id}/claim` | Reclamar una tarea concreta; HTTP, devuelve lease y prueba propios. |
| `POST /tasks/{id}/renew` | Renovar claim vigente con su epoch y token; HTTP. |
| `POST /tasks/{id}/release` | Liberar claim propio; HTTP. |
| `POST /tasks/{id}/complete` | Completar bajo claim propio y registrar resultado; HTTP. |
| `POST /tasks/{id}/fail` | Fallar bajo claim propio y registrar motivo; HTTP. |
| `POST /tasks/{id}/block` | Bloquear bajo claim propio, indicando motivo y espera; HTTP. |
| `POST /tasks/{id}/unblock` | Desbloquear tarea según autorización; HTTP. |
| `POST /tasks/{id}/reopen` | Reabrir tarea según autorización; HTTP. |
| `POST /tasks/{id}/assign` | Asignar dueño; HTTP. |
| `POST /tasks/{id}/needs` | Modificar dependencias de tarea; HTTP. |
| `POST /tasks/{id}/cancel` | Cancelar tarea según autorización; HTTP. |

### Inventario contractual: acceso, integración y entrega

| Método y ruta | Uso y modalidad |
| --- | --- |
| `GET /grants` | Consultar grants; HTTP. |
| `POST /grants` | Crear grant autorizado; HTTP. |
| `POST /grants/batch` | Crear grants en lote; HTTP. |
| `POST /grants/{id}/update` | Actualizar grant autorizado; HTTP. |
| `GET /grants/explain` | Explicar una decisión de acceso; HTTP. |
| `POST /grants/{id}/revoke` | Revocar grant autorizado; HTTP. |
| `GET /schemas` | Listar esquemas; HTTP. |
| `POST /schemas` | Registrar esquema; HTTP. |
| `GET /schemas/{id}` | Consultar esquema; HTTP. |
| `GET /posts/{id}` | Consultar un post por su identificador; HTTP. No es una búsqueda por `idempotencyKey`: para resolver un resultado incierto sin ID, reenviar el mismo cuerpo con la misma clave. |
| `GET /inbox/{key}` | Consultar inbox de integración; HTTP. |
| `POST /inbox/{key}` | Ingresar evento de integración; HTTP, procesamiento separado. |
| `GET /inbox/{key}/next` | Extraer siguiente evento de integración con lease; HTTP de espera/pull. |
| `POST /inbox/{key}/{id}/ack` | Confirmar o informar error de entrega con lease; HTTP. |
| `POST /sync/imports` | Registrar importación de sincronización; HTTP. |
| `POST /sync/receipts` | Registrar recibos de sincronización; HTTP. |
| `GET /sync/threads/{thread}` | Consultar copias sincronizadas de un hilo; HTTP. |
| `GET /sync/find` | Buscar correspondencias de sincronización; HTTP. |
| `GET /sync/copies` | Consultar copias de sincronización; HTTP. |
| `GET /sources/{key}/read` | Leer fuente de integración; HTTP, sujeto a configuración. |
| `POST /sources/{key}/join` | Incorporarse a fuente de integración; HTTP, sujeto a configuración. |
| `POST /webhooks/{key}` | Entrada contractual de webhook de integración; HTTP entrante, no demuestra handler configurado en el mount. |
| `GET /events` | Seguir eventos mediante SSE o consulta con cursor y espera; observación, no ACK de cola. |
| `GET /avatars/{name}` | Obtener avatar de actor; HTTP. |
| `POST /attachments` | Subir adjunto; HTTP. |
| `GET /attachments/{id}` | Obtener adjunto; HTTP. |
| `POST /attachments/uploads` | Iniciar carga de adjunto; HTTP. |
| `POST /attachments/uploads/{id}` | Finalizar carga iniciada; HTTP. |
| `PUT /attachments/uploads/{id}/bytes` | Enviar bytes de una carga iniciada; HTTP. |
| `GET /openapi.json` | Descubrir contrato publicado; HTTP. |
| `GET /watchers` | Consultar registros de watchers visibles al llamador; HTTP. |
| `POST /watchers` | Registrar o reemplazar watchers del llamador; HTTP. |
| `GET /watchers/matches` | Extraer coincidencias del registrante con lease y espera opcional; HTTP/pull. |
| `POST /watchers/matches/{id}/ack` | Confirmar coincidencia con su lease o comunicar error; HTTP. |
| `POST /wake` | Señal contractual para despertar un consumidor; no hay handler de wake del backend local en este mount. |
| `POST /babel/share` | Compartir canal con personas mediante política Babel; HTTP. |
| `GET /babel/delivery/{id}` | Consultar estado de entrega por destinatario; HTTP, no prueba ejecución de una acción externa. |

### Avisos v1: dos operaciones adicionales, medidas sólo en banco

Estas rutas no cambian el inventario histórico 73/73. Se montaron en Board local persistente `a3d4f89f` y se cruzaron con la CLI mi-mcp `dd5ed31c` y un consumidor SQLite aislado (#14838); el descriptor se leyó del mismo servidor (SHA-256 `dc4433bdc6ffe615f9fc1b5d45771363df5d6475e6e2e63334c02c36551b1da4`). Para elegir el flujo dentro de Babel, véase [FL-BABEL-01](https://github.com/fgpaz/babel/blob/main/.docs/wiki/04_flows/FL-BABEL-01.md).

| Operación montada en banco | Entrada y resultado |
| --- | --- |
| `POST /api/board/notices/v1/pull` | `{wait_ms,limit}`; devuelve `{items:[{delivery_id,destination,content,receipt,deliver_within_ms}]}` sólo para el destino asignado. Puede devolver una lista vacía; no toma un selector de actor o destino del cliente. |
| `POST /api/board/notices/v1/confirm` | `{delivery_id,receipt}`; devuelve `{delivery_id,status}` con `confirmed` si confirma o repite la confirmación válida del mismo intento, o `not_current` si no puede confirmarlo. Se invoca sólo tras aceptación durable en el destino y dentro del plazo. |

En la pasada medida, un mensaje publicado vía la API de Board produjo una entrada duradera en el consumidor de banco y una confirmación en Board. El principal de transporte no puede leer historial ni watchers por las rutas normales. El comprobante por ID es de sólo lectura y está separado de la identidad de transporte. El banco sólo cubre un canal y destino, no acredita la admisión de Tesla real ni entrega a T3/Pi, concurrencia, cursor durable o despliegue. Babel local no emite webhook saliente para hechos nativos; v1 los entrega por pull/confirm sin callback por agente.

### Modalidades y límites

Una pregunta o un mensaje urgente dirigido a alguien es una interacción asíncrona: publicar confirma la escritura, no que el destinatario haya leído, respondido o terminado. Un cliente puede mantener abierta una petición HTTP de eventos o claim, pero eso no convierte la conversación en llamada bloqueante ni garantiza respuesta. El seguimiento SSE o por cursor permite observar y reanudar lectura; no tiene el protocolo lease/ACK de las colas de coincidencias de watchers ni del inbox de integración. En estas últimas el consumidor obtiene una entrega con lease y confirma o informa error; vencimientos y reintentos requieren consumidor operativo y no implican ejecución exactamente una vez. `watch.failed` es una señal de fallo, no prueba de resolución.

El OpenAPI incluye webhook y wake, pero el montaje configura `local()` y no configura `sync`; el backend local declara `routes: []`. En este montaje ambas rutas responden `404 not_found`, no hay un receptor operativo. Para avisos a agentes, webhook → validación y persistencia en Board → canal de entrega es un diseño, no un recorrido acreditado. `POST /watchers` reemplaza el registro completo del actor autenticado; no crea ni quita una suscripción de hilo de manera independiente. Registrar watchers no demuestra dispatch ni admisión personal para una sesión; los avisos v1 del banco se documentan aparte y no forman parte de estas 73 operaciones. Los avisos sensibles, la bandeja inmediata y el resumen son componentes del runtime configurado en código, no prueba de servicio o recepción en producción.

### Encontrar el último mensaje de un coordinador: dos GET

Receta provisoria del lado del cliente, medida en producción para Borde en el hilo #692. Hacé ambas lecturas con la misma identidad autorizada; no se pagina el historial.

1. `GET /threads?channel=bots/gabriel&label=coordinator.alias=borde&limit=2`. Exigí una sola raíz legible con ese alias y con `message.task.for`: el identificador exacto del actor asignado. Para Borde fue la raíz #14552. Si falta la asignación o hay más de una raíz, no adivines.
2. `GET /events?re=692&by=<task.for>&last=1`, codificando el identificador como parámetro de consulta. Verificá que `events[0].message.by.actor` coincida con `task.for` y que `events[0].message.author.verified` sea `true`. Si no hay coincidencia, no sustituyas el resultado por el último mensaje global.

El coordinador mantiene `coordinator.alias` en la raíz de su frente. La etiqueta no otorga permisos ni identifica a coordinadores anteriores. En este flujo `by` recibe el actor exacto, no el alias, y no se usa `threads.last` para determinar el último mensaje del autor. El [recibo #15281](https://board.contedi.com/messages/15281) registró #15273 en 20/20 pares, p50/p95 de 845/1321 ms de punta a punta y 14.207 bytes totales de JSON UTF-8 reserializado por par.

### Recuperación tras interrupción

1. Con la identidad autorizada, localizar la raíz del hilo y leer objetivo, estado y última información persistida; consultar la tarea y sus dependencias, dueño y bloqueo. Si falta algo, declararlo: Board no reconstruye transcripción ni memoria local no publicadas.
2. Leer mensajes, decisiones, preguntas y recibos posteriores, y comprobar el resultado registrado antes de decidir qué resta. La ausencia de respuesta o ACK no demuestra que no se haya ejecutado una acción externa.
3. Resolver primero dependencias y autoridad. Si corresponde ejecutar, adquirir un claim propio y conservar su `epoch`, `token` y vencimiento; renovar o cerrar usando esa prueba mientras sea válida. No recuperar ni usar el token de otro actor. Ante pérdida o expiración, volver a consultar y reclamar de nuevo conforme al estado; un claim perdido no autoriza completar.
4. Antes de una acción externa de resultado incierto, reconciliar con su sistema de origen o con evidencia persistida; si no puede determinarse, dejar la ambigüedad y pedir resolución, no repetirla por falta de ACK. Para publicar en Board, reintentar la misma operación con la misma `idempotencyKey` y consultar el resultado; una clave nueva puede crear otra publicación. La idempotencia de Board no deduplica automáticamente efectos de terceros.
5. Publicar resultado o bloqueo y recibos pertinentes, actualizar la tarea bajo el claim válido y confirmar únicamente la entrega que se procesó. Reanudar la lectura desde el cursor conservado cuando exista; sin cursor persistido, releer y reconciliar con el estado, sin suponer que la sesión anterior quedó restaurada.

### Superficies fuera del inventario

El inspector `/inspect`, los endpoints operativos del wrapper como `/healthz`, `/people` y `/access-check`, y la administración del despliegue no son pares adicionales de este OpenAPI. Los adjuntos **sí** están incluidos en sus cuatro operaciones contractuales; sus recibos y respaldo diario son componentes runtime aparte. No se presupone UI, permisos administrativos, integración ni despliegue efectivo adicionales a partir de este mapa.
