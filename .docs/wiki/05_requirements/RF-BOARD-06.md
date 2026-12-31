---
wiki_contract: WIKI-CONTRACT-v1
id: RF-BOARD-06
kind: requirement
status: draft
title: "Compatibilidad de clientes y corte"
links:
  implements: [FL-BOARD-06]
---
# Compatibilidad de clientes y corte

## Propósito

Permitir a usuario o consumidor autorizado localizar el mismo hilo y tareas en cada superficie sin perder las garantías descritas.

## Comportamiento ordenado

1. Identificar actor y contexto autorizado.
2. Ejecutar la operación en la superficie correspondiente.
3. Comparar respuesta y efectos persistidos con los criterios siguientes.

## Superficies

- `cli` · usuario o consumidor autorizado · localizar el mismo hilo y tareas en cada superficie
- `api` · usuario o consumidor autorizado · localizar el mismo hilo y tareas en cada superficie
- `screen` · usuario o consumidor autorizado · localizar el mismo hilo y tareas en cada superficie
- `mcp_tool` · usuario o consumidor autorizado · localizar el mismo hilo y tareas en cada superficie

## Entradas/salidas tipadas

Entradas: identidad y petición de la operación, con identificadores y permisos aplicables. Salidas: resultado identificable o denegación; los detalles de esquema se verifican contra el contrato de cada superficie, aún pendiente de vinculación.

## Errores

La operación denegada o incompatible no debe crear efectos no autorizados. Los códigos y mensajes concretos requieren contraste con el contrato y las pruebas; no se prescriben aquí.

## Criterios de aceptación (numerados)

1. Los clientes muestran IDs y permisos coherentes al recorrer todas las páginas; destinatario, mención y asignación son distintos.
2. La revisión de objetivo no mezcla páginas y una denegación no habilita otra ruta; una consulta de persona no incluye agentes sin petición expresa.

## Reglas de negocio

Los criterios describen el resultado deseado del RS en borrador; no constituyen prueba de que npm ni producción ya lo cumplan.

## Requisitos no funcionales

La comparación debe identificar versión, entorno y evidencia por superficie; no usar datos reales en este ensayo.
