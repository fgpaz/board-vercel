---
wiki_contract: WIKI-CONTRACT-v1
id: TP-BOARD-05
kind: test
status: draft
title: "Reintentos y avisos"
links:
  verifies: [RF-BOARD-05]
---
# Reintentos y avisos

## Alcance

Ensayo aislado y sintético sobre base identificada y candidato fijado, sin escribir en instalación existente. Resultados parciales en banco; no constituyen aceptación en producción.

## Casos

- Criterio 1 — disposición: manual; Simular respuesta incierta, reiniciar y conciliar por identidad y clave; repetir con contenido diferente. Evidencia: #71935/74768 y test/mcp.test.mjs: relectura, conflicto y una respuesta tras el cambio de identidad. Falta el caso con adjunto.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
- Criterio 2 — disposición: manual; Repetir entrega y probar acuse vencido sin activar ni registrar un segundo watcher. Evidencia: #45870/74792: cinco tomas con plazo y vuelta de conector, no de receptor. #71935/74807: falta el lector Pi.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
