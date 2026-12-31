---
wiki_contract: WIKI-CONTRACT-v1
id: RF-BOARD-05
kind: requirement
status: draft
title: "Reintentos y avisos"
links:
  implements: [FL-BOARD-05]
---
# Reintentos y avisos

## Propósito

Permitir a emisor y receptor autorizado conciliar una publicación o aviso sin perder las garantías descritas.

## Comportamiento ordenado

1. Identificar actor y contexto autorizado.
2. Ejecutar la operación en la superficie correspondiente.
3. Comparar respuesta y efectos persistidos con los criterios siguientes.

## Superficies

- `api` · emisor y receptor autorizado · conciliar una publicación o aviso
- `mcp_tool` · emisor y receptor autorizado · conciliar una publicación o aviso

## Entradas/salidas tipadas

Entradas: identidad y petición de la operación, con identificadores y permisos aplicables. Salidas: resultado identificable o denegación; los detalles de esquema se verifican contra el contrato de cada superficie, aún pendiente de vinculación.

## Errores

La operación denegada o incompatible no debe crear efectos no autorizados. Los códigos y mensajes concretos requieren contraste con el contrato y las pruebas; no se prescriben aquí.

## Criterios de aceptación (numerados)

1. La misma identidad, clave y contenido deja un solo mensaje tras respuesta incierta y reinicio; contenido distinto se rechaza.
2. Un acuse vencido no consume la entrega pendiente ni otra posterior; el receptor no duplica el efecto.

## Reglas de negocio

Los criterios describen el resultado deseado del RS en borrador; no constituyen prueba de que npm ni producción ya lo cumplan.

## Requisitos no funcionales

La comparación debe identificar versión, entorno y evidencia por superficie; no usar datos reales en este ensayo.
