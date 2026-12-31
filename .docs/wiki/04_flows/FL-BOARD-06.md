---
wiki_contract: WIKI-CONTRACT-v1
id: FL-BOARD-06
kind: flow
status: draft
title: "Compatibilidad de clientes y corte"
links:
  fulfills: [RS-BOARD-06]
---
# Compatibilidad de clientes y corte

## Objetivo

Localizar el mismo hilo y tareas en cada superficie.

## Alcance

Borrador de verificación de la base y del candidato; no implica migración ni publicación.

## Actores

Usuario o consumidor autorizado y operador del ensayo aislado.

## Pre/postcondiciones

Antes: identidad y conjunto de prueba definidos; versión y origen identificados. Después: evidencia cotejable, o brecha explícita sin afirmar aceptación.

## Secuencia

1. Identificar superficie, actor y autorización de la operación.
2. Ejecutar el recorrido descrito en `RF-BOARD-06` sobre base y candidato aislados.
3. Comparar resultado y fallos según `TP-BOARD-06`; documentar discrepancias y no promover el candidato por mera ausencia de error.
