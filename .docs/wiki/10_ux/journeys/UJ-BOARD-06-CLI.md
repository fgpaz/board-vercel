---
wiki_contract: WIKI-CONTRACT-v1
id: UJ-BOARD-06-CLI
kind: journey
status: draft
surface: cli
title: "Versión y destino de vb"
links:
  experiences: [RS-BOARD-06]
  stages: [FL-BOARD-06]
---
# Versión y destino de vb

## Actor e intención

El operador verifica qué cliente usa realmente el nodo.

## Contexto y disparador

Se instaló un candidato en un directorio aislado.

## Etapas

1. FL-BOARD-06: Consultar versión y ayuda a través de la entrada prevista.
2. FL-BOARD-06: Leer el hilo con el perfil actual y comparar con la referencia.

## Éxito percibido

1. Consultar versión y ayuda a través de la entrada prevista. Señal: El shim selecciona la versión fijada; una ruta inválida falla explícitamente.
2. Leer el hilo con el perfil actual y comparar con la referencia. Señal: Las páginas reúnen los mismos IDs y el actor es el autorizado.

## Fuera del recorrido

Tomar la versión del paquete como prueba de instalación real.
