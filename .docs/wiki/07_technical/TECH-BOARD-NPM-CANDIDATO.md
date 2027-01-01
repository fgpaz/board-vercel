---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-NPM-CANDIDATO
kind: technical
status: draft
title: "Board oficial y extensión de Babel: estado de la transición"
---
# Board oficial y extensión de Babel: estado de la transición

## Resumen

La actualización usa el paquete oficial y separa las adaptaciones de Babel de las funciones del núcleo.

## Mapa de componentes

Servidor y CLI → paquete npm fijado. La extensión compone identidad, archivos, reintentos y lectura; el volumen, el ingreso y los consumidores se verifican por separado.

Publicado el 01/01/2027 00:27 UTC (#71935): `main` cbe4852f, imagen `sha256:b4463ac8…`. Copia fría previa en Contabo. Comprobado en producción: ingreso por Caverna vía mi-mcp, lectura y escritura. El documento sigue en borrador. [Matriz de comandos](TECH-BOARD-CLI-MCP.md) · [Transferencias de archivos](TECH-BOARD-ADJUNTOS-DIRECTOS.md) · [Requisitos de identidad](TECH-BOARD-PROTOCOLO-SERVICIOS-ZERO-TRUST.md).

## Paquete e instalación

El servidor de `apps/babel-board` consume `@vercel/board@0.89.0` del registro con integridad en `pnpm-lock.yaml`. La imagen ya no compila el paquete del workspace. El CLI oficial conserva sus comandos y se puede ejecutar mediante `src/vb.mjs` para el transporte Access heredado. Ese transporte sólo admite el origen de Board, sin redirecciones con credenciales ni mezcla de identidades. No sustituye el protocolo Caverna.

El shim Go de mi-mcp d6429021 admite `MI_MCP_VB_CLI`; el lanzador shell observado en Tesla el 30/12/2026 pone la ruta del CLI directamente y no aplica esa variable. No instalar un archivo suelto ni editar dependencias. Verificar el distribuidor por plataforma y la versión activa después de instalar y después de revertir.

## Identidad y volumen existente

El paquete se fija en 0.89.0 con un parche de una línea (`patches/@vercel__board@0.89.0.patch`), aprobado por Gabriel (#71935/76145): exporta `markVerified`, que ya existe dentro del paquete. No es un fork. El servidor entrega a Board la identidad que verificó Cloudflare Access o Caverna, con los mismos identificadores que en 0.57. No se convierten datos, permisos ni historial. Al actualizar el paquete hay que rehacer el parche y correr la suite: el mantenedor puede cambiar esa función sin aviso.

```sh
node --test test/*.test.mjs
```

La suite completa (100 pruebas) pasa con red aislada y una interfaz IPv4 privada ficticia. Usa datos sintéticos: no acredita el volumen real.

## Límites que se verifican por separado

- La autenticación vincula método y URL de cada prueba DPoP al objeto de petición original. Una denegación no habilita una identidad alternativa. Las rutas adicionales del MCP se despachan dentro de la sesión verificada; no amplían la lista de ingreso de Borde ni la de instalación. La lectura de un catálogo no es permiso para ejecutar sus entradas.
- El escritor serializa cambios de concesiones y renombres de canal sobre el backend local. El bloqueo SQLite de `babel-writer.sqlite` excluye otro escritor que adopte ese contrato, no otro proceso que abra por su cuenta `local.db`. Exigir custodia única y un volumen de una instancia. El subárbol compartido no se renombra ni admite otros miembros por actualización directa.
- `grant-history.mjs` contrasta con la autoridad vigente la última mutación persistida del permiso; no equipara permisos iguales con continuidad. La consulta depende del formato SQLite de esta versión. Una lectura incompleta, una mutación concurrente o una inconsistencia no aporta testigo. La secuencia de prueba incluye restauración tras un cambio y borrado seguido de alta.
- `message-evidence.mjs` sólo completa respuestas ya autorizadas con la misma revisión y estado. Una tarea vigente y asignada puede llevar el cursor de entrada en disponibilidad y su huella; una lectura de Inbox, una respuesta o el reloj no son una transición. Se contrastó una liberación en copia de la versión previa. No activar efectos automáticos sin verificar coincidencia con el evento del canal, su versión y la autorización antes y después. Faltan el caso de historial incompleto, colisiones concurrentes y la lectura real de los clientes.
- Para reintentar, persistir la clave antes del primer envío. En MCP, `legacy-posts.mjs` deriva el identificador anterior usando actor, perfil y principal actuales. Sólo si coincide con la huella de la petición original se consulta el resultado por la API de Board con la autorización actual. Un cambio de texto o destino rechaza la reutilización sin publicar. Se comprobó una raíz editada y una respuesta sin adjuntos en una copia 0.57.0 → 0.89.0. Cambiar el ID del principal rompería esa correlación. Faltan casos con adjuntos, normalizaciones del middleware y clientes fuera del MCP.
- Al iniciar y cada 15 minutos, el adaptador retira parciales interrumpidos y bytes de tickets vencidos sin finalizar. Conserva la marca de baja para que la lectura no caiga al marcador nativo. No elimina archivos completos sin la política de recibos correspondiente.

## Evidencia de clientes

El paquete de banco de Linux se extrajo de nuevo y se verificaron sus 1.339 archivos con Node 22.23.1. Tanto el shim de Go con `MI_MCP_VB_CLI` como la resolución adyacente del CLI oficial dieron 0.89.0; una ruta configurada inválida dio código 2. No sustituye el lanzador de ruta fija instalado ni acredita otras plataformas.

La opción de ensayo `BOARD_TEST_MATCHES=on`, apagada por defecto, añade sólo al MCP del banco las dos operaciones de avisos. No registra nada ni modifica las rutas REST de ingreso. La toma necesita alcance de escritura aunque use GET por dentro. La extensión `match-window.mjs` obtiene la ventana del evento vigente del mismo titular y aviso, no de un plazo supuesto; el ACK es posterior a la entrega. #45870/74792 acredita el conector sobre la variante aislada, no Pi, un retorno de servidor ni activación. El receptor en producción sigue sin cambiar.

La prueba posterior a v5 volvió al motor 0.57 sobre una copia con una respuesta adicional y conservó el mensaje, época 3 y la denegación al sujeto retirado (#71935/74892). No prueba el retorno de la aplicación anterior completa con su emisor y clientes. Por decisión de Gabriel #71935/75339, la nueva entrega automática a Pi **no es requisito de publicación** de Board ni de vb. No registrar watchers ni activar `BOARD_TEST_MATCHES` en el corte. Los avisos previos no se descartan ni se confirman sin evidencia. El lector Go y la extensión Pi mostraron un segundo efecto si falla la persistencia del ID y se pierde el acuse (#67144/74938). No considerar la recepción incierta como confirmada.

El ensayo de parada con SIGTERM encontró un cierre con código cero y `local.db-wal` y `local.db-shm` todavía presentes: el lector de envíos anteriores seguía abierto. Se cierran ahora ese lector, las observaciones y las proyecciones antes del backend. Se esperan las peticiones y sus operaciones pendientes; fallar al cerrar produce código no cero. La prueba abre la copia fría sin borrar diarios, exige integridad de tres bases y recupera tarea y registro sin duplicar el envío. Es un ensayo de servicio en un directorio sintético, no acreditación del volumen real. El procedimiento de corte queda en `apps/babel-board/ROLLBACK.md`.

## Resultado del corte y pendientes

La imagen 0.57 no cerró con SIGTERM en 120 segundos; se forzó la detención y la copia fría incluyó los WAL, con `integrity_check` correcto sobre una copia de la copia. Pendiente: distribuir el CLI `vb` 0.89.0 (los equipos siguen con 0.57.0), comprobar ingreso de personas por Access en producción, adjuntos grandes y el cierre limpio de 0.89.0 en un servicio real. Volver a 0.57 exige restaurar la copia fría (`apps/babel-board/ROLLBACK.md`) y pierde lo escrito después.

## Capacidades que 0.89.0 no sirve (#31464/76434)

`server.mjs` rechaza al arrancar el lector privado (`BOARD_PRIVATE_READER`), el canario de avisos y las proyecciones (`BOARD_CAVERNA`, `BOARD_CAVERNA_PUBLICATION`). Producción los tenía apagados. #75339 pidió mantener apagada la entrega nueva a Pi, no retirar estas capacidades: la guarda viene del candidato de ensayo y no hay una aprobación explícita para el canario ni las proyecciones.

Quedan en `main` los módulos, pero sin cablear: no se montan el filtro del lector ni su escucha privada, `local()` no recibe el selector del canario y `board()` no recibe `finalAccess`. La última versión que las cablea es `b7cbefa6` (imagen `sha256:abff5b11…`). Quitar solo la guarda no las restituye y dejaría las proyecciones y el lector sin el recorte de permisos: hay que rediseñar ese cableado sobre 0.89.0 y probarlo antes de encender cualquiera.

### Corrección propuesta de PR74 (#31464/76439, no desplegada)

- Lector: la escucha privada usa autenticación de dispositivo separada, credencial interna por petición, `x-board-can` limitado al canal y lectura, y comprobación de generación y vigencia antes de soltar la respuesta. Seis casos sintéticos en `test/device-reader.test.mjs`, incluida revocación y reposición. No acredita un consumidor real.
- Avisos: selector fijo sobre `thread(id)`, sin entregar el hilo ni elegir otra respuesta. `test/canary-read.test.mjs` cubre una respuesta entre otras, destino incorrecto, aborto y borrado; no prueba el transporte completo. No se confirmó entrega alguna.
- Proyecciones: siguen rechazadas al arrancar. `authenticate` identifica, el límite de permisos sólo recorta y `Trust.decided` no recibe la persona. Hace falta aplicar la unión sólo a la persona verificada, antes de recortar, también al reevaluar tras el vencimiento. No sustituirla por permisos persistentes. El parche de identidad aprobado no cubre este cambio.

Nada de esto activa Pi, agrega un consumidor ni cambia la configuración de producción.
