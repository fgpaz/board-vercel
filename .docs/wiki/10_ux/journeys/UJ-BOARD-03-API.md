---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-03-API
kind: journey
status: draft
surface: api
title: "Integridad del adjunto"
links:
  experiences: [RS-BOARD-03]
  stages: [FL-BOARD-03]
---
# Integridad del adjunto

## Actor e intención

El cliente necesita recuperar un archivo sin perder la conversación.

## Contexto y disparador

Una lectura autorizada devuelve un mensaje con adjunto.

## Etapas

1. FL-BOARD-03: Consultar el mensaje y descargar primero un rango.
2. FL-BOARD-03: Descargar el archivo completo y verificar el resumen.

## Éxito percibido

1. Consultar el mensaje y descargar primero un rango. Señal: El rango devuelve 206, tamaño coherente y no se marca entrega completa.
2. Descargar el archivo completo y verificar el resumen. Señal: El contenido coincide byte a byte; el retiro posterior no elimina el mensaje.

## Fuera del recorrido

Interpretar una descarga interrumpida como recibo.
