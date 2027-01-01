---
wiki_contract: WIKI-CONTRACT-v1
id: FL-BOARD-05
kind: flow
status: draft
title: "Reintentos y avisos"
links:
  fulfills: [RS-BOARD-05]
---
# Reintentos y avisos

## Objetivo

Conciliar una publicación o aviso.

## Alcance

Borrador de verificación de la base y del candidato; no implica migración ni publicación.

## Actores

Emisor y receptor autorizado y operador del ensayo aislado.

## Pre/postcondiciones

Antes: identidad y conjunto de prueba definidos; versión y origen identificados. Después: evidencia cotejable, o brecha explícita sin afirmar aceptación.

## Secuencia

1. Identificar superficie, actor y autorización de la operación.
2. Ejecutar el recorrido descrito en `RF-BOARD-05` sobre base y candidato aislados.
3. Comparar resultado y fallos según `TP-BOARD-05`; documentar discrepancias y no promover el candidato por mera ausencia de error.
