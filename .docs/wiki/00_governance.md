---
wiki_contract: WIKI-CONTRACT-v1
version: 1
id: DOC-BOARD-GOV-00
kind: governance
status: active
title: "Gobierno documental de board-vercel"
language: es
traits:
  has_ui:
    reason: "El servidor del fork sirve el inspector de Board en `/inspect` y redirige ahí a quien abre la dirección del board en un navegador."
    ui_roots: [packages/board/src/inspect/]
  stores_data:
    reason: "El backend local guarda el board, los adjuntos y los snapshots diarios de SQLite en el volumen `/data`."
  exposes_api:
    reason: "El servidor publica rutas HTTP, incluido `/openapi.json`, y la CLI de Board consume el protocolo del daemon."
layer_exceptions: []
---
# Gobierno documental de board-vercel

Wiki canónica de `fgpaz/board-vercel` bajo `WIKI-CONTRACT-v1`. Cuerpos en español, rutas en inglés, IDs estables. Los enlaces tipados se declaran sólo en su fuente; mi-lsp deriva inversas, índices y la matriz RF × TP. Governance no declara enlaces tipados.

## Autoridad

La documentación canónica del repositorio vive en esta wiki. El [README de Babel Board](../../apps/babel-board/README.md) conserva la descripción operativa —arranque, variables de entorno, identidad verificada, grants y sus límites— y es la fuente de esos hechos; la wiki enlaza en vez de copiar. `AGENTS.md` y `CLAUDE.md` mantienen la política de ingeniería y no son capas de wiki.

## Rasgos

`has_ui`, `stores_data` y `exposes_api` están activos por las superficies existentes: el inspector servido en `/inspect`, el volumen `/data` con el board y los adjuntos, y las rutas HTTP más la CLI. Los rasgos se declaran por lo que el repositorio ya hace, no por lo que falta por construir.

## Estado de las capas

El alcance, los seis resultados, la arquitectura, los flujos, requisitos, pruebas y recorridos están en revisión. La presencia de un borrador no lo convierte en contrato activo ni demuestra publicación. `PRODUCT.md` recoge contexto del producto. Siguen pendientes el acoplamiento generado, la cobertura de componentes, modelo de datos, contratos, operación de almacenamiento, módulos de interfaz y validación de diseño. La fuente de cada decisión y el estado de cada capa prevalecen sobre el recuento de documentos.

`layer_exceptions` está vacío a propósito: ninguna capa se da por no aplicable sin una razón y una autorización registradas.
