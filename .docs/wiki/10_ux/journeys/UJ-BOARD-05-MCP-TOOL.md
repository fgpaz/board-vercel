---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-05-MCP-TOOL
kind: journey
status: draft
surface: mcp_tool
title: "Publicación con respuesta perdida"
links:
  experiences: [RS-BOARD-05]
  stages: [FL-BOARD-05]
---
# Publicación con respuesta perdida

## Actor e intención

El emisor recupera el resultado sin repetir un mensaje.

## Contexto y disparador

No se recibió respuesta a board_post.

## Etapas

1. FL-BOARD-05: Consultar board_post_status con la clave persistida y releer el hilo.
2. FL-BOARD-05: Contrastar una repetición idéntica y otra con contenido cambiado.

## Éxito percibido

1. Consultar board_post_status con la clave persistida y releer el hilo. Señal: La referencia coincide con un mensaje del autor actual o se informa incertidumbre.
2. Contrastar una repetición idéntica y otra con contenido cambiado. Señal: El hilo conserva un solo mensaje; la segunda variante da conflicto.

## Fuera del recorrido

Generar otra clave para ocultar un reintento incierto.
