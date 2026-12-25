---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-IDENTIDAD-CONFIGURACION
kind: technical
status: active
title: "Identidad y configuración de Babel Board"
links:
  code:
    - path: apps/babel-board/src/access.mjs
      role: behavior
    - path: apps/babel-board/src/grants.mjs
      role: behavior
    - path: apps/babel-board/src/share.mjs
      role: behavior
    - path: apps/babel-board/src/server.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-token.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-auth.mjs
      role: behavior
    - path: apps/babel-board/src/caverna-dpop.mjs
      role: behavior
    - path: apps/babel-board/src/board-membership-route.mjs
      role: behavior
    - path: apps/babel-board/src/protected-resource.mjs
      role: behavior
    - path: packages/board/src/server/trust.ts
      role: behavior
    - path: packages/board/src/server/a2.ts
      role: behavior
    - path: packages/board/src/store/sql.ts
      role: behavior
---
# Identidad y configuración de Babel Board

## Resumen

La descripción operativa vigente del arranque, las variables de entorno, la identidad verificada, los grants y sus límites está en [Babel Board server](../../../apps/babel-board/README.md#runtime-configuration), incluidas las secciones «Authorization decision» y «Seeded channels». Ese documento es la fuente de esos hechos mientras se mantenga el enlace; no se duplica aquí su contenido.

El objetivo normativo para comunicar y autenticar personas, equipos y servicios está en [Protocolo único de servicios zero trust](./TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md) y en su [decisión local](../03_architecture/ADR-BOARD-001-PROTOCOLO-SERVICIOS-ZERO-TRUST.md), que citan el contrato central v2. Esta página describe el estado vigente de identidad y configuración de Board; las diferencias con ese protocolo y el cambio mínimo se registran en la página del protocolo.

El canal tenant `config` no es el registro privado de las personas ni de las instalaciones: la lectura que sus grants dan y el alcance del aviso de cambios sensibles están declarados en el README, junto con la instrucción operativa. Lo que esta página fija es que ese canal no se usa como fuente de identidades.

Caverna aporta una foto de membresía que, por defecto, recibe el receptor `POST /api/v1/board/membership/photo` autenticado con una aserción Access de audiencia exclusiva de publicación. El receptor admite además un modo opt-in, apagado por defecto, con token de servicio Caverna `at+jwt` y prueba DPoP verificados localmente contra el JWKS cacheado, emisor/audiencia/destino/tenant/`client_id` `svc_*`/`sub`/`device` exactos, alcance fijo `membership:write` y `cnf.jkt`; la configuración incompleta o mezclada con Access impide arrancar y no hay fallback a Access, cookies ni tokens reenviados. La configuración exacta, el orden de verificación, los fallos y el rollback están en [MEMBERSHIP-PHOTO](../../../apps/babel-board/MEMBERSHIP-PHOTO.md); la activación y el aprovisionamiento siguen siendo tareas separadas (#31485/#31464) y producción mantiene Access. La API personal opt-in exige un token Caverna con audiencia Board, alcance `user` y el cliente configurado `caverna-executor`; si el token está atado con `cnf.jkt`, exige `Authorization: DPoP` y una prueba DPoP válida, mientras un bearer sin `cnf` sigue aceptado como transición. Además exige una foto vigente y un vínculo de despliegue con el principal Access de una persona conocida. El rol de la foto no concede permisos; las rutas usan la ACL normal de Board. Si se suministra `Authorization`, un token inválido no recurre a Access; sin esa cabecera se conserva Access para personas e instalaciones. El cliente de dispositivo `mi-mcp-dispositivo` no se admite por este carril ni se configura como cliente personal; la matriz de compatibilidad y los datos faltantes están en [TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST](./TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md#compatibilidad-de-clientes-caverna-executor-y-mi-mcp-dispositivo). El canario de avisos no forma parte de esta activación.

Los canales de compartir que crea `POST /babel/share` viven en el subespacio reservado `shared/v2/`: el identificador es determinista sobre el conjunto ordenado de personas. La exclusividad no depende de la ruta: una política local opt-in (`grantPolicy`) corre en la frontera autoritativa de mutación de grants de Board, antes del append condicional, y sólo acepta en ese subespacio el grant exacto de un conjunto de personas, con los permisos del share. Cualquier otra escritura ordinaria que otorgue acceso allí falla antes del commit, aunque sea concurrente; esa frontera cubre también al reconciliador de seeds y a cualquier ruta con autoridad propia. La evaluación usa las primitivas de acceso de Board sobre todo el subárbol reservado y sus reglas específicas; al reutilizar un grant existente vuelve a comprobar la exclusividad frente a los grants actuales. El contrato del canal y su alcance están en el README operativo enlazado; no se duplican aquí.

## Esquemas de etiquetas

El host lee `board.label-schemas` del canal exacto `config` con la convención de configuración compartida con el inbox. Si falta, no restringe publicaciones; si existe pero no se puede leer o su JSON o esquema es inválido, rechaza la publicación. Para cada publicación aplica el esquema del prefijo de canal más largo coincidente; no cambia los grants ni valida retroactivamente mensajes o cambios por la ruta de etiquetas.

En `POST /messages/{id}/edit`, tanto directamente como desde el inspector, un cuerpo JSON con la propiedad `labels` se rechaza con 400 antes de modificar el mensaje. El host inspecciona como máximo 64 KiB: un cuerpo mayor recibe 413. Las demás ediciones se entregan intactas a Board para su validación y ACL.

## Frentes y consultas de raíces

En el backend local, una raíz nueva marcada con la etiqueta `front` es un frente: `POST /messages`, `POST /tasks` y cada elemento de `POST /tasks/batch` exigen etiquetas `project` y `coordinator` no vacías. Si faltan, responden 400 `invalid_front`, con `front requires non-empty labels: ` seguido de los nombres faltantes en ese orden; el lote entero se rechaza. Las respuestas, adopciones, ediciones y raíces anteriores no se validan retroactivamente.

`GET /threads?project=...` y `?parent=...` comparan el valor exacto de la etiqueta en una raíz marcada con `front`, nunca en una respuesta; ambos filtros pueden combinarse y conservan ACL, paginación y vista compacta. `parent` es el ID de la raíz del frente padre, representado como texto; Board no comprueba su existencia ni alcance, y no concede ni propaga acceso por esa etiqueta. Una consulta solo devuelve hilos que el lector ya puede leer. No hay migración histórica.

## Directorio de proyectos: vigencia de origen

[CT-BABEL-DISTRIBUCION-01](https://github.com/fgpaz/babel/blob/main/.docs/wiki/07_technical/contracts/CT-BABEL-DISTRIBUCION-01.md), Board #42324 y #42282. Esta es la copia de **proyectos**, no el receptor de personas `/api/v1/board/membership/photo`. El módulo `apps/babel-board/src/project-projection.mjs` no abre una ruta ni concede a una instalación los derechos de una persona. La ruta autenticada vive en `project-receiver.mjs` (`POST /api/v1/board/projects/projection`), apagada por defecto tras `BOARD_CAVERNA_PUBLICATION`; el [README del servidor](../../../apps/babel-board/README.md#publishing-the-project-copy-post-apiv1boardprojectsprojection) define configuración, cuerpo, acuse y retorno.

**Correspondencia con la foto de membresía: no son equivalentes.** La foto cubre un solo proyecto, con roles (`owner`, `member`) e identidad `access_iss`/`access_sub`. La copia de proyectos es la foto completa de la empresa, con canal `project/<slug>`, estado, permisos y `userId` de Board. No se deriva una de otra ni se traducen roles a permisos. El productor debe asegurar que `userId` corresponde a la persona; Board sólo comprueba que esté configurada.

El adaptador de confianza fija `publication: {issuer, audience, epoch}` al abrir la copia de la empresa. Antes de llamar a `apply(body, proof)` debe autenticar al emisor, verificar el permiso del destino y vincular los datos de la prueba al cuerpo. El método **no autentica por sí solo**. `proof` lleva el emisor, la audiencia, `digest` calculado con `digestOf` del directorio y tiempos absolutos `issuedAt` y `validUntil` en milisegundos UTC. La huella incluye la empresa, época y versión. Cada renovación exige versión mayor.

La vigencia termina en el menor de `validUntil` y `issuedAt + leaseMs`, nunca más de 300 s desde la emisión. Un reintento no renueva. Una versión superior ya vencida desplaza a la anterior sin habilitar lecturas. Se rechaza un reloj no entero o una emisión futura. El lector no concede antes de la aplicación ni al vencer. La operación devuelve, después de confirmar la transacción, la versión, huella y caducidad que esa transacción vio. El publicador debe comprobarlas antes de retirar el pendiente.

La base fija el modo y el origen al abrir; cambiar de modo, emisor, destino o época requiere reinicialización autorizada con foto completa. No adoptar una base heredada como autoritativa. La interfaz heredada sin `publication` sólo sirve de control de compatibilidad; no es prueba de vigencia de origen. Antes de activar: comprobar canal autenticado, reloj fiable también tras reinicio, correspondencia de personas, pruebas de baja de extremo a extremo y retorno con la proyección deshabilitada hasta recuperar un estado vigente. No cambia el ingreso en producción.

## Mapa de componentes

- **Cloudflare Access** — en el estado vigente es el perímetro y afirma la identidad de navegador e instalación; el bearer personal Caverna se verifica por separado y se vincula con la misma persona. El protocolo objetivo limita Access a personas y traslada la identidad de programas y equipos a Caverna.
- **`apps/babel-board/src/access.mjs`** — valida la aserción y resuelve la identidad verificada de una persona o de una instalación.
- **`apps/babel-board/src/grants.mjs`** — reconcilia al arrancar los grants sembrados del tenant, uno por principal, y retira los grants heredados.
- **`apps/babel-board/src/share.mjs`** — elige el canal v2 de un conjunto de personas, hace su grant y aporta la política que la frontera de grants aplica a `shared/v2/`.
- **`packages/board/src/server/trust.ts`** — frontera autoritativa de mutación de grants: corre la política local antes del append condicional, así que ninguna ruta ordinaria puede otorgar acceso más amplio del que la política acepta.
- **`apps/babel-board/src/server.mjs`** — entrada del fork: monta el inspector, publica las rutas HTTP en la raíz y bajo el montaje `/api/board` (sólo ese; el resto del camino llega intacto al upstream), y aplica la misma verificación de Access a cada una.
- **`apps/babel-board/src/board-membership-route.mjs`** — receptor de la foto de membresía: Access por defecto o token de servicio Caverna + DPoP opt-in con `BOARD_MEMBERSHIP_CAVERNA=on`; conserva la frontera de custodia de un solo escritor y la capacidad privada de ACK.
- **`apps/babel-board/src/caverna-dpop.mjs`** — verificación compartida de pruebas DPoP RFC 9449 (`dpop+jwt`, JWK público, `cnf.jkt`, `htm`, `htu`, `ath`, `iat`, `jti` y caché de repeticiones) para el carril personal y el receptor de foto.
- **Asociaciones de personas e instalaciones** — su fuente privada autorizada está pendiente; el README declara la configuración vigente y no se sustituye por un canal del tenant.
- **Canal tenant `config`** — guarda la configuración del tenant; no es un registro de identidades ni de asociaciones de instalaciones.
- **Caverna** — canon externo de roles y permisos del tenant, fuera de este repositorio.
