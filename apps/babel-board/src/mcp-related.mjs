// Local deterministic search over explicitly authorized channels, using public Board reads.
const members = value => typeof value === 'string' ? value.split(',').map(s => s.trim()).filter(Boolean) : []
const actorOf = m => [m.by?.actor, m.by?.principal, m.by?.handle, m.author?.id, m.author?.handle, typeof m.author === 'string' ? m.author : undefined, m.by].filter(x => typeof x === 'string')
const relationKeys = ['goal', 'needs', 'related', 'relation']
const refs = m => [...(m.task?.needs ?? []).map(id => ({key:'needs',id})), ...relationKeys.flatMap(key => members(m.labels?.[key]).map(id => ({ key, id })))]

/**
 * fetchPage({channel,before,limit}) -> GET /threads response.
 * fetchThread({id,after,limit}) -> GET /messages/:id response.
 * All filters are AND; labels and state use the root; actor/text/cause/goal
 * may occur on any one message, independently. Relations are explicit labels only.
 */
export async function searchRelated({ channels, fetchPage, fetchThread, filters = {}, limit = 100, maxPages = 1000 }) {
  if (!Array.isArray(channels) || !channels.length || channels.some(x => typeof x !== 'string' || !x || x.endsWith('/')) || new Set(channels).size !== channels.length) throw new TypeError('Provide distinct explicit channel names')
  if (typeof fetchPage !== 'function' || typeof fetchThread !== 'function' || !Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(maxPages) || maxPages < 1) throw new TypeError('Invalid reader or pagination limits')
  const allowed = new Set(['goal','actor','labels','state','cause','text','relation'])
  if (!filters || typeof filters !== 'object' || Object.keys(filters).some(k => !allowed.has(k))) throw new TypeError('Invalid filters')
  for (const k of ['goal','actor','state','cause','text']) if (filters[k] !== undefined && (typeof filters[k] !== 'string' || !filters[k])) throw new TypeError(`Invalid ${k}`)
  if (filters.labels !== undefined && (!filters.labels || typeof filters.labels !== 'object' || Array.isArray(filters.labels) || Object.values(filters.labels).some(v => typeof v !== 'string'))) throw new TypeError('Invalid labels')
  if (filters.relation !== undefined && (!filters.relation || typeof filters.relation.id !== 'string' || !filters.relation.id || !['direct','inverse','either'].includes(filters.relation.direction))) throw new TypeError('Invalid relation')
  const issues = [], roots = new Map()
  for (const channel of channels) {
    let before, pages = 0; const seen = new Set()
    while (true) {
      if (++pages > maxPages) { issues.push({channel, reason:'thread_page_limit'}); break }
      const page = await fetchPage({channel, ...(before === undefined ? {} : {before}), limit})
      if (!page || !Array.isArray(page.threads)) throw new TypeError('Invalid thread page')
      for (const t of page.threads) {
        if (!t?.message || typeof t.message.id !== 'string' || !Number.isInteger(t.replies) || t.replies < 0) throw new TypeError('Invalid thread summary')
        if (t.message.channel !== undefined && t.message.channel !== channel) throw new Error('Out-of-scope thread')
        if (!roots.has(t.message.id)) roots.set(t.message.id, {summary:t, channel})
        else issues.push({channel, id:t.message.id, reason:'duplicate_thread_moving_snapshot'})
      }
      if (!Object.hasOwn(page, 'older')) { issues.push({channel, reason:'older_unavailable'}); break }
      if (page.older === null) break
      if (typeof page.older !== 'string' || !page.older || seen.has(page.older)) { issues.push({channel, reason:'invalid_or_repeated_older'}); break }
      seen.add(page.older); before = page.older
    }
  }
  const threads = []
  for (const [id, {summary, channel}] of roots) {
    let after = id, pages = 0, root; const replies = [], seen = new Set([id])
    while (true) {
      if (++pages > maxPages) { issues.push({channel,id,reason:'reply_page_limit'}); break }
      if (summary.replies === 0) break
      const page = await fetchThread({id,after,limit})
      if (!page?.message || page.message.id !== id || !Array.isArray(page.replies)) throw new TypeError('Invalid thread response')
      if (page.message.channel !== undefined && page.message.channel !== channel) throw new Error('Out-of-scope thread')
      if (page.message.version !== summary.message.version) issues.push({channel,id,reason:'version_changed'})
      root = page.message
      if (!page.replies.length) break
      let bad = false
      for (const reply of page.replies) {
        if (reply?.channel !== undefined && reply.channel !== channel) throw new Error('Out-of-scope reply')
        if (typeof reply?.id !== 'string' || seen.has(reply.id)) { bad = true; break }
        seen.add(reply.id); replies.push(reply)
      }
      if (bad) { issues.push({channel,id,reason:'invalid_or_repeated_reply'}); break }
      after = page.replies.at(-1).id
    }
    if (!root) root = summary.message
    if (replies.filter(m => !m.deleted).length !== summary.replies) issues.push({channel,id,reason:'reply_count_changed_or_incomplete'})
    threads.push({message:root,replies,channel})
  }
  const byId = new Map(threads.map(t => [t.message.id,t]))
  const results = threads.filter(t => {
    if (t.message.deleted) return false
    const ms = [t.message,...t.replies].filter(m => !m.deleted), l = t.message.labels ?? {}
    if (filters.goal && !ms.some(m => members(m.labels?.goal).includes(filters.goal))) return false
    if (filters.actor && !ms.some(m => actorOf(m).includes(filters.actor))) return false
    if (filters.state && (t.message.task?.state ?? l.state) !== filters.state) return false
    if (filters.labels && !Object.entries(filters.labels).every(([k,v]) => l[k] === v)) return false
    if (filters.cause && !ms.some(m => members(m.labels?.cause).includes(filters.cause))) return false
    if (filters.text && !ms.some(m => typeof m.text === 'string' && m.text.toLowerCase().includes(filters.text.toLowerCase()))) return false
    if (filters.relation) {
      const {id,direction} = filters.relation
      const inverse = ms.some(m => refs(m).some(r => r.id === id))
      const target = byId.get(id)
      const direct = target && [target.message,...target.replies].filter(m => !m.deleted).some(m => refs(m).some(r => r.id === t.message.id))
      if (!((direction === 'inverse' && inverse) || (direction === 'direct' && direct) || (direction === 'either' && (direct || inverse)))) return false
    }
    return true
  }).sort((a,b) => a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0)
  return {results, complete:issues.length === 0, issues, consistency:'non-atomic; concurrent changes may be missed'}
}
