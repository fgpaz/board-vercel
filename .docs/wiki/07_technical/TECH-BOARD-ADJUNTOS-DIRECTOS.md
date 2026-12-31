---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-ADJUNTOS-DIRECTOS
kind: technical
status: draft
title: "Adjuntos directos con Board oficial · candidato de integración"
---
# Adjuntos directos con Board oficial · candidato de integración

## Resumen

El adaptador separa la autorización del archivo y la transferencia de los bytes.

## Mapa de componentes

Cliente → `direct-files.mjs` → marcador autorizado por Board y almacén privado. Los recibos y el vencimiento deciden el retiro.

La prueba aislada usa @vercel/board 0.89.0 y Node 22.23.1. No modifica el paquete ni la instalación. No es evidencia de despliegue.

## Escritura y lectura

El cliente solicita un ticket en POST /attachments/uploads, hace PUT de los bytes con el encabezado devuelto y finaliza con POST /attachments/uploads/:id. Hay que guardar el ticket sólo durante la carga y no registrarlo. El PUT vence en quince minutos. Se controla la cantidad recibida, se verifica SHA-256 si se suministra y se conserva el digest. El límite es 100 MiB. No se trata una parte como archivo finalizado.

La extensión registra un adjunto pequeño mediante la API pública y guarda los bytes grandes y el índice en babel-direct bajo el volumen de la misma instancia. El registro nativo permite que el propio Board autorice el adjunto: tener el identificador no da derecho a leerlo. El tamaño de la representación directa se proyecta en los mensajes JSON. El archivo entregado es binario; ni el marcador nativo ni los datos de otras respuestas se envían como contenido del archivo. Los clientes que se conectan directamente al backend sin la extensión sólo verían el marcador. No habilitar rutas que salteen el adaptador.

## Entrega, retención y copia

Una respuesta parcial 206 no constituye recepción, ni siquiera sumando rangos. Una transferencia HTTP 200 terminada a un destinatario distinto del autor, o su reacción de confirmación, retira el contenido cuando todas las referencias son compartidas en c/. Un cliente que sólo descarga rangos puede confirmar con la reacción. No se interpreta una desconexión como confirmación. Al vencer el plazo de 30 días se pide al autor que lo reenvíe. El lector autorizado recibe 410; el ajeno, 404.

Conservar el volumen completo, incluidos los archivos del índice, el directorio babel-direct, los adjuntos nativos y mcp-posts.sqlite. Detener el escritor para ensayar restauración. Una copia exclusiva de local.db no recupera los bytes.

## Evidencia y pendientes

El ensayo de integración test/direct-files.test.mjs recorre los tamaños 4 MiB + 1, 8 MiB y 100 MiB; reapertura, control de actor, rango, descarga con hash, retirada por entrega, reacción y caducidad en los días 29 y 31. El control de reacción inyecta el evento y el de caducidad avanza el reloj del barrido; no son una jornada real del servicio. Pendientes: transporte de borde, limpieza tras interrupción y archivos sin mensaje, verificación del cliente instalado, restauración del volumen completo y equivalencia de las demás superficies.
