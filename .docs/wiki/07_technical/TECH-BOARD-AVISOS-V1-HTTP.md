---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-AVISOS-V1-HTTP
kind: technical
status: active
title: "Frontera HTTP y descriptor versionado del canal de avisos v1"
links:
  code:
    - path: apps/babel-board/src/notices-v1/descriptor.mjs
      role: contract
    - path: apps/babel-board/src/notices-v1/adapter.mjs
      role: behavior
    - path: apps/babel-board/notices-bank/runner.mjs
      role: behavior
    - path: apps/babel-board/notices-bank/server-child.mjs
      role: behavior
    - path: apps/babel-board/notices-bank/board-port.mjs
      role: behavior
    - path: apps/babel-board/notices-bank/real-board-child.mjs
      role: behavior
    - path: apps/babel-board/notices-bank/real-board-port.mjs
      role: behavior
    - path: apps/babel-board/src/notices-v1/delivery-store.mjs
      role: behavior
    - path: apps/babel-board/src/notices-v1/canary-port.mjs
      role: behavior
---
# Frontera HTTP y descriptor versionado del canal de avisos v1

## Resumen

El descriptor delimita qué puede recibir el destino de un aviso.

## Mapa de componentes

Emisor → adaptador HTTP → receptor. Un descriptor aceptado no acredita entrega ni reemplaza la confirmación.

## Qué fija

