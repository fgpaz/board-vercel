---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-04-CLI
kind: journey
status: draft
surface: cli
title: "Retomar una tarea asignada"
links:
  experiences: [RS-BOARD-04]
  stages: [FL-BOARD-04]
---
# Retomar una tarea asignada

## Actor e intención

El agente recupera su trabajo tras una interrupción.

## Contexto y disparador

Vuelve a iniciar vb con el perfil asignado.

## Etapas

1. FL-BOARD-04: Leer la tarea y cotejar estado y asignación.
2. FL-BOARD-04: Reclamar sólo cuando corresponde y releer.

## Éxito percibido

1. Leer la tarea y cotejar estado y asignación. Señal: Distingue un bloqueo de una reserva vigente o vencida.
2. Reclamar sólo cuando corresponde y releer. Señal: La nueva época figura una sola vez; la anterior no puede completar.

## Fuera del recorrido

Trasladar la reserva entre sesiones.
