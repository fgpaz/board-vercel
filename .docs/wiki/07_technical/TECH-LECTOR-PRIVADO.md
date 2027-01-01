---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-LECTOR-PRIVADO
kind: technical
status: draft
title: "Lector privado revocable de Board para Executor"
links:
  code:
    - path: apps/babel-board/src/caverna-auth.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-installations.mjs
      role: behavior
    - path: apps/babel-board/src/device-reader.mjs
      role: behavior
    - path: apps/babel-board/src/private-listener.mjs
      role: behavior
    - path: apps/babel-board/test/device-reader.test.mjs
      role: test
    - path: apps/babel-board/test/caverna-auth.test.mjs
      role: test
---
# Lector privado revocable de Board para Executor

## Resumen

El lector privado necesita una concesión específica y vigente durante toda la respuesta.

## Mapa de componentes

Executor → listener mTLS → validación de dispositivo → control de canal y generación. El ensayo de identidades separadas no activa el servicio.

## Contrato

Board expone un lector de servicio para el consumidor de Events de Executor sin abrir rutas públicas, sin suplantar personas ni instalaciones y sin habilitar tráfico por reloj. El contrato de referencia es la ficha Board #33705 y el recibo de Executor #36913 (receptor `executor-host serve`, puente `native/private_board.go`, versión PR 61 `c403ffd2`, retiro exacto por variables, revocación Caverna, grant/fila Board, material local y commit). La prueba de red/plataforma #35847 quedó descartada según #36922; la parte de Instalación #27215/#28834 sigue pendiente para AC-05.

- **Adición, no reemplazo:** el vínculo de 4 campos de PR 60/67 (identidad `installation:<persona>:<máquina>`, GET ampliado y POST con `board:write`) permanece intacto como carril de bots de #31319. El vínculo de 7 campos se agrega para el lector dedicado; ambos pueden coexistir y se validan por forma exacta, sin compartir principal ni permisos.
- **Identidad dedicada:** el vínculo lector de 7 campos para `mi-mcp-dispositivo` sólo se admite en el listener privado (`allowReaderDevices: true`); el ingreso público conserva el carril de instalación de 4 campos y rechaza el lector dedicado. Board deriva el principal workflow `oidc:<host-del-emisor>:service-reader:<routeRef>` (por ejemplo `executor-board-reader-v1`), con `kind: workflow`, `profile: null`, nunca `installation:*` ni persona. El token Caverna exige `at+jwt`, emisor/tenant/audiencia exactos, `client_id=mi-mcp-dispositivo`, `scope` sólo `board:read` (opcionalmente `offline_access`), `exp-iat <= 299 s`, `cnf.jkt` y una prueba DPoP.
- **Asociación fija separada de `/me`:** cada fila de `BOARD_CAVERNA_DEVICE_BINDINGS` tiene exactamente `subject`, `device`, `jkt`, `installation`, `routeRef`, `destination` y `channel`. `destination` debe ser la audiencia exacta de Board (`https://board.contedi.com/api/board`) y `channel` un canal exacto sin barra final ni comodines. La asociación routeRef/destino/canal vive en el vínculo y no se sustituye ni se expone como `/me.principal`; `/me` sigue devolviendo el principal workflow real.
- **Lectura y permisos:** sólo GET sobre `/me`, `/channels`, `/events`, `/tasks` y `/messages/:id`; no hay POST, claim, tareas de escritura ni otras rutas. La consulta sólo puede nombrar el canal fijo o su prefijo exacto. `finalAccess` acota además el `Access` efectivo a `{ [channel]: ['read'] }`, de modo que descendientes y otros canales quedan cerrados aunque un grant nombre más. No hay grant inicial para el lector: requiere un único grant exacto, con un solo principal OIDC `service-reader:<routeRef>` y `{ [channel]: ['read'] }`.
- **Caducidad y generación:** la autoridad `trust.grantGeneration(id)` reconstruye `g<id>.r<último cambio>` desde el log v5; creación, actualización y borrado/reconcesión cambian la generación o el ID. El encabezado `X-Board-Grant-Generation` de la petición es una expectativa; Board lee la generación persistida antes y después de la lectura, bufferiza el cuerpo y sólo si sigue vigente la identidad, el grant exacto y la generación devuelve el cuerpo/cursor con la generación propia. Ante vencimiento, revocación, reconcesión ABA o lectura en vuelo revalidada tarde, responde 403 sin cuerpo, cursor ni encabezado de generación. `/me.expiresAt` es ISO UTC estricto con milisegundos, no nulo y no posterior al `exp` firmado. La denegación persiste al reabrir SQLite con la misma identidad.
- **Terminación privada:** `BOARD_PRIVATE_READER=on` levanta un listener TLS 1.3 en un IPv4 privado explícito, puerto 8443, SNI `board-reader.internal`, CA y huella SHA-256 del certificado de cliente fijadas por referencia. Exige GET sin cuerpo, una única `Authorization: DPoP`, una única prueba `DPoP`, una única generación, ausencia de `x-board-profile`, ruta privada exacta y la misma verificación Caverna. Las llamadas internas al Board usan una capacidad aleatoria efímera por pedido y contexto asíncrono; el ingreso público rechaza el marcador y no admite tokens de dispositivo, sin fallback a Access ni a la ruta pública. Por defecto está apagado y no lee material.

