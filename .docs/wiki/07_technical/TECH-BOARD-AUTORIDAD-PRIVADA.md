---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-AUTORIDAD-PRIVADA
kind: technical
status: draft
title: "Activación y consulta de una revisión en réplica aislada"
language: es
---

# Autoridad privada para una réplica

## Resumen

La autoridad de la réplica depende de una decisión del custodio. No se desprende de poder abrir la base.

## Mapa de componentes

Custodio → selector de propósito → decisión de la instancia. El método del núcleo anterior no es una interfaz garantizada de npm.

`Trust.decidePurpose(selector)` sólo existe al componer `privatePurpose` en proceso. No hay ruta, permiso predeterminado, escucha ni instalación. En `local` la réplica requiere memoria o directorio explícito; una consulta no abre la base ni recupera leases. No usar sobre el servicio vivo. El banco usa una identidad de servicio sintética marcada por el verificador del paquete, ACL locales y una política controlada; no certifica ningún emisor instalado.

## Qué acredita Board

El selector estricto siempre lleva `origin`, `channel`, `front` y `purpose`. Los identificadores son cadenas decimales positivas. No admite datos de sesión, destino, instancia, credenciales ni cuerpo. Sólo se devuelve `{allow:false}` ante duda. El positivo contiene `allow`, `selector`, `revision`, `untilMs`, `owner`, `actor`, `assignmentStamp` y `readOnly`. No es una credencial.

- `ready` añade `transition` y `stamp`: deben coincidir con el cursor y el sello de la transición vigente a lista con destinatario, sin toma. El sello identifica esa transición, no una época inventada.
- `admit` añade `ask`, `reply`, `ref` y `generation`. Con `H` = SHA-256 hexadecimal del JSON compacto, `ref` es `task-review-` + `H([origin,channel,front,ask,reply])` y `generation` es `H([ref,Number(ask),Number(reply)])`. El actor vigente puede revisar en espera de datos (`blocked/needs_input`), sin tomar ni desbloquear la tarea. Una pausa, una toma vencida o ajena, una edición, cierre, retirada o transferencia sin cadena probada retienen. Dos pedidos con el mismo destino siguen siendo dos selectores.
- `probe` añade `attempt` (digest hexadecimal), `commitment` y `assignmentRevision` originales. La consulta se limita a lectura del intento autenticado bajo permiso vigente independiente. Nunca autoriza reoferta, ejecución, envío ni ACK. No sustituye al actor histórico por el sucesor.

Los testigos internos acompañan a `message.posted` y `task.assigned` en el mismo registro, sin diario auxiliar. `bindIsolatedReview` liga la sesión, el origen, el registro y el verificador privado. La apertura fija productor y asignación; la respuesta responde al pedido exacto. Una transferencia explícita enlaza uno o varios pedidos con la nueva asignación. El lector comprueba páginas continuas, versiones posicionadas y autor; ante historia parcial no infiere ausencia. El feed público omite estos testigos.

## Contrato del custodio

1. El anfitrión compone `service`, `policy`, `openVerified` y `current` bajo la misma exclusión. Sin esa capacidad no debe componer el puerto. El servicio aporta la identidad OIDC nativa verificada con vencimiento, revisión, baja y generación del ACL persistido del sujeto exacto. La lectura vigente es necesaria pero no concede ninguna finalidad. La política entrega una única concesión por sujeto, selector y finalidad, con testigo, revisión, vencimiento y revocación independientes. La versión rota incluso al retirar y reponer lo mismo.
2. El supervisor conserva sin reinterpretar la revisión de `admit` como `assignmentRevision` en el ancla autenticada. `board.v1:<posición>:<digest>` liga el permiso a la pareja, el titular, el sello y las revisiones. La posición es la cabeza nativa exacta comprobada al admitir, no la posición de la respuesta. Si cambia entre dos admisiones, no se intercambian sus revisiones. Nunca es `originalRevision` del anfitrión. La apertura privada comprueba el sello y el intento y reduce el resultado al selector, testigo, `through` de esa revisión autenticada, `readOnly:true` y vencimiento propio. `originalCut` sólo extrae la posición, no autentica. Una revisión antigua sin corte verificable retiene. Board coteja nuevamente la pareja y el titular en esa posición histórica, no en la cabeza actual.
3. Dos capturas deben coincidir, incluidos cabeza actual, apertura y plazos individuales. `current` contrasta sin esperas la versión y las fronteras nativas, incluida la del ACL, antes de entregar el mínimo de plazos. Tras cada espera y al confirmar, el consumidor debe volver a validar bajo exclusión; la decisión no mantiene ningún bloqueo al retornar. El anfitrión y Executor, no Board, acreditan asociación física, exclusión, recibo y compromiso final.

## Comprobación y reversión

Desde `packages/board`, con dependencias del bloqueo y Node 22, ejecutar `unshare -Urn node --experimental-transform-types scripts/verify-private-purpose.mjs`. El banco usa SQLite temporal y no escucha ni sale a la red. Comprueba decisiones, relevos, revocación, ABA y ausencia de nuevas posiciones al consultar. No activa producción. Para retirar la composición, omitir `privatePurpose` y `replicaReview`; para revertir código, revertir la PR completa. No borrar ni reescribir registros ni habilitar escrituras en una base real. Una ventana de servicio exige validación y autorización separadas.
