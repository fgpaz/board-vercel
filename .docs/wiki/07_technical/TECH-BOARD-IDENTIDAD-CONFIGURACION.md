---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-IDENTIDAD-CONFIGURACION
kind: technical
status: active
title: "Identidad y configuración de Babel Board"
links:
  code:
    - path: apps/babel-board/src/access.mjs
      role: behavior
    - path: apps/babel-board/src/grants.mjs
      role: behavior
    - path: apps/babel-board/src/server.mjs
      role: behavior
---
# Identidad y configuración de Babel Board

## Resumen

La descripción operativa vigente del arranque, las variables de entorno, la identidad verificada, los grants y sus límites está en [Babel Board server](../../../apps/babel-board/README.md#runtime-configuration), incluidas las secciones «Authorization decision» y «Seeded channels». Ese documento es la fuente de esos hechos mientras se mantenga el enlace; no se duplica aquí su contenido.

El canal tenant `config` no es el registro privado de las personas ni de las instalaciones: la lectura que sus grants dan y el alcance del aviso de cambios sensibles están declarados en el README, junto con la instrucción operativa. Lo que esta página fija es que ese canal no se usa como fuente de identidades.

Caverna es el límite externo para roles y permisos del tenant, no una fuente ya conectada de las variables de arranque ni de membresías de proyecto en Board. Las reglas propias de Board están en el documento operativo enlazado; para las reglas de Caverna corresponde consultar su propio canon.

## Mapa de componentes

- **Cloudflare Access** — entrega la aserción firmada de la petición y es la única fuente de identidad; su política se configura fuera de este repositorio.
- **`apps/babel-board/src/access.mjs`** — valida la aserción y resuelve la identidad verificada de una persona o de una instalación.
- **`apps/babel-board/src/grants.mjs`** — reconcilia al arrancar los grants sembrados del tenant, uno por principal, y retira los grants heredados.
- **`apps/babel-board/src/server.mjs`** — entrada del fork: monta el inspector, publica las rutas HTTP y aplica la misma verificación de Access a cada una.
- **Asociaciones de personas e instalaciones** — su fuente privada autorizada está pendiente; el README declara la configuración vigente y no se sustituye por un canal del tenant.
- **Canal tenant `config`** — guarda la configuración del tenant; no es un registro de identidades ni de asociaciones de instalaciones.
- **Caverna** — canon externo de roles y permisos del tenant, fuera de este repositorio.
