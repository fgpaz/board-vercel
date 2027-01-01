---
wiki_contract: WIKI-CONTRACT-v1
id: RS-BOARD-02
kind: outcome
status: draft
title: "Privacidad de conversaciones compartidas"
---
# Privacidad de conversaciones compartidas

## Resultado observable

Al compartir un hilo desde mi-mcp, sólo el conjunto elegido puede abrir la copia en el inspector.

## Beneficiario

Remitente y destinatarios de un hilo compartido.

## Criterios de éxito

- Repetir la operación devuelve el mismo grupo sin repetir copia. El receptor ve sólo lo compartido.
- Un tercero no obtiene acceso mediante una regla superpuesta, una ruta hija o un cambio de nombre. La operación incompatible no modifica el conjunto.

## Fuera de alcance del RS

Cambiar permisos de proyectos no relacionados.
