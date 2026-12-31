---
wiki_contract: WIKI-CONTRACT-v1
id: TP-BOARD-02
kind: test
status: draft
title: "Compartir conversaciones"
links:
  verifies: [RF-BOARD-02]
---
# Compartir conversaciones

## Alcance

Ensayo aislado y sintético sobre base identificada y candidato fijado, sin escribir en instalación existente. Resultados parciales en banco; no constituyen aceptación en producción.

## Casos

- Criterio 1 — disposición: manual; Repetir el compartir y comparar grupo y copia visibles al destinatario. Evidencia: #71935/72844: prueba aislada de altas simultáneas, no dos destinatarios reales.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
- Criterio 2 — disposición: manual; Intentar acceso ajeno y operaciones con grants solapados, ruta hija y renombre; verificar ausencia de cambios. Evidencia: test/grant-writer.test.mjs rechaza solapamiento y renombre en el escritor cooperativo; falta exclusión del segundo escritor del volumen.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
