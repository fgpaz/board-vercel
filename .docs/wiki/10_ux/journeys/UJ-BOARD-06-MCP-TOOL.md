---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-06-MCP-TOOL
kind: journey
status: draft
surface: mcp_tool
title: "Contexto tras cambiar de cliente"
links:
  experiences: [RS-BOARD-06]
  stages: [FL-BOARD-06]
---
# Contexto tras cambiar de cliente

## Actor e intención

El agente recupera decisiones, estado y evidencia en una sesión nueva.

## Contexto y disparador

El objetivo aparece en una etiqueta compuesta.

## Etapas

1. FL-BOARD-06: Buscar el ID exacto con board_find_related.
2. FL-BOARD-06: Abrir board_work_context y verificar revisión y pendientes.

## Éxito percibido

1. Buscar el ID exacto con board_find_related. Señal: Aparecen los objetivos que contienen ese ID, no coincidencias parciales.
2. Abrir board_work_context y verificar revisión y pendientes. Señal: La ficha vigente y el control coinciden; una lectura incompleta declara sus límites.

## Fuera del recorrido

Inferir aceptación a partir de una nota.
