---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-VENCIMIENTO-TAREAS
kind: technical
status: active
title: "Recuperación del vencimiento de tareas locales"
links:
  code:
    - path: packages/board/src/server/local.ts
      role: behavior
    - path: packages/board/src/server/tasks.ts
      role: behavior
    - path: packages/board/src/scheduler/local.ts
      role: behavior
    - path: packages/board/scripts/verify-local-claim-restart.mjs
      role: test
---
# Recuperación del vencimiento de tareas locales

## Resumen

La recuperación tras reinicio distingue el vencimiento de la reserva y el momento en que se observa.

## Mapa de componentes

Almacén local → control de reserva → consumidor de tareas. La reprogramación descrita para la base anterior no se presupone en npm: la prueba del candidato observó recuperación al volver a reclamar.

Al abrir un board local, antes de atender solicitudes, Board recorre las tareas persistidas reclamadas y vuelve a armar en el scheduler local el plazo de cada claim, incluso si ya venció. Los temporizadores siguen perteneciendo al proceso; no se añade otro servicio ni almacén. La reapertura ocurre en el primer uso del backend, no por el mero `bind`.

Al dispararse, el consumidor existente relee la tarea y comprueba estado, epoch y plazo actual antes de solicitar el append condicional de `task.expired`. Una renovación, liberación, cancelación u otro claim invalida el temporizador anterior; si compiten entregas, el append condicional vuelve a leer y solo vence el claim vigente una vez. El evento alimenta la transición `readyTransition` existente. Sin scheduler, continúa el vencimiento oportunista de las operaciones de tareas. Si no se puede armar un temporizador, se registra el fallo y se conserva ese mecanismo oportunista.

## Banco de regresión

Tras compilar `packages/board` con el flujo habitual, ejecutar desde la raíz del repositorio `node packages/board/scripts/verify-local-claim-restart.mjs`. Usa procesos Node separados, relojes reales y dos bases SQLite temporales aisladas; tarda alrededor de 40 segundos y las elimina al terminar. Reabre una base antes y otra después del plazo, verifica un solo vencimiento y su testigo, renovación, bloqueo, cancelación y liberación, y vuelve a abrir las mismas bases para comprobar que no se repite el evento. No requiere datos ni servicios vivos.
