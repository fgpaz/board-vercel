---
wiki_contract: WIKI-CONTRACT-v1
id: TP-BOARD-04
kind: test
status: draft
title: "Continuidad de tareas"
links:
  verifies: [RF-BOARD-04]
---
# Continuidad de tareas

## Alcance

Ensayo aislado y sintético sobre base identificada y candidato fijado, sin escribir en instalación existente. Resultados parciales en banco; no constituyen aceptación en producción.

## Casos

- Criterio 1 — disposición: manual; En un entorno aislado reclamar, reiniciar, dejar vencer y reclamar de nuevo; cotejar evidencia y dependencias. Evidencia: #71935/74768: reinicio y nuevo reclamo en copia. #72630/72868: dependencia en cliente aislado.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
- Criterio 2 — disposición: manual; Renovar antes del vencimiento y comprobar la exclusión del titular anterior tras una nueva toma. Evidencia: Banco de reservas #71935: la renovación impide toma; la nueva sesión no hereda la reserva. Falta el recorrido instalado.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
