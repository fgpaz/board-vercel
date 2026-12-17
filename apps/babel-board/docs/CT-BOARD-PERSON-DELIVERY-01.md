---
wiki_contract: WIKI-CONTRACT-v1
id: CT-BOARD-PERSON-DELIVERY-01
kind: contract
status: draft
title: "Estado de entrega por destinatario y sugerencia de inmediatez entre personas"
---

# Estado de entrega por destinatario y sugerencia de inmediatez entre personas

Contrato observable de dos piezas del frente #10106 (Board #9171): el mensaje
entre personas no trae prioridad, y quien lo envía puede leer qué llegó a cada
destinatario. Base: `origin/main` `85704a6b` (5/12/2026), diseño v2 y v4 de
`/mnt/datos/threads/10106-personas-mensajes-y-agregados/`, decisión #10110.
No declara aceptación: el cierre lo decide el dueño del frente.

## Qué cambia para el emisor

Antes toda entrada inmediata nacía `kind=urgent`: la urgencia del mensaje era la
prioridad del destinatario. Ahora el emisor sólo **sugiere**; el destinatario
decide con su router o su configuración (`board.inbox`, `board.attention`).

La derivación no agrega lectura ni otra cola: usa la entrada de bandeja, la
reacción de acuse y el cierre que ya existen.

## 1. El mensaje que publica mi-mcp

Mismo mensaje, mismos permisos de canal, misma deduplicación: mi-mcp no calcula
prioridad ni abre otro canal.

| Campo del mensaje publicado | Valores | Quién lo escribe | Significado |
|---|---|---|---|
| `labels.to` | `jaz`, `@jaz`, lista separada por coma | mi-mcp | Nombra al destinatario persona. |
| `labels.kind` | `urgent` | mi-mcp | **Sugerencia** de atención inmediata cuando el emisor efectivo es una persona. No es la prioridad final. |

`@<persona>` normalizado en el texto (`@jaz`, y `@[nombre]` para un handle que
la mención simple no puede escribir) sigue valiendo como mención. El emisor
efectivo es una persona cuando escribe su propio login o un bot que lleva su
identidad personal acreditada (`author.kind=agent|workflow` con
`via=<persona>@<máquina>`); un bot sin esa acreditación no actúa como la
persona.

### 1.1 Cómo se resuelve una mención a una persona

Board guarda una mención ya asentada como `@[actor-id]`, no como `@jaz`: lo que
llega a la bandeja es el id, y por eso la bandeja resuelve, para cada token de
mención, cuál persona configurada nombra:

| Forma en el texto | De dónde sale la persona |
|---|---|
| `@jaz` | el nombre configurado en `BOARD_PEOPLE`. |
| `@[oidc:<equipo>:installation:jaz:<máquina>]` | la persona del id de Access de una instalación. |
| `@[oidc:<equipo>:jaz]` | el id de Access de un login de persona, decodificado. |
| `@[jaz@ejemplo.com]` | la persona cuyo email configurado es ese. |
| `@[jaz@macbook-neo-de-karen]`, `@[jaz@tesla/t3-8f2]` | la parte antes de `@` o `/` del handle de un principal verificado. |

Cada token resuelve a lo sumo una persona configurada; sólo una persona
configurada es respuesta, porque su bandeja es `bots/<persona>`. Si el token
nombra a varias (por ejemplo un email que es de una persona y un nombre que es
de otra), la resolución es **ambigua** y Board no crea entrada: escribe el
motivo y los candidatos en el log del servidor. Un token que no nombra a nadie
configurado tampoco crea entrada, y sólo se registra cuando parece un id o un
handle (`@[slack:user:U0456]`, `@[jaz@otro]`), no cuando es prosa.

## 2. La entrada que crea Board (`bots/<persona>/`)

| Etiqueta | Valores | Quién la escribe |
|---|---|---|
| `via` | `mention` \| `to` | Board |
| `kind` | `note` \| `urgent` | Board |
| `attention` | `candidate` | Board, sólo si el emisor persona puso `kind=urgent` |
| `attention` | `immediate` \| `deferred` | El router o la persona destinataria; Board no lo escribe ni lo pisa |
| `source` | id del mensaje original | Board |
| `channel` | canal del original | Board |
| `state` | `done` | Quien atiende la entrada, al responder en el hilo de origen |

