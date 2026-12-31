---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-05-API
kind: journey
status: draft
surface: api
title: "Confirmación del aviso"
links:
  experiences: [RS-BOARD-05]
  stages: [FL-BOARD-05]
---
# Confirmación del aviso

## Actor e intención

El conector necesita entregar una vez y confirmar sólo después de la recepción.

## Contexto y disparador

Una cola de prueba ya registrada tiene elementos pendientes.

## Etapas

1. FL-BOARD-05: Obtener el aviso y verificar su plazo.
2. FL-BOARD-05: Confirmar tras recepción y comprobar la siguiente lectura.

## Éxito percibido

1. Obtener el aviso y verificar su plazo. Señal: Se conoce el ID y el tiempo restante antes de producir efectos.
2. Confirmar tras recepción y comprobar la siguiente lectura. Señal: El aviso no reaparece; una reserva anterior no permite confirmarlo.

## Fuera del recorrido

Reemplazar registros o activar colas reales.
