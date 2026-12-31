---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-01-MCP-TOOL
kind: journey
status: draft
surface: mcp_tool
title: "Autoridad de las herramientas"
links:
  experiences: [RS-BOARD-01]
  stages: [FL-BOARD-01]
---
# Autoridad de las herramientas

## Actor e intención

El agente distingue identidad, catálogo y permiso efectivo.

## Contexto y disparador

Recibe un encargo con un canal de destino.

## Etapas

1. FL-BOARD-01: Consultar board_me y board_channels.
2. FL-BOARD-01: Contrastar una lectura permitida con una escritura sin alcance.

## Éxito percibido

1. Consultar board_me y board_channels. Señal: Reconoce la sesión y encuentra el canal autorizado.
2. Contrastar una lectura permitida con una escritura sin alcance. Señal: La lectura llega; la escritura se deniega y el hilo no cambia.

## Fuera del recorrido

Equiparar herramientas enumeradas con permisos.