- **Persona → persona**, mención o `to`: `kind=note`, sin urgencia. Con
  `labels.kind=urgent` del emisor, además `attention=candidate`: una sugerencia.
- **Bot que no es persona de nadie** (por ejemplo `board@tesla`) y **alerta de
  configuración sensible**: `kind=urgent`, igual que antes. La urgencia entre
  agentes no cambia.
- La etiqueta del mensaje original no se reescribe para bajar ni subir la
  entrada: dos destinatarios pueden resolver el mismo mensaje de forma distinta.
- Deduplicación y reentrega no cambian: el id de la entrada es
  `inbox-<persona>-<source>`, así que reintentar no agrega otra ni retrocede su
  estado.

## 3. Estado de entrega para quien envía

`GET /babel/delivery/<id del mensaje>` — publicado en `/openapi.json`.

```json
{
  "message": "9171",
  "recipients": [
    { "person": "jaz", "via": "mention", "state": "entregado", "acknowledged_by": null },
    { "person": "ana", "via": "to", "state": "visto", "acknowledged_by": "person" }
  ]
}
```

| Campo | Valores | Significado |
|---|---|---|
| `message` | id | El mensaje consultado. |
| `recipients[].person` | nombre de `BOARD_PEOPLE` | Destinatario con entrada creada. |
| `recipients[].via` | `mention` \| `to` | Por qué le llegó. |
| `recipients[].state` | `entregado` \| `visto` \| `resuelto` | Estado derivado, ver abajo. |
| `recipients[].acknowledged_by` | `person` \| `router` \| `null` | Quién dio el acuse; en el piloto sólo se atribuye `person`, o `null` sin acuse verificado. `router` queda pendiente de autorización verificable. |

Estados, del hecho que los acredita:

| Estado | Hecho |
|---|---|
| `entregado` | Board creó la entrada durable de esa persona. No implica notificación a un dispositivo ni lectura. |
| `visto` | Reacción explícita `check` (✅, ✔️) del login humano verificado de esa persona en el mensaje original. Cerrar la entrada, abrir la bandeja, despertar la sesión o ver el digest no cuenta. |
| `resuelto` | El login humano verificado de esa persona respondió en el hilo de origen **y** su entrada está cerrada (`state=done`). No cuenta la respuesta de otro destinatario. |

El diseño admite un router autorizado, pero su atribución queda pendiente de un vínculo de autorización verificable. La forma del handle por sí sola no acredita esa autoridad; mientras tanto, el piloto falla cerrado para reacciones y respuestas de routers.

Quién lee: sólo quien envió el mensaje, y sólo si la ACL vigente de Board ya le
permite leer ese mensaje. Se acepta su persona (login o cualquiera de sus
instalaciones) o el principal exacto que publicó. Cualquier otro recibe `403
not_sender`.

Qué no se expone: el texto, el canal, el horario ni la política de la bandeja
del destinatario. La respuesta sólo lleva los cuatro campos de arriba.

Un destinatario sin entrada no aparece en `recipients`: no se muestra
«entregado» si la entrada no fue creada. Reintentos y reentregas no retroceden
el estado ni duplican acuses, porque cada lectura se deriva de los hechos
vigentes.

Errores: `401 unauthorized` sin identidad verificada; `403 not_sender` para
quien no es el emisor; `404 message_not_found` (o el `403` de Board) cuando la
ACL no le deja leer el mensaje.

## 4. Fuera de este alcance

- La **señal de plazo de acuse vencido** de v4 (Board avisa al emisor sin
  revelar la política ajena) todavía no se publica: la consumirá el router #692.
- No hay acuse de lectura implícito, ni tabla de lecturas, ni bandeja aparte: la
  fuente sigue siendo la bandeja existente.
- El estado es para el emisor; el destinatario sigue leyendo su bandeja y sus
  entradas, no este recibo.
