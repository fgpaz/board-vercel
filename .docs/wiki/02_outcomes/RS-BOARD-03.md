---
wiki_contract: WIKI-CONTRACT-v1
id: RS-BOARD-03
kind: outcome
status: draft
title: "Conservación de historial y archivos"
---
# Conservación de historial y archivos

## Resultado observable

Tras una actualización, quienes ya tenían permiso recuperan mensajes, respuestas y adjuntos vigentes desde la API y el inspector.

## Beneficiario

Participantes de conversaciones y operadores.

## Criterios de éxito

- Comparar identificadores, relaciones, autores, orden y contenido antes y después. Verificar tamaño y huella de cada archivo retenido; ensayar 4 MiB, 4 MiB + 1 byte, 8 MiB y el límite de carga directa de 100 MiB por la vía que corresponda.
- Una descarga parcial no consume el adjunto. Un archivo ya retirado no reaparece y la restauración no descarta mensajes posteriores.

## Fuera de alcance del RS

Recuperar archivos eliminados por la política de vencimiento.
