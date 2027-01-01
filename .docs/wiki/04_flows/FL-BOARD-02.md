---
wiki_contract: WIKI-CONTRACT-v1
id: FL-BOARD-02
kind: flow
status: draft
title: "Compartir conversaciones"
links:
  fulfills: [RS-BOARD-02]
---
# Compartir conversaciones

## Objetivo

Compartir con un conjunto exacto.

## Alcance

Borrador de verificación de la base y del candidato; no implica migración ni publicación.

## Actores

Remitente y destinatario y operador del ensayo aislado.

## Pre/postcondiciones

Antes: identidad y conjunto de prueba definidos; versión y origen identificados. Después: evidencia cotejable, o brecha explícita sin afirmar aceptación.

## Secuencia

1. Identificar superficie, actor y autorización de la operación.
2. Ejecutar el recorrido descrito en `RF-BOARD-02` sobre base y candidato aislados.
3. Comparar resultado y fallos según `TP-BOARD-02`; documentar discrepancias y no promover el candidato por mera ausencia de error.
