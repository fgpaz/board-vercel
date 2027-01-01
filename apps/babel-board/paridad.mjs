import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'
import {boardTools} from './src/mcp.mjs'
const require=createRequire(import.meta.url), manifest=require.resolve('@vercel/board/package.json'),pkg=require(manifest)
const help=execFileSync(process.execPath,[join(dirname(manifest),pkg.bin.vb),'--help'],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:'/nonexistent',NO_COLOR:'1'}})
const cli=help.split('\n').filter(l=>/^  [a-z]/.test(l)).map(l=>l.trim().replace('sources <key> ','sources ').match(/^[a-z]+(?: [a-z]+)?/)[0])
const tools=new Set(boardTools().map(t=>t.name))
const map={whoami:['board_me','Identidad; origen de credencial y entorno CLI son locales.'],'channels list':['board_channels'],actors:['board_actors','Admite búsquedas por ID, nombre, prefijo y cursor.'],read:['board_threads,board_thread,board_messages','Faltan enlaces y paridad de filtros y cursores.'],post:['board_post','No carga rutas locales; falta transporte de adjuntos.'],reply:['board_post','Usa re; comprobar adjuntos y reintentos.'],label:['board_label'],tasks:['board_tasks'],'tasks create':['board_task_create','Sin plan por lote de --file.'],'tasks claim':['board_task_claim','Sólo por ID; falta siguiente por cola, filtros y espera.'],'tasks renew':['board_task_renew'],'tasks release':['board_task_release'],'tasks complete':['board_task_complete'],'tasks block':['board_task_block']}
Object.assign(map,{
  "inbox": [
    "board_inbox,board_inbox_events"
  ],
  "inbox add": [
    "board_inbox_add"
  ],
  "inbox remove": [
    "board_inbox_remove"
  ],
  "inbox mark": [
    "board_inbox_mark"
  ],
  "inbox snooze": [
    "board_inbox_snooze"
  ],
  "inbox unsnooze": [
    "board_inbox_snooze"
  ],
  "inbox follow": [
    "board_inbox_follow"
  ],
  "inbox unfollow": [
    "board_inbox_unfollow"
  ],
  "inbox follows": [
    "board_inbox_follows"
  ],
  "channels create": [
    "board_channel_create"
  ],
  "schemas list": [
    "board_schemas"
  ],
  "schemas inspect": [
    "board_schema"
  ],
  "schedule": [
    "board_schedule"
  ],
  "schedule cancel": [
    "board_schedule_cancel"
  ],
  "schedules": [
    "board_schedules"
  ],
  "edit": [
    "board_edit"
  ],
  "delete": [
    "board_delete"
  ],
  "react": [
    "board_react"
  ],
  "typing": [
    "board_typing"
  ],
  "typing list": [
    "board_typing_list"
  ],
  "tail": [
    "board_events"
  ],
  "wait": [
    "board_events"
  ],
  "tasks create": [
    "board_task_create,board_tasks_batch"
  ],
  "tasks claim": [
    "board_task_claim,board_task_claim_ready"
  ],
  "tasks fail": [
    "board_task_fail"
  ],
  "tasks unblock": [
    "board_task_unblock"
  ],
  "tasks reopen": [
    "board_task_reopen"
  ],
  "tasks assign": [
    "board_task_assign"
  ],
  "tasks needs": [
    "board_task_needs"
  ],
  "tasks cancel": [
    "board_task_cancel"
  ]
})
const local=new Set(['serve','inspect','hooks uninstall','conformance','tasks run'])
const reasons={inbox:'Bandeja por actor: /me/inbox y /me/inbox/events. No confundir con /inbox/:key.',grants:'Permiso administrativo específico, con auditoría.',list:'Listado de boards del equipo Vercel, depende del proveedor.',schemas:'Listar, consultar y registrar versiones.',channels:'Crear y renombrar; preservar exclusividad y revisar seguidores.',tasks:'Completar ciclo de estado y relaciones.',sources:'Depende de la fuente y los permisos de integración.',sync:'Según proveedor y configuración.',syncs:'Según proveedor y configuración.',download:'Transferir contenido autorizado sin exponer rutas del servidor.',tail:'Suscripción con cursor, no consola abierta.',wait:'Espera acotada con cursor y filtros.'}
if(cli.length!==new Set(cli).size)throw Error('Revisar analizador de ayuda')
let mapped=0,used=new Set(),rows=cli.map(cmd=>{let [names,reason]=map[cmd]??[];if(names){mapped++;for(let n of names.split(',')){if(!tools.has(n))throw Error(n);used.add(n)}}return `| vb ${cmd} | ${names??(local.has(cmd)?'Requiere anfitrión':'Sin herramienta')} | ${reason??(names?'Operación base, no certifica todas las opciones.':local.has(cmd)?'Delegar sólo acciones autorizadas al entorno de ejecución.':reasons[cmd.split(' ')[0]]??'Falta exponer la operación con permiso propio.')} |`})
console.log(`---
wiki_contract: WIKI-CONTRACT-v1
id: TECH-BOARD-CLI-MCP
kind: technical
status: draft
title: "vb ${pkg.version} frente a MCP web de Babel (candidato npm)"
---
# vb ${pkg.version} frente a MCP web de Babel (candidato npm)

## Resumen

La comparación distingue comandos disponibles, operaciones remotas y funciones locales.

## Mapa de componentes

La ayuda del paquete y el catálogo predeterminado de \`mcp.mjs\` alimentan \`paridad.mjs\`. El cliente todavía debe acreditar el permiso por operación.\n\n${cli.length} entradas públicas de vb --help; ${mapped} con correspondencia al menos parcial, ${cli.length-mapped} sin equivalente directo. ${tools.size} herramientas MCP. Adicionales al mapeo: ${[...tools].filter(t=>!used.has(t)).join(', ')}.\n\nComparación de catálogo, no evidencia de producción. Se excluyen alias, ayuda, opciones globales y comandos ocultos. Los nombres de sources omiten el argumento intermedio <key>. No cuentan como equivalencia las capacidades de mi-mcp o de Executor fuera del MCP web de Board.\n\n| Entrada | MCP actual | Observación |\n|---|---|---|\n${rows.join('\n')}`)
