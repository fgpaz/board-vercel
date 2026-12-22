---
wiki_contract: WIKI-CONTRACT-v1
id: ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST
kind: decision
status: draft
title: "Adoptar el protocolo único de servicios zero trust en Babel Board"
---
# Adoptar el protocolo único de servicios zero trust en Babel Board

## Contexto

Babel decidió un protocolo único de servicios zero trust en la Task #31319; el contrato central es `/mnt/datos/threads/18344-continuidad/protocolo-31319/PROTOCOLO.md`, **v2** (18/12/2026, Task #31319, borrador para revisión de Gabriel). Hoy cada servicio de Babel se autentica de forma distinta: Cloudflare Access autentica personas y también programas mediante tokens de servicio, hay tokens estáticos y credenciales de larga vida, y Board mantiene un carril personal Caverna opt-in mientras su recepción de foto de membresía y parte de sus avisos siguen usando Access.

Board es un recurso HTTP con grants y ACL propios; necesita una norma única para saber quién llama, con qué audiencia, cómo se verifica localmente, cómo se pide un secreto y qué no se puede reenviar. El estado vigente de su identidad y configuración está en [TECH-BOARD-IDENTIDAD-CONFIGURACION](../07_technical/TECH-BOARD-IDENTIDAD-CONFIGURACION.md), y el detalle operativo del protocolo en [TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST](../07_technical/TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md).

## Decisión

Babel Board adopta como norma el protocolo central v2:

- Cloudflare Access queda sólo para personas (login y consolas); no autentica programas ni servicios.
- Caverna es el único emisor de identidad de servicios y emite un JWT RFC 9068 (`typ: at+jwt`) con una única audiencia exacta por destino y vigencia `exp − iat ≤ 299 s`.
- Cada servicio verifica localmente con JWKS de Caverna en caché, sin consultar a Caverna por pedido.
- DPoP (RFC 9449) es obligatorio desde el inicio para equipos y servicios: el token se ata a la clave en `cnf.jkt` y cada pedido lleva prueba `DPoP` con `htm`, `htu`, `iat`, `jti` y `ath`, con rechazo de repeticiones.
- Nadie reenvía un token recibido; cada salto pide un token nuevo para su destino. El canje RFC 8693 en nombre de una persona queda definido y sólo se implementa cuando exista un caso real de dos saltos internos; terceros usan la credencial OAuth de su proveedor en Executor.
- Los secretos se piden por nombre (proyecto, entorno y nombres) con concesión de Caverna; el almacén cifrado queda debajo y el valor nunca se escribe en el filo, en entorno persistente ni en logs. El diseño de autorizaciones queda en la Task #31405.
- Board conserva sus grants y su ACL como autorización del dato; el token sólo identifica. La salida se limita a los destinos necesarios, la entrada es sólo por Cloudflare Tunnel y cada salto deja traza sin secretos correlacionada por Task.

La decisión es documental en esta entrega: no cambia código funcional, no migra identidades ni despliega nada. Las brechas concretas y el cambio mínimo de Board quedan registrados en [TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST](../07_technical/TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md#brechas-y-cambio-mínimo-en-board).

## Consecuencias

- Las rutas de API y MCP de Board dejarán de aceptar tokens de servicio de Cloudflare Access como identidad de programas y equipos; las personas conservan Access para login y consolas.
- Board unificó su audiencia exacta en `https://board.contedi.com/api/board`, publica metadata RFC 9728 y `WWW-Authenticate`, y valida `≤ 299 s` y DPoP para tokens con `cnf.jkt`. El carril personal opt-in mantiene `caverna-executor`; el cliente de dispositivo `mi-mcp-dispositivo` mantiene el vínculo explícito de 4 campos como instalación con prueba DPoP y membresía vigente, y agrega el vínculo explícito de 7 campos para el lector dedicado de sólo lectura y canal exacto; ambos permanecen deshabilitados por defecto (matriz en [TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST](../07_technical/TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md#compatibilidad-de-clientes-caverna-executor-y-mi-mcp-dispositivo)).
- La foto de membresía y los avisos v1 todavía se autentican con Access y bearer Caverna sin DPoP; deben pasar a token de Caverna por audiencia.
- Ningún servicio de Board puede reenviar el token recibido; si necesita otro destino, pide un token nuevo con su identidad o la de la persona según el caso.
- Los grants de Board no se mueven al token ni cambian por esta decisión; la autorización del dato sigue siendo local.
- Cualquier cambio de código o prueba para cerrar estas brechas requiere su propia Task de ejecución y verificación; esta decisión no acredita cumplimiento ni aceptación.

## Alternativas descartadas

- **Usar tokens de servicio de Cloudflare Access para programas:** Access es sólo para personas y no debe ser identidad de servicios; además mezcla el perímetro con la decisión de permisos.
- **Reenviar el token recibido entre servicios:** un token de audiencia A no sirve para B; reenviarlo rompe la audiencia exacta, facilita el robo y contradice la regla de un token por salto.
- **Confiar en la red privada, loopback o cabeceras internas:** ninguna de esas señales autentica por sí sola.
- **Mantener permisos de secretos en listas de SOPS, colecciones de Vaultwarden, variables o briefs:** duplica la verdad y permite accesos cruzados; la autorización debe vivir en Caverna y el almacén sólo guarda cifrado.
- **Posponer DPoP:** Gabriel decidió DPoP obligatorio desde el inicio para equipos y servicios; un token copiado no debe servir en otro equipo.
- **Adoptar otra malla de identidad para este cambio (por ejemplo SPIFFE/SPIRE):** el protocolo central pide el protocolo de Babel directo y retira mallas o confianzas paralelas.
