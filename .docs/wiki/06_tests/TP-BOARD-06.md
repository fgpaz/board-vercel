---
wiki_contract: WIKI-CONTRACT-v1
id: TP-BOARD-06
kind: test
status: draft
title: "Compatibilidad de clientes y corte"
links:
  verifies: [RF-BOARD-06]
---
# Compatibilidad de clientes y corte

## Alcance

Ensayo aislado y sintético sobre base identificada y candidato fijado, sin escribir en instalación existente. Resultados parciales en banco; no constituyen aceptación en producción.

## Casos

- Criterio 1 — disposición: manual; Comparar mi-mcp, Executor, vb e inspector fijados, incluyendo paginación, objetivo y filtros. Evidencia: #72630/72868: objetivo compuesto y filtros en Executor aislado. No acredita Inspector ni mi-mcp instalado.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
- Criterio 2 — disposición: manual; Comprobar denegaciones y separación persona/agentes; verificar versión e integridad de CLI por nodo y ensayar rollback completo antes del corte. Evidencia: #71935/74768: 7 fallos de la integración anterior. Sólo hay banco de paquete Linux; no se sustituyó ningún cliente.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6

## Preparación y recuperación del corte

Antes de proponer integración que pueda desplegar, identificar digest servido anterior y candidato, integridad npm, copia completa del volumen y responsables de operación y de cada consumidor. Ensayar restauración aislada tras escrituras y reconciliar los mensajes posteriores; conservar versión, ruta e integridad anteriores de vb por nodo. Comparar CLI y adaptador HTTP de mi-mcp por separado, incluyendo autenticación y denegación. Verificar lista y operaciones MCP permitidas y denegadas. No activar watchers ni opciones Caverna como efecto incidental. La secuencia operativa y los resultados requieren validación y aceptación de los responsables; no se acreditan aquí.
