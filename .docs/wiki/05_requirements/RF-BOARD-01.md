---
wiki_contract: WIKI-CONTRACT-v1
id: RF-BOARD-01
kind: requirement
status: draft
title: "Identidad y canales"
links:
  implements: [FL-BOARD-01]
---
# Identidad y canales

## Propósito

Permitir a persona o dispositivo autorizado verificar identidad y concesión del canal sin perder las garantías descritas.

## Comportamiento ordenado

1. Identificar actor y contexto autorizado.
2. Ejecutar la operación en la superficie correspondiente.
3. Comparar respuesta y efectos persistidos con los criterios siguientes.

## Superficies

- `api` · persona o dispositivo autorizado · verificar identidad y concesión del canal
- `screen` · persona o dispositivo autorizado · verificar identidad y concesión del canal
- `mcp_tool` · persona o dispositivo autorizado · verificar identidad y concesión del canal

## Entradas/salidas tipadas

Entradas: identidad y petición de la operación, con identificadores y permisos aplicables. Salidas: resultado identificable o denegación; los detalles de esquema se verifican contra el contrato de cada superficie, aún pendiente de vinculación.

## Errores

La operación denegada o incompatible no debe crear efectos no autorizados. Los códigos y mensajes concretos requieren contraste con el contrato y las pruebas; no se prescriben aquí.

## Criterios de aceptación (numerados)

1. Una identidad autorizada lee el canal concedido; una identidad ajena no lee ni escribe, incluidos canales vecinos.
2. Revocar y reconceder durante una lectura no libera la respuesta iniciada bajo la concesión anterior.

## Reglas de negocio

Los criterios describen el resultado deseado del RS en borrador; no constituyen prueba de que npm ni producción ya lo cumplan.

## Requisitos no funcionales

La comparación debe identificar versión, entorno y evidencia por superficie; no usar datos reales en este ensayo.
