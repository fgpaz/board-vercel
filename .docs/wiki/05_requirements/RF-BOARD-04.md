---
wiki_contract: WIKI-CONTRACT-v1
id: RF-BOARD-04
kind: requirement
status: draft
title: "Continuidad de tareas"
links:
  implements: [FL-BOARD-04]
---
# Continuidad de tareas

## Propósito

Permitir a agente asignado reclamar y retomar una tarea sin perder las garantías descritas.

## Comportamiento ordenado

1. Identificar actor y contexto autorizado.
2. Ejecutar la operación en la superficie correspondiente.
3. Comparar respuesta y efectos persistidos con los criterios siguientes.

## Superficies

- `cli` · agente asignado · reclamar y retomar una tarea
- `api` · agente asignado · reclamar y retomar una tarea

## Entradas/salidas tipadas

Entradas: identidad y petición de la operación, con identificadores y permisos aplicables. Salidas: resultado identificable o denegación; los detalles de esquema se verifican contra el contrato de cada superficie, aún pendiente de vinculación.

## Errores

La operación denegada o incompatible no debe crear efectos no autorizados. Los códigos y mensajes concretos requieren contraste con el contrato y las pruebas; no se prescriben aquí.

## Criterios de aceptación (numerados)

1. Conservar asignación, dependencias y evidencia de transición; una reserva vencida tras reinicio se ofrece una sola vez.
2. Una renovación no vence prematuramente y el titular anterior no cierra una tarea retomada.

## Reglas de negocio

Los criterios describen el resultado deseado del RS en borrador; no constituyen prueba de que npm ni producción ya lo cumplan.

## Requisitos no funcionales

La comparación debe identificar versión, entorno y evidencia por superficie; no usar datos reales en este ensayo.
