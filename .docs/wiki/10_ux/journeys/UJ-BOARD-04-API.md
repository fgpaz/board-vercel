---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-04-API
kind: journey
status: draft
surface: api
title: "Vencimiento y dependencia"
links:
  experiences: [RS-BOARD-04]
  stages: [FL-BOARD-04]
---
# Vencimiento y dependencia

## Actor e intención

El consumidor necesita decidir si una tarea está disponible.

## Contexto y disparador

Se resolvió una dependencia o venció una reserva.

## Etapas

1. FL-BOARD-04: Leer estado y pendientes de la tarea.
2. FL-BOARD-04: Contrastar el reclamo con el estado y el evento del canal.

## Éxito percibido

1. Leer estado y pendientes de la tarea. Señal: No se ofrece mientras falte una dependencia.
2. Contrastar el reclamo con el estado y el evento del canal. Señal: Hay un titular; una renovación válida impide el reclamo concurrente.

## Fuera del recorrido

Usar Inbox como sustituto del evento de disponibilidad.
