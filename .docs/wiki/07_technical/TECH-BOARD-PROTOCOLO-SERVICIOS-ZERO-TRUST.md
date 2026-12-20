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
- **`apps/babel-board/src/caverna-token.mjs`** — verificador local de tokens Caverna con JWKS cacheado y refresco acotado ante `kid` desconocido. Exige `typ: at+jwt`, `alg: RS256`, `aud` como cadena exacta, `iss`, `tenant`, `client_id`, `sub`, `jti`, vigencia `≤ 299 s` y el perfil `exactScope: 'user'`. No interpreta DPoP, `cnf.jkt` ni `ath` por sí solo; eso lo hace la capa de autenticación.
- **`apps/babel-board/src/caverna-auth.mjs`** — carril personal opt-in (`BOARD_CAVERNA_API=on`): verifica el token Caverna de alcance `user` para el cliente configurado, exige prueba DPoP y `cnf.jkt` cuando el token está atado, rechaza un token atado enviado como `Bearer`, valida `htm`, `htu`, `iat`, `jti`, `ath` y repeticiones, y resuelve a una persona configurada contra la foto de membresía. Un bearer sin `cnf` sigue aceptándose como transición. Sin `Authorization` conserva Access; un `Authorization` inválido no recurre a Access. Rechaza al arrancar si el cliente personal configurado es `mi-mcp-dispositivo`.
- **`apps/babel-board/src/protected-resource.mjs`** — publica la metadata RFC 9728 del recurso `https://board.contedi.com/api/board` y construye el desafío `WWW-Authenticate` con alcance `user`.
- **`apps/babel-board/src/board-membership-route.mjs`** — recibe la foto de membresía autenticando con una aserción Access de audiencia exclusiva y `common_name` de token de servicio. Es una brecha frente al protocolo: debe autenticarse con token de Caverna por audiencia y verificación local.
- **`apps/babel-board/src/notices-v1/canary-mount.mjs`** — el canario de avisos verifica un bearer Caverna con `sub` y `device` fijos y depende de la foto de membresía vigente; no implementa DPoP. Debe alinearse con el token de Caverna del destino y con la audiencia única de Board.
- **`apps/babel-board/compose.yaml`** — configura la audiencia Caverna de la API como `https://board.contedi.com/api/board` y el único cliente personal por defecto como `caverna-executor`. No configura ni habilita `mi-mcp-dispositivo`.
- **`apps/babel-board/src/server.mjs`** — entrada vigente que monta la verificación Access/Caverna, el carril opt-in, la metadata RFC 9728, el desafío `WWW-Authenticate` en 401 y la ruta de membresía. No reenvía tokens a otros servicios; cualquier salida futura debe pedir un token nuevo para su destino.

## Compatibilidad de clientes: `caverna-executor` y `mi-mcp-dispositivo`

El pin #32224 de la Task #31464 pidió resolver el encaje del cliente DPoP de dispositivo `mi-mcp-dispositivo` con el cliente personal existente `caverna-executor`, sin debilitar controles, sin habilitar clientes nuevos por defecto ni confundir persona con equipo. La comparación siguiente es la verificada contra el contrato central v2, CT-CAVERNA-14/15, el código de `apps/babel-board` y sus pruebas sintéticas.

