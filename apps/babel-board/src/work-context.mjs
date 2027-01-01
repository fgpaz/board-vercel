// A bounded evidence view, not a second scheduler. Only classify explicit
// labels. Never infer a decision or a next step from the wording of a note.
const excerpt = ({id, revision, text, by, labels}) =>
  ({id, revision, text, actor:by.actor, labels})

export function workContext() {
  let latest = [], next = null
  const references = [], decisions = [], answers = [], possibleDecisions = []
  const affected = new Set()
  let omitted = 0
  function collect(message) {
    if (message.deleted) return
    const item = excerpt(message)
    const labels = item.labels ?? {}
    latest.push(item)
    if (latest.length > 5) latest.shift()
    // A decision is only what its author labelled. scope, source, amends and supersedes
    // travel in labels; a scope intake note is listed apart, never promoted.
    if (labels.kind === 'decision') decisions.push(item)
    if (labels.kind === 'note' && labels.intake === 'scope') possibleDecisions.push(item)
    if (['reply','answer'].includes(labels.kind)) answers.push(item)
    if (labels.kind === 'next') next = item
    if (typeof labels.affected === 'string') {
      for (const actor of labels.affected.split(',').map(s=>s.trim()).filter(Boolean)) affected.add(actor)
    }
    if (labels.goal || labels.evidence || labels.kind === 'proof')
      references.push({id:item.id,revision:item.revision,goal:labels.goal??null,evidence:labels.evidence??null})
    for (const list of [references,decisions,answers,possibleDecisions]) {
      if (list.length > 20) {list.shift(); omitted++}
    }
  }
  return {
    collect,
    result(root) {
      const { owner, for:assigned, claim, needs, epoch, blocked, reason, result } = root.task
      return {
        owner, assigned:assigned ?? null, epoch, claim:claim ? {actor:claim.actor,until:claim.until} : null,
        needs, cause:blocked?.reason ?? reason ?? null, result:result ?? null, version:root.version,
        decisions, possibleDecisions, answers, next, affected:[...affected], references, latest, omitted,
      }
    },
  }
}
