---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST
kind: technical
status: draft
title: "Protocolo único de servicios zero trust en Babel Board"
links:
  code:
    - path: apps/babel-board/src/access.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-token.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-auth.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-dpop.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-installations.mjs
      role: behavior
    - path: apps/babel-board/src/device-reader.mjs
      role: behavior
    - path: apps/babel-board/src/private-listener.mjs
      role: behavior
    - path: apps/babel-board/src/protected-resource.mjs
      role: behavior
    - path: apps/babel-board/src/board-membership-route.mjs
      role: behavior
    - path: apps/babel-board/src/notices-v1/canary-mount.mjs
      role: behavior
    - path: apps/babel-board/compose.yaml
      role: contract
---
# Protocolo único de servicios zero trust en Babel Board

## Resumen

El contrato central es `/mnt/datos/threads/18344-continuidad/protocolo-31319/PROTOCOLO.md`, **v2** (18/12/2026, Task #31319), con estado declarado allí como borrador para revisión de Gabriel. Este documento lo resume para Board sin copiarlo entero y fija cómo se comunican y autentican personas, equipos, agentes y servicios. La decisión local está en [ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST](../03_architecture/ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST.md); el estado vigente de identidad y configuración de Board sigue en [TECH-BOARD-IDENTIDAD-CONFIGURACION](./TECH-BOARD-IDENTIDAD-CONFIGURACION.md).

Esta página describe el estado implementado y las brechas verificadas contra el protocolo; no acredita despliegue ni aceptación en uso real. Board conserva sus grants y su ACL como autorización del dato: el token sólo identifica al llamador.

## Reglas del protocolo

- **Cloudflare Access es sólo para personas.** Sirve para login y control del equipo; no autentica programas ni servicios. Access no decide permisos: los decide Caverna y cada servicio dueño del dato.
- **Caverna es el único emisor de identidad de servicios.** Un equipo, agente o servicio pide un token de Caverna por cada servicio de destino presentando la prueba de su identidad. El token es un JWT RFC 9068 (`typ: at+jwt`), firmado por Caverna, con una sola audiencia exacta (el destino), vigencia `exp − iat ≤ 299 s` y los reclamos `iss`, `sub`, `device`, `tenant`, `client_id`, `scope` y `jti`. Sin token válido se niega.
- **Verificación local con JWKS.** Cada servicio verifica la firma, emisor, audiencia exacta, tipo y vigencia con las claves públicas de Caverna en caché local; no consulta a Caverna por cada pedido. Un `kid` desconocido puede forzar una actualización acotada del JWKS; un fallo de transporte no convierte un token inválido en admisión.
- **DPoP obligatorio (RFC 9449).** Desde el inicio, equipos y servicios atan el token a su clave: al pedir el token firman una prueba que Caverna registra en `cnf.jkt`. En cada pedido al destino presentan `Authorization: DPoP <token>` y una prueba `DPoP` firmada con la misma clave que declara método (`htm`), URL (`htu`), momento (`iat`), identificador único (`jti`) y hash del token (`ath`). El servicio verifica la firma contra la huella del token y que coincidan método, URL y hash; rechaza un `jti` repetido con una caché corta en memoria. Un token copiado no sirve en otro equipo.
- **Nadie reenvía un token recibido.** Cada salto presenta el token de su propio destinatario. Si un servicio necesita hablar con otro en nombre de una persona, pide un token nuevo para ese destino con su propia identidad o con la de la persona, según el caso. El canje de token RFC 8693 en nombre de una persona queda definido en el contrato central y sólo se implementa cuando exista un caso real de dos saltos internos; no se usa para servicios de terceros. Ante un MCP externo, Executor usa la credencial OAuth del proveedor guardada para esa persona y nunca deja salir un token de Caverna.
- **Cada servicio decide los permisos del dato.** El token dice quién es; no concede acceso por sí solo. Board sigue decidiendo con sus grants y su ACL; los roles de una foto de membresía no otorgan permisos.
- **Secretos por nombre vía Caverna.** El pedido indica proyecto, entorno y nombres de secreto; la autorización es la concesión de Caverna para este equipo, proyecto y entorno. El servicio de secretos comprueba la concesión, descifra y devuelve sólo esos nombres sobre TLS. SOPS y Vaultwarden quedan debajo como almacén cifrado y el solicitante es agnóstico de dónde están guardados. El valor no se escribe en el filo, en variables persistentes ni en logs; el equipo no guarda secretos y, si necesita trabajo sin conexión, sólo conserva una copia cifrada de vida corta. El diseño detallado de autorizaciones queda en la Task #31405.
- **Entrada y salida acotadas.** La entrada es sólo por Cloudflare Tunnel, sin puertos públicos; la salida se limita a los destinos necesarios. Estar en la misma red privada, llegar por loopback o loopback interno, traer una cabecera interna o haberlo dicho un bot no autentica por sí solo.
- **Traza sin secretos.** Cada salto deja quién, servicio, operación, resultado, código y duración, correlacionada por número de Task y sin valores de credenciales.

## Mapa de componentes

- **Contrato central v2** — `/mnt/datos/threads/18344-continuidad/protocolo-31319/PROTOCOLO.md` (Task #31319) define reglas, casos de coordinación, DPoP, secretos y orden de trabajo para todos los servicios de Babel.
- **`apps/babel-board/src/access.mjs`** — verificador vigente de Cloudflare Access: resuelve personas e instalaciones desde la aserción Access. En el protocolo objetivo Access queda limitado a personas; la identidad de programas y equipos pasa a Caverna.
- **`apps/babel-board/src/caverna-token.mjs`** — verificador local de tokens Caverna con JWKS cacheado y refresco acotado ante `kid` desconocido. Exige `typ: at+jwt`, `alg: RS256`, `aud` como cadena exacta, `iss`, `tenant`, `client_id`, `sub`, `jti`, vigencia `≤ 299 s` y perfiles exactos: `user` para el carril personal y `membership:write` (con `device` obligatorio) para el receptor de foto. No interpreta DPoP, `cnf.jkt` ni `ath` por sí solo; eso lo hace la capa de autenticación.
- **`apps/babel-board/src/caverna-auth.mjs`** — carril personal opt-in (`BOARD_CAVERNA_API=on`): verifica el token Caverna de alcance `user` para el cliente configurado, exige prueba DPoP y `cnf.jkt` cuando el token está atado, rechaza un token atado enviado como `Bearer`, valida `htm`, `htu`, `iat`, `jti`, `ath` y repeticiones, y resuelve a una persona configurada contra la foto de membresía. Un bearer sin `cnf` sigue aceptándose como transición. El vínculo de dispositivo de 4 campos conserva el carril de instalación (`installation:<persona>:<máquina>`, GET ampliado y POST con `board:write` según PR 60/67). El vínculo de 7 campos es un lector dedicado (`allowReaderDevices: true`, sólo en el listener privado): exige `scope` sólo `board:read`/`offline_access`, DPoP y deriva el workflow `service-reader:<routeRef>`, nunca `installation:*` ni persona. Sin `Authorization` conserva Access; un `Authorization` inválido no recurre a Access. Rechaza al arrancar si el cliente personal configurado es `mi-mcp-dispositivo`.
- **`apps/babel-board/src/device-reader.mjs`** — barrera de salida del lector privado: comprueba la identidad de servicio y el grant exacto contra la generación persistida de Board antes y después de la lectura, bufferiza el cuerpo y sólo entonces libera bytes con `X-Board-Grant-Generation`; vencimiento, revocación o reconcesión ABA en vuelo devuelven 403 sin cuerpo, cursor ni generación.
- **`apps/babel-board/src/private-listener.mjs`** — terminación privada opcional (`BOARD_PRIVATE_READER=on`, por defecto `off`): TLS 1.3, IPv4 privado explícito, SNI `board-reader.internal:8443`, CA y huella SHA-256 de cliente fijadas, capacidad efímera por pedido y sin admisión pública del marcador.
- **`apps/babel-board/src/caverna-dpop.mjs`** — verificación DPoP RFC 9449 compartida por el carril personal y el receptor opt-in de foto: prueba `dpop+jwt`, JWK público sin miembros privados, thumbprint igual a `cnf.jkt`, firma, `htm`, `htu`, `ath`, `iat` ±60 s, `jti` no vacío y caché corta de repeticiones.
- **`apps/babel-board/src/protected-resource.mjs`** — publica la metadata RFC 9728 del recurso `https://board.contedi.com/api/board` y construye el desafío `WWW-Authenticate` con alcance `user`.
- **`apps/babel-board/src/board-membership-route.mjs`** — recibe la foto de membresía: por defecto autentica una aserción Access de audiencia exclusiva y `common_name` de token de servicio; el modo opt-in `BOARD_MEMBERSHIP_CAVERNA=on` verifica localmente un token de servicio Caverna `at+jwt` + DPoP contra el JWKS cacheado, con configuración completa o fallo de arranque, y mantiene la única escritura de custodia y su ACK. No hay fallback entre modos.
- **`apps/babel-board/src/notices-v1/canary-mount.mjs`** — el canario de avisos verifica un bearer Caverna con `sub` y `device` fijos y depende de la foto de membresía vigente; no implementa DPoP. Debe alinearse con el token de Caverna del destino y con la audiencia única de Board.
- **`apps/babel-board/compose.yaml`** — configura la audiencia Caverna de la API como `https://board.contedi.com/api/board` y el único cliente personal por defecto como `caverna-executor`. No configura ni habilita `mi-mcp-dispositivo`, `BOARD_CAVERNA_DEVICE_BINDINGS` ni `BOARD_PRIVATE_READER`; la recepción de foto sigue en Access por defecto y no configura `BOARD_MEMBERSHIP_CAVERNA`.
- **`apps/babel-board/src/server.mjs`** — entrada vigente que monta la verificación Access/Caverna, el carril opt-in, la metadata RFC 9728, el desafío `WWW-Authenticate` en 401 y la ruta de membresía. No reenvía tokens a otros servicios; cualquier salida futura debe pedir un token nuevo para su destino.

## Compatibilidad de clientes: `caverna-executor` y `mi-mcp-dispositivo`

The personal verifier accepts its configured client and exact scope `user`. It cannot use the device client. The installation verifier is off by default, including in compose. Discovery of scopes is not evidence of a device grant.

With API and membership enabled, `BOARD_CAVERNA_DEVICE_BINDINGS` is a private deployment JSON array. Do not publish real rows. It admits two explicit binding shapes; mixed partial shapes are rejected. The existing installation lane (4 fields) is preserved intact and is the zero-trust path for bots planned in #31319.

### Vínculo de instalación (4 campos, PR 60/67)

Each legacy row pins exactly `subject`, `device`, `jkt` (public key thumbprint), and `installation` (existing person@machine). Devices, keys and installation names must be unique. A verified device token and proof must match the row, audience, issuer, tenant, and current membership owner. The resulting identity is the existing installation workflow `oidc:<issuer-host>:installation:<person>:<machine>`, never the person. Removing a row and restarting disables that mapping. No new grants are seeded.

- `board:read`: mounted GET for me, openapi.json, actors, threads, tasks, messages and numeric message IDs, plus events and channels. Board's own grants still limit both reads to the channels the actor can already read; another channel delivers no events and does not appear in channels.
- Also `board:write`: mounted POST for messages and tasks, plus claim, renew, release, complete and block on numeric Task IDs. `offline_access` grants no operation. Other scopes and routes are not admitted.
- Board grants remain independently necessary. The local HTTP integration in `apps/babel-board/test/caverna-auth.test.mjs` checks an allowed post, a denied post under the same token, a read-only token, and that `events` and `channels` return only readable channels without delivering another channel's data. This does not establish live issuance, a production installation binding or approval to remove Access.

### Lector privado dedicado (7 campos, AC-01..AC-04)

A second row shape pins exactly `subject`, `device`, `jkt`, `installation`, `routeRef`, `destination` and `channel`; all seven values are required. Devices, keys, installations and routeRef values must be unique; `destination` is the exact Board audience and `channel` an exact channel without subtree wildcard. A verified reader token and proof must match the row, audience, issuer, tenant, membership owner and fixed channel/query. The resulting identity is `oidc:<issuer-host>:service-reader:<routeRef>`, never the person and never `installation:*`. Removing a row and restarting disables that mapping. No new grants and no installation/person inheritance are created.

- This dedicated reader lane is admitted only on the opt-in private listener (`BOARD_PRIVATE_READER=on`); public ingress keeps the 4-field installation lane and rejects the 7-field reader lane, without fallback to Access or a public route. See [TECH-LECTOR-PRIVADO](./TECH-LECTOR-PRIVADO.md).
- Reader token scope must be `board:read`, optionally with `offline_access`; `board:write` and any other scope are rejected. The only routes are GET `/me`, `/channels`, `/events`, `/tasks` and `/messages/:id`; POST, claims and writes are denied. Installation-only routes such as `/openapi.json`, `/actors` and `/threads` are also denied to the reader.
- `finalAccess` narrows the reader to exact `{ [channel]: ['read'] }`. Board grants remain independently necessary: there must be exactly one grant naming only the dedicated principal with `{ [channel]: ['read'] }`, and its persisted generation is checked before and after each read. Another channel, a descendant, an oversized grant, `x-board-profile` or a missing/mismatched `X-Board-Grant-Generation` is denied. Reader responses are buffered; a 200 releases body/cursor and Board's own generation only, while expiry/revocation/ABA in flight returns 403 with no body/cursor/generation.
- The local HTTP and listener integration in `apps/babel-board/test/caverna-auth.test.mjs` and `apps/babel-board/test/device-reader.test.mjs` checks the dedicated principal, snapshots/events limited to the fixed channel, strict `/me.expiresAt`, negative matrix (write, other channel, descendant, profile, audience, DPoP key, public ingress), in-flight expiry/revocation/ABA, SQLite reopen persistence, synthetic mTLS 1.3 and coexistence negatives: the reader never gets installation principal or write, while the 4-field installation lane keeps its identity, write ceiling and broader reads. This does not establish live issuance, a production binding, Instalación #27215/#28834 custody return or approval to enable traffic.

## Recepción de foto con token de servicio Caverna (opt-in)

La ruta `POST /api/v1/board/membership/photo` sigue apagada por defecto (`BOARD_MEMBERSHIP_PHOTO=off`). Con `BOARD_MEMBERSHIP_PHOTO=on`, el modo por defecto y de producción es Access (`BOARD_MEMBERSHIP_ACCESS_AUD` y `BOARD_MEMBERSHIP_ACCESS_CLIENT_ID`); no se mezcla con variables Caverna. El modo opt-in se enciende con `BOARD_MEMBERSHIP_CAVERNA=on` y exige la composición completa: `BOARD_MEMBERSHIP_TENANT`, `BOARD_MEMBERSHIP_PROJECT`, `BOARD_MEMBERSHIP_EPOCH`, `BOARD_MEMBERSHIP_CAVERNA_ISSUER`, `_JWKS_URI`, `_AUDIENCE` exactamente igual a `${BOARD_URL}/api/v1/board/membership/photo` (producción `https://board.contedi.com/api/v1/board/membership/photo`), `_TENANT` igual a `BOARD_MEMBERSHIP_TENANT`, `_CLIENT_ID` reservado `svc_*`, `_SUB` y `_DEVICE`. El alcance esperado es fijo `membership:write` y el token debe estar atado a DPoP por `cnf.jkt`; los valores se configuran por referencia y nunca se registran tokens, pruebas ni secretos.

Orden de verificación: una única `Authorization: DPoP` y una única prueba `DPoP` (sin fallback a Access, cookies ni tokens reenviados); token verificado localmente contra el JWKS cacheado (sin llamada al emisor por petición; refresco acotado ante `kid` desconocido), RS256 estricto `at+jwt`, emisor/audiencia/tenant/`client_id` exactos, `sub`/`device` presentes, `exp - iat <= 299 s`, `exp`/`iat` frescos, `jti` no vacío, alcance exacto `membership:write` y `cnf.jkt`; prueba DPoP con JWK público cuyo thumbprint coincide con `cnf.jkt`, firma válida, `htm=POST`, `htu` exacta al destino configurado, `ath`, `iat` ±60 s y `jti` único contra repeticiones; después coincidencia exacta de `sub`/`device` configurados; recién entonces se leen hasta 256 KiB de bytes y sólo una verificación completa llega a la custodia `boardMembership.receive` y a su ACK durable. Fallos: 401 para credencial, token, prueba, esquema o claims inválidos/vencidos/repetidos; 403 para token+prueba válidos de otro `sub`/`device`; 413 por cuerpo mayor a 256 KiB; 400 por foto inválida o rechazo de custodia; ninguno devuelve ACK ni modifica custodia.

Rollback: revertir el commit restaura el comportamiento Access; el valor de producción en `compose.yaml` no cambia, no hay migración ni datos de producción tocados y el formato de custodia es el mismo. Si se activara en el futuro, retirar `BOARD_MEMBERSHIP_CAVERNA=on` y restaurar la configuración Access revierte el modo. La activación real y el aprovisionamiento (cliente `svc_*`, concesión, clave DPoP, política de borde, consumidor y verificación en producción) siguen siendo tareas separadas (#31485/#31464); este cambio no los realiza ni retira Access, ni modifica el canario de notices, la API humana, Cloudflare o compose.

## Brechas y cambio mínimo pendiente en Board

- Mantener la audiencia exacta de Board, la metadata RFC 9728 y el desafío `WWW-Authenticate` ya publicados, y no habilitar clientes nuevos por defecto.
- Verificar tokens de Caverna para personas y equipos en lugar de tokens de servicio de Cloudflare Access en las rutas de API/MCP. El carril personal Caverna existe opt-in; falta retirar Access como identidad de máquina en el resto.
- La verificación DPoP con `cnf.jkt`, `htm`, `htu`, `iat`, `jti` y `ath` ya está implementada para tokens atados en el carril personal; falta verificar en producción la emisión, el vínculo aprobado y los grants del equipo antes de activar el carril.
- La recepción de la foto de membresía ya tiene el modo opt-in con token de servicio Caverna + DPoP y verificación local; producción sigue en Access por defecto y faltan la activación y el aprovisionamiento reales (#31485/#31464) antes de retirar Access como identidad de máquina. El canario de avisos v1 sigue pendiente de alinearse con el token Caverna del destino.
- Mantener los grants y la ACL de Board como autorización del dato; no hay que migrar permisos al token.
- No reenviar credenciales; cualquier salida a otro servicio o a un MCP de terceros sigue las reglas de su propio destino y el canje RFC 8693 sólo se implementa si aparece un caso real de dos saltos internos.
- Pedir secretos por nombre al servicio de secretos con concesión de Caverna conforme a la Task #31405; Board no debe incorporar listas de destinatarios ni valores en entorno persistente o logs.

## Referencias

- Contrato central: `/mnt/datos/threads/18344-continuidad/protocolo-31319/PROTOCOLO.md`, v2 (18/12/2026, Task #31319, borrador para revisión de Gabriel).
- Decisión local: [ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST](../03_architecture/ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST.md).
- Estado vigente de identidad y configuración: [TECH-BOARD-IDENTIDAD-CONFIGURACION](./TECH-BOARD-IDENTIDAD-CONFIGURACION.md) y [README operativo de Babel Board](../../../apps/babel-board/README.md#runtime-configuration).
- Evidencia operativa del canario: [TECH-BOARD-AVISOS-V1-CANARIO](./TECH-BOARD-AVISOS-V1-CANARIO.md).
- Task de Board relacionada: #31464 («Protocolo de servicios Babel · Board», canal `bots/gabriel`, Task #31319), pin #32224.