| Dimensión | `caverna-executor` (carril personal vigente) | `mi-mcp-dispositivo` (cliente de dispositivo DPoP) | Decisión y brecha en Board |
|---|---|---|---|
| Rol de identidad | Cliente del token personal; el sujeto se resuelve contra la foto de membresía a una persona configurada (`kind: person`). | Cliente público de alta y canje de dispositivo; identifica a un equipo/nodo aprobado en Caverna con `device` y `cnf.jkt`. | No se mapea a persona. Board no tiene hoy vínculo contrato-aprobado de `device` a una instalación ni a un `person@machine`; inventarlo confundiría equipo con persona. |
| `client_id` | Exactamente el configurado en `BOARD_CAVERNA_API_CLIENT_ID` (compose: `caverna-executor`). | Exactamente `mi-mcp-dispositivo`. | El carril personal acepta sólo el cliente configurado. Configurar `mi-mcp-dispositivo` como cliente personal se rechaza al arrancar. |
| Alcance (`scope`) | Exactamente `user`. | Scopes por aplicación de su recurso: `board:read`, `board:write` y `offline_access` para renovar; Caverna los emite como cadena separada por espacios. | Board no tiene contrato que traduzca `board:read`/`board:write` a permisos de su ACL (`read`, `post`, `react`, `label`, etc.); no se acepta el scope de aplicación en el carril personal. |
| DPoP y `cnf.jkt` | Token sin `cnf` puede entrar como `Bearer` en transición; token con `cnf.jkt` exige `Authorization: DPoP` y prueba `DPoP` válida con `htm`, `htu`, `iat`, `jti` y `ath`, más rechazo de repetición. | DPoP obligatorio desde el inicio; el token de dispositivo lleva `cnf.jkt` y cada pedido presenta `Authorization: DPoP` y prueba `DPoP`. | El verificador ya valida DPoP y `cnf.jkt` para tokens atados. Un token `mi-mcp-dispositivo` no entra por el carril personal, aunque la prueba sea válida. |
| Audiencia, emisor, tenant y vigencia | `aud` exacta `https://board.contedi.com/api/board`, emisor canónico de Caverna, `tenant` configurado, `typ: at+jwt`, `RS256`, `0 < exp − iat ≤ 299 s`. | La misma audiencia exacta de Board, emisor canónico, tenant y perfil de vigencia del protocolo. | Ya alineado en `createCavernaBearerVerifier` y en compose; metadata RFC 9728 y desafío 401 publicados para el recurso de Board. |
| Principal y grants | Persona configurada (`kind: person`) con la ACL y grants existentes de Board; el rol de la foto no concede permisos. | Identidad de equipo/nodo; los grants de Board no nombran dispositivos ni tienen semilla `installation:*` para ellos. | No se crean claims, principales ni grants nuevos. Sin binding y autorización aprobados, la respuesta correcta es denegar. |
| Estado por defecto | Único cliente configurado en `compose.yaml`; el carril Caverna sigue opt-in (`BOARD_CAVERNA_API=on`). | No está configurado en compose ni en el verificador personal. | Sin habilitación por defecto. El guard local de compose y las pruebas impiden que se cuele como cliente personal. |
| Datos faltantes para admitirlo | No falta nada para el carril personal actual. | Falta contrato de binding `device`→instalación/equipo en Board, definición de cómo `board:read`/`board:write` se aplican a la ACL y grants aprobados para esa identidad. | Hasta que existan esos datos, el token `mi-mcp-dispositivo` se rechaza en la API de Board (`401` en la práctica) y no se emiten claims ni permisos inventados. |

Pruebas sintéticas que sostienen la matriz (sin tráfico real ni secretos):

- `apps/babel-board/test/caverna-auth.test.mjs`: aceptación de tokens DPoP y Bearer del cliente personal, rechazo de tokens `mi-mcp-dispositivo` con prueba DPoP válida y con alcance `user`, y rechazo de arranque si se configura `mi-mcp-dispositivo` como cliente personal.
- `apps/babel-board/test/caverna-token.test.mjs`: rechazo por `client_id` de tokens `mi-mcp-dispositivo` con alcance de aplicación o `user`, verificación del límite de 299 s, audiencia exacta, alcance `user` y metadata RFC 9728; guard de `compose.yaml` que exige `caverna-executor` y la audiencia unificada y prohíbe `mi-mcp-dispositivo`.

## Brechas y cambio mínimo pendiente en Board

- Mantener la audiencia exacta de Board, la metadata RFC 9728 y el desafío `WWW-Authenticate` ya publicados, y no habilitar clientes nuevos por defecto.
- Verificar tokens de Caverna para personas y equipos en lugar de tokens de servicio de Cloudflare Access en las rutas de API/MCP. El carril personal Caverna existe opt-in; falta retirar Access como identidad de máquina en el resto.
- La verificación DPoP con `cnf.jkt`, `htm`, `htu`, `iat`, `jti` y `ath` ya está implementada para tokens atados en el carril personal; falta admitir el cliente de dispositivo cuando existan el contrato de binding de equipo, la traducción de alcances y los grants aprobados.
- Pasar la recepción de la foto de membresía y el canario de avisos v1 a token de Caverna por audiencia, sin depender de Access como identidad de máquina.
- Mantener los grants y la ACL de Board como autorización del dato; no hay que migrar permisos al token.
- No reenviar credenciales; cualquier salida a otro servicio o a un MCP de terceros sigue las reglas de su propio destino y el canje RFC 8693 sólo se implementa si aparece un caso real de dos saltos internos.
- Pedir secretos por nombre al servicio de secretos con concesión de Caverna conforme a la Task #31405; Board no debe incorporar listas de destinatarios ni valores en entorno persistente o logs.

## Referencias

- Contrato central: `/mnt/datos/threads/18344-continuidad/protocolo-31319/PROTOCOLO.md`, v2 (18/12/2026, Task #31319, borrador para revisión de Gabriel).
- Decisión local: [ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST](../03_architecture/ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST.md).
- Estado vigente de identidad y configuración: [TECH-BOARD-IDENTIDAD-CONFIGURACION](./TECH-BOARD-IDENTIDAD-CONFIGURACION.md) y [README operativo de Babel Board](../../../apps/babel-board/README.md#runtime-configuration).
- Evidencia operativa del canario: [TECH-BOARD-AVISOS-V1-CANARIO](./TECH-BOARD-AVISOS-V1-CANARIO.md).
- Task de Board relacionada: #31464 («Protocolo de servicios Babel · Board», canal `bots/gabriel`, Task #31319), pin #32224.
