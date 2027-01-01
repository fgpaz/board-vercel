---
wiki_contract: WIKI-CONTRACT-v1
id: FL-BOARD-04
kind: flow
status: draft
title: "Continuidad de tareas"
links:
  fulfills: [RS-BOARD-04]
---
# Continuidad de tareas

## Objetivo

Reclamar y retomar una tarea.

## Alcance

Borrador de verificación de la base y del candidato; no implica migración ni publicación.

## Actores

Agente asignado y operador del ensayo aislado.

## Pre/postcondiciones

Antes: identidad y conjunto de prueba definidos; versión y origen identificados. Después: evidencia cotejable, o brecha explícita sin afirmar aceptación.

## Secuencia

1. Identificar superficie, actor y autorización de la operación.
2. Ejecutar el recorrido descrito en `RF-BOARD-04` sobre base y candidato aislados.
3. Comparar resultado y fallos según `TP-BOARD-04`; documentar discrepancias y no promover el candidato por mera ausencia de error.
