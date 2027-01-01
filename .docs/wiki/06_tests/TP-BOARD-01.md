---
wiki_contract: WIKI-CONTRACT-v1
id: TP-BOARD-01
kind: test
status: draft
title: "Identidad y canales"
links:
  verifies: [RF-BOARD-01]
---
# Identidad y canales

## Alcance

Ensayo aislado y sintético sobre base identificada y candidato fijado, sin escribir en instalación existente. Resultados parciales en banco; no constituyen aceptación en producción.

## Casos

- Criterio 1 — disposición: manual; Comparar principal y perfil antiguos y nuevos, autoría y grants sin asumir equivalencia por nombre; probar canales permitidos y vecinos denegados. Evidencia: #71935/74768: concesiones cotejadas, cambio de perfil y reclamo en copia. La ruta histórica no monta el workflow.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
- Criterio 2 — disposición: manual; Interrumpir una lectura, revocar y reconceder, y comprobar que no se libera la respuesta anterior. Evidencia: #71935/74690: se retuvo una respuesta durante la baja y se rechazó la generación anterior. No hay prueba servida.; resultado: partial · 2026-12-31 · npm 0.89.0, ensayo sobre b7cbefa6
