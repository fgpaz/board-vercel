---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-06-API
kind: journey
status: draft
surface: api
title: "Lectura tras restauración"
links:
  experiences: [RS-BOARD-06]
  stages: [FL-BOARD-06]
---
# Lectura tras restauración

## Actor e intención

El operador contrasta la copia restaurada con la línea base.

## Contexto y disparador

Se abre una réplica aislada con el volumen recuperado.

## Etapas

1. FL-BOARD-06: Comparar las páginas de mensajes y tareas.
2. FL-BOARD-06: Verificar permisos y diferencias posteriores al respaldo.

## Éxito percibido

1. Comparar las páginas de mensajes y tareas. Señal: Coinciden ID, revisión, asignación y orden en el mismo punto de corte.
2. Verificar permisos y diferencias posteriores al respaldo. Señal: Una divergencia impide sobrescribir actividad nueva.

## Fuera del recorrido

Restaurar la base sola sobre un volumen activo.
