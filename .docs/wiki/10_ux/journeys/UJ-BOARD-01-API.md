---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-01-API
kind: journey
status: draft
surface: api
title: "Identidad del dispositivo"
links:
  experiences: [RS-BOARD-01]
  stages: [FL-BOARD-01]
---
# Identidad del dispositivo

## Actor e intención

El operador verifica una instalación antes de confiarle una tarea.

## Contexto y disparador

Se renovó la identidad del dispositivo.

## Etapas

1. FL-BOARD-01: Consultar /me con el perfil esperado.
2. FL-BOARD-01: Leer el canal permitido y uno ajeno.

## Éxito percibido

1. Consultar /me con el perfil esperado. Señal: El sujeto es el de la instalación y el perfil se mantiene.
2. Leer el canal permitido y uno ajeno. Señal: Sólo vuelve contenido del primero; la baja impide releerlo.

## Fuera del recorrido

Transferir reservas o elevar permisos.
