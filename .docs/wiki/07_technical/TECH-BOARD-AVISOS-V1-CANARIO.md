---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-AVISOS-V1-CANARIO
kind: technical
status: active
title: "Canario de avisos v1: montaje, lector puntual y configuración"
links:
  code:
    - path: packages/board/src/server/reads.ts
      role: behavior
    - path: packages/board/src/server/a2.ts
      role: behavior
    - path: packages/board/src/server/local.ts
      role: contract
    - path: apps/babel-board/src/notices-v1/canary-mount.mjs
      role: behavior
    - path: apps/babel-board/src/notices-v1/canary-port.mjs
      role: behavior
    - path: apps/babel-board/src/notices-v1/adapter.mjs
      role: behavior
    - path: apps/babel-board/src/notices-v1/delivery-store.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-token.mjs
      role: behavior
    - path: apps/babel-board/src/board-membership.mjs
      role: behavior
    - path: apps/babel-board/src/server.mjs
      role: behavior
---
# Canario de avisos v1: montaje, lector puntual y configuración

## Resumen

Un solo aviso permite verificar el destino antes de considerar una activación más amplia.

## Mapa de componentes

Operador → configuración de canario → lector puntual y entrega. El montaje existe en código y está apagado por defecto; en el corte verificado permaneció apagado y no se comprobó recepción.

## Qué fija

El primer aviso real del canal de avisos v1 es un único mensaje de Board. Este documento fija cómo
se compone, cómo se autentica y qué configuración lo enciende. Está **apagado por defecto**: sin
`BOARD_NOTICES_V1=on` no existe ruta, no se abre el store de entregas y ninguna petición cambia.

Encendido, el montaje publica exactamente dos operaciones `POST`, literales y sin interpolación:

| Operación | Ruta montada |
| --- | --- |
| `pullNoticesV1` | `POST /api/board/notices/v1/pull` |
| `confirmNoticesV1` | `POST /api/board/notices/v1/confirm` |

No hay `GET`, ni tercera operación, ni ruta de arranque, ni parámetro que elija mensaje, canal,
destino, principal o credencial. Cualquier otro método en esas dos rutas responde `405`, y ninguna
otra ruta cambia. `src/server.mjs` las atiende antes del fallback y de la normalización de URL.

Cuando el canario está encendido, `GET /api/board/openapi.json` publica esas dos operaciones y nada
más de este montaje; la pieza de cola/admisión general sigue declarada `pending` en el descriptor
versionado.

## Lector puntual de Board

El servidor compone una sola lectura en el adaptador, sólo con el canario encendido:

- El selector es inmutable y se valida al arrancar el servidor: `messageId` entero positivo,
  `channel` y `destination` no vacíos. No se lee de una petición ni se puede cambiar después.
- La capacidad no recibe ID, canal, filtro ni destino: recibe únicamente una señal de aborto y
  responde el mensaje exacto, o `null`. No existe lectura general por ID accesible al llamador, ni
  método HTTP que la exponga, ni barrido de canales, ni SQL externo.
- Coteja `id`, `channel`, `labels.to`, `labels.kind === 'note'`, `labels.canary === 'notices-v1'`
  y `deleted !== true`. Sólo devuelve la forma que el puerto espera: identidad, esas etiquetas y el
  texto. No entrega autor, hilo, versión, reacciones ni adjuntos.
- La lectura es puntual y temporizada: el montaje le pasa una señal con plazo acotado; vencido el
  plazo, la frontera responde `503 board_unavailable` y no entrega nada.
- La capacidad no escribe. El estado de entrega vive en el store propio de avisos v1 bajo el
  `dataDir` de Board (`notices-v1/delivery.sqlite`), separado de `local.db`.

En 0.89.0 el método público `thread(id)` devuelve un hilo, no un mensaje puntual.
El adaptador descarta la raíz y las respuestas que no coinciden con el ID. Si el resultado
no contiene ese ID, no entrega nada. El plazo corta la espera del adaptador, no cancela
el trabajo interno de Board. No hay otra consulta, copia persistente ni cambio de permisos.

## Identidad y admisión

