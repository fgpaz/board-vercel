---
wiki_contract: WIKI-CONTRACT-v1
id: RF-BOARD-02
kind: requirement
status: draft
title: "Compartir conversaciones"
links:
  implements: [FL-BOARD-02]
---
# Compartir conversaciones

## Propósito

Permitir a remitente y destinatario compartir con un conjunto exacto sin perder las garantías descritas.

## Comportamiento ordenado

1. Identificar actor y contexto autorizado.
2. Ejecutar la operación en la superficie correspondiente.
3. Comparar respuesta y efectos persistidos con los criterios siguientes.

## Superficies

- `screen` · remitente y destinatario · compartir con un conjunto exacto
- `mcp_tool` · remitente y destinatario · compartir con un conjunto exacto

## Entradas/salidas tipadas

Entradas: identidad y petición de la operación, con identificadores y permisos aplicables. Salidas: resultado identificable o denegación; los detalles de esquema se verifican contra el contrato de cada superficie, aún pendiente de vinculación.

## Errores

La operación denegada o incompatible no debe crear efectos no autorizados. Los códigos y mensajes concretos requieren contraste con el contrato y las pruebas; no se prescriben aquí.

## Criterios de aceptación (numerados)

1. Repetir la operación con el mismo conjunto devuelve el mismo grupo sin duplicar la copia.
2. Un tercero no accede por solapamiento, ruta hija o renombre; una operación incompatible no cambia el conjunto.

## Reglas de negocio

Los criterios describen el resultado deseado del RS en borrador; no constituyen prueba de que npm ni producción ya lo cumplan.

## Requisitos no funcionales

La comparación debe identificar versión, entorno y evidencia por superficie; no usar datos reales en este ensayo.
