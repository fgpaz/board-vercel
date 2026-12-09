# Banco de avisos v1 sobre Board local persistente

Banco aislado del frente #14661. Arranca un Board real con el backend local del producto en un
directorio descartable, publica un mensaje por `POST /api/board/messages` con una identidad
sintética, y sirve `pull`/`confirm` de notices v1 sobre un puerto que lee ese mensaje persistido por
la API de Board. No monta `src/server.mjs`, no usa Access, no llama watchers y no crea otro broker.

Base fijada: `0b6b80d0920f7bc97d8ba3ca39df03612692d958`.

## Arranque

```sh
node apps/babel-board/notices-bank/board-runner.mjs
```

El runner crea un directorio temporal, levanta `real-board-child.mjs`, publica un hecho real, mide
el flujo completo y borra el directorio al terminar. El informe JSON incluye el descriptor
versionado, las comprobaciones y las instrucciones de publicación y lectura.

Para ejecutar el servidor del banco por separado:

```sh
node apps/babel-board/notices-bank/real-board-child.mjs /ruta/al/config.json
```

El config es privado (0600) y contiene `dataDir`, `deliveryDb`, `issuer`, `channel`, `destination`
e `identities` (cada entrada tiene `role`, `token`, `sub` y `handle`; los dos roles requeridos son `publisher` y `transport`). Nunca se imprimen
los tokens.

## Superficie

| Operación | Ruta | Notas |
| --- | --- | --- |
| API Board | `/api/board/*` | Se reenvía al `fetch` real de Board. Incluye `POST /api/board/messages` y las lecturas. |
| `pull` | `POST /api/board/notices/v1/pull` | Sólo la identidad de transporte; sólo el canal y el destino estáticos. |
| `confirm` | `POST /api/board/notices/v1/confirm` | Coteja principal, `delivery_id` y el recibo del intento vigente. |
| Descriptor | `GET /__bank/descriptor` | Incluye el OpenAPI del banco, sin cambios de producto. |
| Comprobante | `GET /__bank/receipt/<delivery_id>` | Sólo lectura para el publicador de banco: estado, ID de mensaje, intentos y confirmación. Sin contenido ni recibo. |

La identidad de transporte no puede llamar las rutas normales de Board ni leer comprobantes de banco. El puerto usa una lectura interna acotada al canal bajo autorización; esto no se expone al cliente.

## Fuente y estado

- La fuente es el mensaje persistido del Board real, leído por la API de Board (`GET /messages` y
  `GET /messages/:id`), sólo lectura. No se leen ni escriben tablas de Board.
- El canal, el destino y el principal de transporte son fijos. Se exige `labels.to` y un
  `labels.kind` habilitado; no se resuelve el coordinador de la raíz.
- El estado de entrega usa el store Board-owned `src/notices-v1/delivery-store.mjs` con un SQLite
  propio del banco (`deliveryDb`), separado de `local.db`. Guarda asignación,
  intentos y la confirmación por ID; no guarda cuerpo, contenido ni valor del recibo.
- El `delivery_id` deriva del ID del mensaje y del destino, así que es estable entre intentos. Cada
  `pull` emite un intento nuevo con un recibo nuevo. `confirm` acepta una sola vez el intento
  vigente; repetir el recibo confirmado vuelve a responder `confirmed`.

## Faltantes de este primer banco

- Un solo canal y un solo destino aislado; no mide concurrencia entre destinos.
- La lectura de la cola usa la página por defecto de `GET /messages?channel=...&limit=500`; una
  acumulación mayor necesita cursor durable y queda fuera de este corte.
- El estado de entrega no usa una sesión A2 de Board: la entrega no es un evento del contrato de
  Board y agregarlo es una decisión de producto. Se usó el SQLite aislado que el alcance permite.
- El descriptor del producto sigue declarando el puerto `pending`; este banco no lo modifica ni
  monta la frontera en `src/server.mjs`.
- No hay long poll entre procesos ni notificación; la espera acotada se resuelve dentro del puerto.