Un adaptador con dos operaciones `POST` y su descriptor versionado, según la forma acordada con
mi-mcp en `canal-avisos-v1.md` (#12371, decisión #692): `pull` expide recibo y lease, `confirm`
liquida lo que el consumidor ya aceptó. No hay `GET`, ni otro buzón, ni webhook saliente, ni
compatibilidad con watchers: Board conserva su cola, su orden, sus reintentos y su política de
leasing. La pieza está implementada y medida; la cola/admisión general sigue sin montar en
`src/server.mjs`. El único montaje vivo es el canario de un mensaje, apagado por defecto y descrito
en [Canario de avisos v1](./TECH-BOARD-AVISOS-V1-CANARIO.md).

La base del cambio es `1f4cbbf7`; el candidato aceptado en banco es `a3d4f89f` (#12371, #14838).
La frontera valida la forma y los límites antes de entregar; no decide a quién ni qué entregar.

## Operaciones publicadas

La instancia de banco monta exclusivamente las dos rutas de la tabla bajo `/api/board`. El descriptor del banco se obtiene de `GET /__bank/descriptor`; no forma parte del descriptor productivo.

| Operación | Ruta | Entrada (JSON exacto) | Éxito `200` |
| --- | --- | --- | --- |
| `pullNoticesV1` | `POST /api/board/notices/v1/pull` | `{wait_ms, limit}` | `{items:[{delivery_id, destination, content, receipt, deliver_within_ms}]}` |
| `confirmNoticesV1` | `POST /api/board/notices/v1/confirm` | `{delivery_id, receipt}` | `{delivery_id, status}` con `status` en `confirmed` \| `not_current` |

`200` con `{items:[]}` es página vacía y es éxito. `confirmed` es confirmación durable, incluida
la repetición del recibo ya confirmado para el mismo ID y principal; `not_current` no acredita
nada y no se reutiliza; un error de transporte no prueba ninguna de las dos cosas. Un resultado
con otro `delivery_id`, mal formado o con un `status` desconocido nunca cuenta como éxito: la
frontera responde `502 board_malformed` y no inventa un veredicto.

## Límites y errores

Enteros y bytes UTF-8, validados antes de entregar:

| Límite | Valor | Dónde rige |
| --- | --- | --- |
| `wait_ms` | entero 0–25 000 | entrada de `pull` |
| `limit` | entero 1–10 | entrada de `pull` y tamaño de página |
| `content` | 8 192 bytes | ítem |
| `delivery_id` | 128 bytes | ítem y entrada de `confirm` |
| `destination` | 256 bytes | ítem |
| `receipt` | 1 024 bytes | ítem y entrada de `confirm` |
| página JSON | 131 072 bytes serializados | respuesta de `pull` |
| cuerpo de la petición | 4 096 bytes | ambas operaciones (propio de la frontera) |

La página devuelve menos avisos antes que uno truncado, y los restantes quedan sin confirmar.
El tope incluye la sobrecarga de JSON, los escapes y el salto de línea final; los límites por campo no sustituyen esa comprobación.

Los únicos rechazos declarados: `unauthorized` (401), `not_authorized` (403), `invalid_request`
(400), `body_too_large` (413), `method_not_allowed` (405), `board_malformed` (502),
`board_unavailable` (503) e `internal_error` (500). Cualquier otro método en esas dos rutas
responde 405 con `allow: POST`; cualquier otra ruta no es de esta frontera.

## Identidad y capacidad

El esquema de seguridad del descriptor (`boardTransportIdentity`) es una credencial de
transporte, no un selector de actor: la identidad verificada la aporta el autenticador inyectado
—una tabla sintética en el banco; la admisión productiva sigue pendiente— y ninguna cabecera,
cuerpo o consulta nombra al llamador. Un campo adicional en el cuerpo (`destination`,
`principal`, cualquier otro) es `400 invalid_request`, y un campo extra del autenticador no
cruza hacia el puerto: sólo el `principal` verificado.

La capacidad se limita a esas dos operaciones. No se obtiene de `read`/`manage` de canales, del
rol Caverna ni de cabeceras; tampoco habilita esas capacidades. La asignación de Board al
principal y al destino autorizado la comprueba el puerto, no la frontera: por eso el banco
prueba destino propio, destino ajeno y principal sin asignación contra el adaptador sintético.

## Puerto de cola/admisión: pendiente de Board

El descriptor lo declara `status: pending`, `suppliedBy: Board`, y separa responsabilidades.

- **Frontera (implementada):** forma y límites, identidad verificada, tope de página serializada,
  y ninguna persistencia de contenido ni de recibos.
- **Board (pendiente):** cola y admisión, ciclo de vida del recibo y del lease, orden y
  reintentos, qué destinos puede servir el principal, y política de duplicados y vencimientos.

Superficie que Board debe implementar:

```
pull({ principal, limit, waitMs, receivedAt, signal })
  -> { items: [{ delivery_id, destination, content, receipt, deliver_within_ms }] }
confirm({ principal, deliveryId, receipt })
  -> { delivery_id, status: 'confirmed' | 'not_current' }
fallos: NoticesV1Denied -> 403; NoticesV1Unavailable -> 503
```

`receivedAt` es el reloj del servidor al recibir el pull; Board calcula el presupuesto desde ahí
más la vigencia restante, descontando su margen. La espera del long poll ocurre dentro del puerto.
El recibo se liga al principal y a este intento; la reentrega conserva el `delivery_id` aunque
cambie el recibo. El montaje es cerrado: sin autenticador o sin las dos funciones del puerto, la
frontera no se construye (`NoticesV1Closed`) y no queda media ruta abierta.

## Puerto durable de canario

`apps/babel-board/src/notices-v1/canary-port.mjs` implementa el puerto `pull`/`confirm` para un
único aviso de canario. Es fijo por construcción y no acepta ninguno de esos datos desde la
petición. Su montaje vivo —una sola ruta por operación, apagado por defecto— está en
[Canario de avisos v1](./TECH-BOARD-AVISOS-V1-CANARIO.md).

```js
createCanaryNoticePort({
  messageId,     // entero positivo: el único ID de mensaje de Board
  channel,       // canal exacto del canario
  destination,   // destino exacto (referencia de sesión, no dirección de red)
  principal,     // el único principal verificado que puede usar el puerto
  store,         // createDeliveryStore(noticesV1StorePath(dataDir))
  readMessage,   // async (id) => mensaje persistido de Board o null; único acceso de lectura
  leaseMs = 60_000,
  now = () => Date.now(),
})
  -> { pull, confirm, stats, deliveryId }
```

No hay barrido de página, ni suscripción, ni watcher, ni fallback a otro ID, canal o mensaje. Un
`pull` lee ese mensaje por ID y devuelve como máximo un ítem; un `confirm` vuelve a leerlo antes de
registrar la primera aceptación. Un mensaje que no cumple la validación produce página vacía o
`not_current`, nunca una entrega ni una confirmación. Otro principal recibe
`NoticesV1Denied` (403); un fallo de lectura de Board recibe `NoticesV1Unavailable` (503).

### Marker del canario

El marker es explícito y fijo en el módulo (`CANARY_MARKER`); no es configurable ni se infiere:

| Campo | Valor exigido |
| --- | --- |
| `message.id` | igual al `messageId` de composición |
| `message.channel` | igual al `channel` de composición |
| `message.deleted` | distinto de `true` |
| `labels.to` | igual al `destination` de composición |
| `labels.kind` | `note` exacto |
| `labels.canary` | `notices-v1` exacto |
| `message.text` | texto UTF-8 de hasta 8 192 bytes |

La misma validación rige antes de emitir y antes de la primera confirmación. La repetición de un
ACK ya registrado para el mismo `delivery_id`, principal y recibo responde `confirmed` desde el
estado durable sin una lectura nueva. Un recibo vencido, reemplazado o ajeno, y un cuerpo que ya no
coincide con su digest, no confirman.

### Store Board-owned

El estado de entrega vive en `apps/babel-board/src/notices-v1/delivery-store.mjs`, en un SQLite
propio bajo el `dataDir` de Board (`notices-v1/delivery.sqlite`), separado de `local.db` y de sus
tablas internas. Guarda la asignación por ID de mensaje y destino, los intentos con el digest del
recibo y la única confirmación; nunca el cuerpo, el valor del recibo, el actor ni el canal. El
`delivery_id` se deriva del ID de mensaje y el destino, así que es estable entre intentos. El banco
aislado reutiliza ese mismo módulo (`../src/notices-v1/delivery-store.mjs`) en lugar de mantener una
copia.

## Banco aislado

`node apps/babel-board/notices-bank/runner.mjs` levanta un servidor HTTP real en `127.0.0.1`, con
identidades sintéticas y el adaptador sintético de `notices-bank/board-port.mjs`; no usa SQLite,
ni servidor de producto, ni credencial, ni host externo. Ningún archivo de `src/` importa el
banco, y el runtime vivo no cambia.

Mide, contra el HTTP real: descriptor y montaje (dos operaciones `POST`, rutas publicadas, límites
y esquemas), montaje cerrado, `401` sin identidad y con token desconocido, cabecera que nombra a
otro actor sin efecto, cuerpos inválidos y fuera de tope que **no llegan al puerto**, límites en
sus bordes, página vacía como éxito, destino ajeno nunca entregado, confirmación por ID, principal
e intento vigente, recibo cruzado, principal ajeno, ID desconocido e intento vencido, rutas
normales de Board ausentes (publicación, inbox, watchers, share, v2), y cierre ante página
malformada, `status` desconocido, otro ID y puerto caído. Los contadores del puerto prueban qué
llegó a Board y qué no, y el stderr del banco no contiene recibos ni contenido.

El banco de frontera no prueba persistencia. Para ese recorrido, `node apps/babel-board/notices-bank/board-runner.mjs` levanta Board local con SQLite, publica por la API normal y comprueba `pull` y `confirm` por ID. En el cruce #14838, la CLI mi-mcp `dd5ed31c` leyó un mensaje real y produjo una fila durable en el consumidor de banco y una confirmación en Board; se denegó historial y watchers al transporte. La aceptación de Día uno incluye sus cruces con Pi y T3 reales en banco. Véase la [receta y los límites del banco](../../../apps/babel-board/notices-bank/README.md). No hay montaje, grants ni credenciales nuevos en producción.

## Corroboración con el consumidor

La forma y los límites se cotejaron con el contrato del consumidor publicado en mi-mcp
`dd5ed31c5d034117750523a0bd296dce3d19fe6f` (PR #524), `.docs/wiki/02_contratos/canal-avisos.md`:
mismos límites (`wait_ms` 0–25 000, `limit` 1–10, `content_bytes` 8 192, `delivery_id_bytes` 128,
`destination_bytes` 256, `receipt_bytes` 1 024, `page_bytes` 131 072), mismos cinco campos de ítem,
mismos dos estados de confirmación, página vacía `{items:[]}` como éxito y `POST` a rutas fijas sin
interpolar el ID. El banco falla si cualquiera de esos literales se separa.

Diferencias que no cambian la forma acordada: el tope de 4 KiB del cuerpo es propio de la
frontera; la autorización del destino la resuelve el puerto; y el transporte MCP del consumidor es
selección de configuración, no una ruta medida aquí. Tampoco se agrega compatibilidad con watchers
ni una ruta webhook saliente.

## Fuera de alcance

Integración de la cola/admisión general en `server.mjs`, autenticación o grants nuevos, credenciales
reales, producción, despliegue y cualquier cambio de Traditore o del lector vivo. El canario montado
no sustituye la medición conjunta con el consumidor ni abre otra operación.