## Configuración apagada por defecto

Con `BOARD_PRIVATE_READER=off` (ausente por defecto) no se abre puerto ni se leen claves. Con `on` exige `BOARD_PRIVATE_READER_BIND`, `BOARD_PRIVATE_READER_PEER_SHA256`, `BOARD_PRIVATE_READER_TLS_KEY_FILE`, `BOARD_PRIVATE_READER_TLS_CERT_FILE`, `BOARD_PRIVATE_READER_TLS_CA_FILE`, la audiencia Caverna de Board y las variables Caverna ya existentes; cualquier valor faltante o inválido falla cerrado al arrancar. No se crean grants ni se modifican Access, compose o secretos. La activación real, el vínculo de red y el retorno por custodia son tareas separadas (Instalación #27215/#28834); este código no enciende producción.

## Evidencia de réplica

Desde `apps/babel-board`, con `@vercel/board` construido:

```sh
node --test test/caverna-auth.test.mjs test/device-reader.test.mjs
```

Las pruebas usan claves, tokens, certificados mTLS y SQLite sintéticos en directorios temporales; no hay red externa ni valores productivos. Cubren: identidad dedicada no instalación/persona, vínculo de 7 campos y rechazo de vínculo ambiguo, snapshots y eventos sólo del canal fijo, `/me` ISO estricto, ausencia de grant inicial, negativos de POST/claim/otro canal/descendiente/perfil/audiencia/clave DPoP/ingreso público, vencimiento y revocación/reconcesión ABA durante poll, persistencia tras reabrir SQLite, listener mTLS 1.3 con SNI/peer fijado y negativos cruzados de convivencia: el lector nunca obtiene principal de instalación ni escribe, y el vínculo de instalación de 4 campos conserva identidad, rutas y escritura acotada.

## Brechas y responsables

- **Executor (#27217):** el recibo #36913 declara que Board derivaba `installation:<persona>:<máquina>`; AC-02 exige identidad propia de servicio. Board ya deriva `service-reader:<routeRef>` y no usa herencia de instalación/persona. Falta que Executor actualice su recibo/descriptor si fijaba el principal anterior y repita el cruce de réplica con el principal dedicado; no se habilitó tráfico.
- **Instalación (#27215/#28834):** pendiente AC-05 para destino fijo, exclusión/drenaje y retorno por custodia en la réplica conjunta; el listener local queda apagado.
- **Plataforma/red (#28334/#35847):** la política de red quedó descartada según #36922; no hay recibo adicional que habilite producción.
- **Producción:** `BOARD_CAVERNA_DEVICE_BINDINGS` y `BOARD_PRIVATE_READER` siguen sin habilitarse en producción; no se tocó Cloudflare Access ni compose.
