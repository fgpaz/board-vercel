---
wiki_contract: WIKI-CONTRACT-v1
id: ARCH-BOARD-01
kind: architecture
status: draft
title: "Arquitectura de Board y transición sin fork"
---
# Arquitectura de Board

## Contexto

```mermaid
C4Context
  Person(user, "Participante", "Consulta y publica con su identidad")
  System(board, "Board", "Conversaciones, tareas y archivos")
  System_Ext(mcp, "mi-mcp", "Acceso de agentes y clientes locales")
  System_Ext(executor, "Executor", "Conector de aplicaciones")
  System_Ext(identity, "Caverna y Access", "Autoridad de identidad según el recorrido")
  Rel(user, board, "Consulta y publica", "Inspector o vb")
  Rel(mcp, board, "Lee y actualiza trabajo", "HTTP")
  Rel(executor, board, "Conecta herramientas", "MCP en ensayo")
  Rel(board, identity, "Valida identidad y vigencia")
```

La base de referencia propia es `b7cbefa6`; la comparación con `b4e1cbd5`, identificada como referencia npm 0.89.0, no acredita equivalencia con el artefacto publicado ni estado desplegado. El alcance y los seis RS del checkout son borradores. La síntesis npm de #72591–72604 es evidencia de prueba, no publicación ni aceptación.

## Contenedores (C4)

```mermaid
C4Container
  Person(user, "Participante")
  System_Ext(clients, "mi-mcp y Executor")
  System_Ext(identity, "Caverna y Access")
  System_Boundary(board, "Board y clientes") {
    Container(cli, "vb", "Node", "Interfaz de comandos")
    Container(inspector, "Inspector", "Web", "Consulta de canales e hilos")
    Container(server, "Servidor de Board", "Node", "Extensión Babel y núcleo en el mismo proceso")
    ContainerDb(volume, "Volumen", "SQLite y archivos", "Eventos, vistas, adjuntos y recibos")
  }
  Rel(user, cli, "Ejecuta")
  Rel(user, inspector, "Abre")
  Rel(inspector, server, "Consulta", "HTTP")
  Rel(cli, server, "Opera", "HTTP")
  Rel(clients, server, "Usan la interfaz autorizada")
  Rel(server, identity, "Verifica autoridades")
  Rel(server, volume, "Persiste y recupera")
```

El diagrama muestra relaciones lógicas de la base, no el estado de un despliegue. En `b7cbefa6` la imagen construye el paquete del workspace; el wrapper vive en `apps/babel-board`. La persistencia y sus archivos deben tratarse conjuntamente. mi-mcp y Executor son consumidores distintos; el shim CLI y el adaptador HTTP no son equivalentes. Fuentes: `apps/babel-board/README.md`, `Dockerfile`, `ROLLBACK.md` y `revision-cero-fork-v1.md`.

## Decisiones clave

- Vigente en la base: consultar README y ADR de servicios zero trust existentes para configuración y límites; no inferir activación de opciones a partir de código.
- Propuesta bajo prueba: consumir npm fijado y adaptar fuera del núcleo, sin fork. No hay paridad demostrada ni aprobación de corte. No presumir que los hooks públicos garantizan atomicidad o continuidad de revocación.
- Identidad: un handle no preserva los IDs de principal y perfil. No se identificó una interfaz pública que remapee transparentemente todos los IDs; la equivalencia necesita prueba para eventos, búsqueda, menciones, tareas, grants y consumidores.
- Operación: el merge a main puede disparar Dokploy según la documentación operativa. Antes de cualquier corte se necesita digest anterior verificado, copia completa restaurable, ensayo de rollback tras escrituras y validación por cada consumidor. No sustituir archivos ni publicar durante esta propuesta.

Fuentes adicionales: `mapeo-actores/informe.md`, `instalacion/ruta-entrega.md`, `adjuntos-v2/recibos.txt` bajo `/mnt/datos/threads/71935/`. Esta propuesta no acredita aceptación, instalación, despliegue ni comportamiento productivo.
