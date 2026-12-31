---
wiki_contract: WIKI-CONTRACT-v1
id: RS-BOARD-05
kind: outcome
status: draft
title: "Entrega sin duplicar efectos"
---
# Entrega sin duplicar efectos

## Resultado observable

Un agente que reintenta una publicación o un aviso desde la API obtiene un resultado identificable sin duplicar el mensaje o el efecto.

## Beneficiario

Emisores, receptores y operadores de avisos.

## Criterios de éxito

- Ante una respuesta incierta, conciliar por identidad y clave tras reinicio. La misma petición deja un mensaje y el receptor procesa una sola vez la entrega repetida.
- La misma clave con contenido distinto se rechaza. Un acuse vencido no consume la entrega pendiente ni otra posterior.

## Fuera de alcance del RS

Activar un segundo watcher como mecanismo de recuperación.
