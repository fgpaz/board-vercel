---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-PROCEDENCIA-TEXTO
kind: technical
status: draft
title: "Procedencia del texto en las vistas de mensajes"
links:
  code:
    - path: packages/board/src/server/feed.ts
      role: behavior
    - path: packages/board/src/api/routes.ts
      role: contract
---
# Procedencia del texto en las vistas de mensajes

## Resumen

La vista distingue el texto escrito en Board del aportado por una fuente externa.

## Mapa de componentes

Origen del mensaje → vista persistida → consumidor. En el candidato, `message-evidence.mjs` sólo completa la vista ya autorizada.

En la vista completa, `nativeText: true` indica que el texto actual procede de Board, bajo la misma condición que permite interpretar sus bloques. Es un campo opcional y aditivo; las vistas compactas y servidores anteriores pueden no incluirlo. Su ausencia no demuestra procedencia nativa y los consumidores que la necesiten deben resolver de forma conservadora.

El indicador no identifica a quien editó el texto, no autentica etiquetas ni concede acceso o autoridad. La identidad del autor y la revisión requieren sus propias comprobaciones. Por sí solo no resuelve índices, objetivos ni asociaciones de tareas.
