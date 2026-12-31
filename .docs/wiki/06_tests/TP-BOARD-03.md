---
wiki_contract: WIKI-CONTRACT-v1
id: TP-BOARD-03
kind: test
status: draft
title: "Historial y adjuntos"
links:
  verifies: [RF-BOARD-03]
---
# Historial y adjuntos

## Alcance

Ensayo aislado y sintético sobre base identificada y candidato fijado, sin escribir en instalación existente. Resultados parciales en banco; no constituyen aceptación en producción.

## Casos

- Criterio 1 — disposición: manual; Comparar datos antes y después en copia; ensayar 4 MiB, 4 MiB + 1 byte, 8 MiB y límite de carga directa de 100 MiB por vía aplicable. Evidencia: #71935/72591 y #72604: tamaños, hashes y vías SDK/HTTP con datos sintéticos. Sin copia integral de producción.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
- Criterio 2 — disposición: manual; Probar descarga parcial y completa, recepción, reacción y vencimiento; restaurar copia y comprobar también las escrituras posteriores. Evidencia: #71935/72592: recibos y vencimiento en réplica. #22882/74773: el respaldo no acredita vuelta tras escrituras.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6

## Evidencia existente y límite

`/mnt/datos/threads/71935/adjuntos-v2/recibos.txt` registra PASS de recepción, reacción y caducidad sintéticas; por sí solo no acredita versión candidata, prueba de descarga parcial, migración de volumen ni aceptación. Vincular ejecución reproducible y versión antes de atribuir resultado a un criterio.
