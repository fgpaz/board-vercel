---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-WATCH-ACK-LEASE
kind: technical
status: active
title: "Ack y vencimiento del lease de watchers registrados"
links:
  code:
    - path: packages/board/src/server/registered.ts
      role: behavior
    - path: packages/board/src/server/a2.ts
      role: behavior
    - path: packages/board/src/server/routing.ts
      role: contract
    - path: packages/board/src/api/routes.ts
      role: contract
    - path: packages/board/docs/04-reference/03-http.md
      role: contract
---
# Ack y vencimiento del lease de watchers registrados

## Resumen

El tiempo disponible para entregar no se deduce del momento en que el cliente recibe el aviso.

## Mapa de componentes

Registro de cola → plazo de reserva → consumidor → confirmación. El paquete oficial 0.89.0 no envía el plazo restante; la variante aislada lo coteja en `match-window.mjs` antes de responder.

Board escribe en el log el final del lease al entregar la coincidencia (`watch.leased` con `until`). La respuesta de `GET /watchers/matches` publica `lease_remaining_ms`: los milisegundos que quedan de ese final, contados al responder, nunca negativos. No se publica el epoch ni se decide por él: la decisión compara el `until` persistido con el reloj del servidor. Una superficie que entrega coincidencias a través de otra API que no guarda ese final lo omite.

El lease vence en `until`. Un `POST /watchers/matches/:id/ack` con el lease vigente en ese instante o después responde 409 `ack_grant_expired` y no escribe: la coincidencia vuelve a entregarse. Si un pull posterior reemplazó el lease, el ack del lease viejo conserva 409 `stale_lease`. Un identificador desconocido o de otra cola conserva 404 `no_match`.

El consumo se lee del log de la sesión del registrante. Pull y ack escriben condicionalmente al índice exacto de la vista; si cambia la cabeza, vuelven a leer y validar. Así compiten por la misma versión incluso un ack exitoso y otro con error o `skip`. Solo un éxito anterior responde `ack_consumed`; error, `skip` o falla no consumen. Inbox conserva sus respuestas. La búsqueda histórica recorre el log completo: la API pública de sesión de A2 0.24.0 no expone búsqueda por ID; el costo crece con el historial y depende de su retención.

**Descubrimiento de respuestas.** `/openapi.json` declara `200` con `{ok: true}` y `409` con variantes JSON de `error.code` literal y descripción fija en ambas rutas de acuse. `POST /watchers/matches/{id}/ack` declara `stale_lease`, `ack_consumed` y `ack_grant_expired`; `POST /inbox/{key}/{id}/ack` sólo declara `stale_lease`, que es el conflicto que devuelve. El cliente puede proyectar estado y código sin reenviar el cuerpo del error. No cambia el formato HTTP ni la decisión de admisión.

**Plazo en la admisión: medido y aceptado.** Board revalida el reloj justo antes de solicitar el alta condicional del ACK. Si el plazo ya se agotó, no solicita la escritura. Si cambia la cabeza de la cola, la admisión anterior no vale: Board relee y revalida antes de intentar de nuevo. Evidencia: pin de banco `db69186c7343d660d58bf67d3d79a105cdc9ae8b`, [medición #13895](https://board.contedi.com/messages/13895) y [aceptación #13898](https://board.contedi.com/messages/13898).

**Plazo dentro del almacén: ABIERTO.** A2 condiciona el alta al índice de la cola, no al reloj. La decisión de plazo se cierra en Board antes de solicitar el alta condicional; si la cabeza no cambia, un ACK admitido antes de `until` puede persistir después de `until`. Para cerrar el plazo en el almacén se necesitaría comprobar el vencimiento dentro de la misma escritura atómica. Este límite no autoriza guardados tardíos en Pi: su control antes de guardar es independiente.