Cada petición autentica por una única credencial de transporte: **exactamente una** cabecera
`Authorization` con `Bearer`. Una repetición de la cabecera se descarta antes de verificar, así que
una petición no puede apilar identidades. No interviene Cloudflare Access, ni cookies, ni el rol
Caverna, ni `read`/`manage` de canales, ni cabecera o cuerpo alguno que nombre un actor.

Condiciones, todas obligatorias:

1. `createCavernaBearerVerifier` valida el token: emisor canónico, JWKS bajo el emisor, audiencia
   exacta, `tenant`, `client_id`, `typ` `at+jwt`, vida y claims requeridos, con refresco único ante
   `kid` desconocido.
2. `sub` y `device` deben coincidir exactamente con la configuración. Cualquier otro valor no
   obtiene principal: se responde `401 unauthorized`.
3. Se exige `resolveCavernaSubject` de la **foto vigente** del proyecto y época configurados. El
   lector re-lee la foto almacenada y comprueba digest, revisión y vigencia; si la foto falta, está
   vencida, cambió de época o no vincula la cuenta, la frontera responde `503 board_unavailable` y
   nunca inventa un principal.
4. Sólo entonces la petición lleva el principal fijo del puerto. Ese principal es el único que el
   puerto acepta; otro principal recibe `403 not_authorized`.

El montaje comparte con el receptor de fotos de membresía únicamente su cara de lectura
(`resolveCavernaSubject`); no recibe su capacidad de escritura. Sin foto de membresía encendida no
hay custodia que consultar y el canario se niega a montarse.

## Configuración

Sin valores reales en este documento: sólo nombres y qué fija cada uno. El montaje exige la
configuración completa; si falta una pieza, la rechaza al arrancar en lugar de montar a medias.

| Variable | Qué fija |
| --- | --- |
| `BOARD_NOTICES_V1` | `off` (por defecto) u `on`. Cualquier otro valor impide arrancar. |
| `BOARD_NOTICES_V1_MESSAGE_ID` | ID entero positivo del único mensaje de Board que el canario entrega. |
| `BOARD_NOTICES_V1_CHANNEL` | Canal exacto de ese mensaje. |
| `BOARD_NOTICES_V1_DESTINATION` | Destino exacto (referencia de sesión, no dirección de red) que debe llevar `labels.to`. |
| `BOARD_NOTICES_V1_PRINCIPAL` | El único principal verificado que el puerto acepta. |
| `BOARD_NOTICES_V1_CAVERNA_ISSUER` | Emisor canónico del token de acceso de Caverna. |
| `BOARD_NOTICES_V1_CAVERNA_JWKS_URI` | JWKS público publicado bajo ese emisor. |
| `BOARD_NOTICES_V1_CAVERNA_AUDIENCE` | Audiencia exacta del token. |
| `BOARD_NOTICES_V1_CAVERNA_TENANT` | Tenant exacto del token y de la foto de membresía. |
| `BOARD_NOTICES_V1_CAVERNA_CLIENT_ID` | `client_id` exacto del token. |
| `BOARD_NOTICES_V1_CAVERNA_SUB` | `sub` exacto exigido. |
| `BOARD_NOTICES_V1_CAVERNA_DEVICE` | `device` exacto exigido. |

El canario también requiere la configuración vigente de la foto de membresía
(`BOARD_MEMBERSHIP_PHOTO=on` y sus propias variables), porque la verificación consulta su foto
actual. Los valores se configuran por referencia en el despliegue; este documento no los repite.

## Frontera y puerto

El montaje no reimplementa nada de lo ya medido: usa `createNoticesV1` para la forma y los límites,
`createCanaryNoticePort` para `pull`/`confirm` de un único mensaje, y el store Board-owned para el
estado durable. Un `pull` que no corresponde responde página vacía como éxito; un `confirm` ajeno o
vencido responde `not_current` y nunca acredita; un fallo de lectura responde `503`. El marker, la
forma exacta de la entrada y los límites son los del [contrato HTTP](./TECH-BOARD-AVISOS-V1-HTTP.md).

## Fuera de alcance

Cola/admisión general de avisos, otros mensajes, otros canales, otros destinos, grants nuevos,
fallback de Access, rutas de publicación o historial para el transporte, canario productivo,
despliegue y cualquier cambio de Traditore o del lector vivo. La configuración predeterminada no
enciende el montaje.
