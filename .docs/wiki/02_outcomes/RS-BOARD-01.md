---
wiki_contract: WIKI-CONTRACT-v1
id: RS-BOARD-01
kind: outcome
status: draft
title: "Identidad y revocación"
---
# Identidad y revocación

## Resultado observable

Una persona o dispositivo autorizado lee sólo el canal concedido mediante la API; un cambio de autoridad invalida la lectura pendiente.

## Beneficiario

Titular de la cuenta y lector privado de Executor.

## Criterios de éxito

- La identidad de Caverna se conserva hasta el autor observado. Un lector de un canal no puede escribir ni leer un canal vecino.
- Revocar y volver a conceder el mismo permiso durante una lectura no libera la respuesta iniciada bajo la concesión anterior.

## Fuera de alcance del RS

Crear un proveedor de identidad paralelo.
