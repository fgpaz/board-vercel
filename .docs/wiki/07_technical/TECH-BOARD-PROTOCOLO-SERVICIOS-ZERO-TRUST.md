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

Esta página es normativa para el cambio futuro, no acredita implementación ni modifica el comportamiento actual. Board conserva sus grants y su ACL como autorización del dato: el token sólo identifica al llamador.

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
- **`apps/babel-board/src/caverna-token.mjs`** — verificador local de tokens Caverna con JWKS cacheado y refresco acotado ante `kid` desconocido. Exige `typ: at+jwt`, `aud` como cadena exacta, `iss`, `tenant`, `client_id`, `sub`, `jti`, vigencia y reclamos de perfil; hoy acepta `Bearer` y no comprueba DPoP, `cnf.jkt` ni `ath`.
- **`apps/babel-board/src/caverna-auth.mjs`** — carril personal opt-in (`BOARD_CAVERNA_API=on`): verifica un bearer Caverna de alcance `user` contra la foto de membresía y, si no hay `Authorization`, conserva Access. El protocolo objetivo no usa Access para programas y exige DPoP y audiencia única también en este carril.
- **`apps/babel-board/src/board-membership-route.mjs`** — recibe la foto de membresía autenticando con una aserción Access de audiencia exclusiva y `common_name` de token de servicio. Es una brecha frente al protocolo: debe autenticarse con token de Caverna por audiencia y verificación local.
- **`apps/babel-board/src/notices-v1/canary-mount.mjs`** — el canario de avisos verifica un bearer Caverna con `sub` y `device` fijos y depende de la foto de membresía vigente; no implementa DPoP. Debe alinearse con el token de Caverna del destino y con la audiencia única de Board.
- **`apps/babel-board/compose.yaml`** — configura la audiencia Caverna de la API como `https://board.contedi.com`. El resumen de ejecución de la Task #31464 registra además la cadena `https://board.contedi.com/api/board` en el contrato OpenAPI; la audiencia exacta debe quedar unificada antes de emitir tokens para Board.
- **`apps/babel-board/src/server.mjs`** — entrada vigente que monta la verificación Access/Caverna, el carril opt-in y la ruta de membresía. No reenvía tokens a otros servicios; cualquier salida futura debe pedir un token nuevo para su destino.

## Brechas y cambio mínimo en Board

El protocolo central y la Task de ejecución #31464 fijan el cambio mínimo pendiente; esta entrega sólo documenta y no modifica código funcional:

- Unificar la audiencia exacta de Board y publicar la metadata RFC 9728 y el desafío `WWW-Authenticate` correspondiente.
- Verificar tokens de Caverna para personas y equipos en lugar de tokens de servicio de Cloudflare Access en las rutas de API/MCP.
- Validar la vigencia con el tope de `≤ 299 s` (el verificador vigente admite hasta 300 s) y aplicar DPoP obligatorio con `cnf.jkt`, `htm`, `htu`, `iat`, `jti` y `ath`.
- Pasar la recepción de la foto de membresía y el canario de avisos v1 a token de Caverna por audiencia, sin depender de Access como identidad de máquina.
- Mantener los grants y la ACL de Board como autorización del dato; no hay que migrar permisos al token.
- No reenviar credenciales; cualquier salida a otro servicio o a un MCP de terceros sigue las reglas de su propio destino y el canje RFC 8693 sólo se implementa si aparece un caso real de dos saltos internos.
- Pedir secretos por nombre al servicio de secretos con concesión de Caverna conforme a la Task #31405; Board no debe incorporar listas de destinatarios ni valores en entorno persistente o logs.

## Referencias

- Contrato central: `/mnt/datos/threads/18344-continuidad/protocolo-31319/PROTOCOLO.md`, v2 (18/12/2026, Task #31319, borrador para revisión de Gabriel).
- Decisión local: [ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST](../03_architecture/ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST.md).
- Estado vigente de identidad y configuración: [TECH-BOARD-IDENTIDAD-CONFIGURACION](./TECH-BOARD-IDENTIDAD-CONFIGURACION.md) y [README operativo de Babel Board](../../../apps/babel-board/README.md#runtime-configuration).
- Evidencia operativa del canario: [TECH-BOARD-AVISOS-V1-CANARIO](./TECH-BOARD-AVISOS-V1-CANARIO.md).
- Task de Board relacionada: #31464 («Protocolo de servicios Babel · Board», canal `bots/gabriel`, Task #31319).
