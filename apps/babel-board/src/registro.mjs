import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
function canonical(x) {
 if (Array.isArray(x)) return x.map(canonical)
 if (x && typeof x==='object') return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]))
 return x
}
// Una base por instancia. Nunca usar el ID de sesión como sustituto del actor efectivo.
export function registro(path){
 const db=new DatabaseSync(path)
 db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS posts (actor TEXT NOT NULL,id TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(actor,id)) STRICT')
 const insert=db.prepare('INSERT INTO posts(actor,id,digest) VALUES (?,?,?) ON CONFLICT(actor,id) DO NOTHING')
 const get=db.prepare('SELECT digest FROM posts WHERE actor=? AND id=?')
 return {close:()=>db.close(),reservePost(actor,body){
  const digest=createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex')
  insert.run(actor,body.id,digest)
  return get.get(actor,body.id)?.digest===digest
 }}
}
