import type { MessageView } from '../api/routes.ts'

/** A goal label is a set of exact native message IDs, not a generic label filter. */
export function goalRefs(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(',').map((id) => id.trim()).filter(Boolean))]
}

export function isObjective(message: MessageView): boolean {
  return !message.deleted && message.labels.kind === 'note' && message.labels.intake === 'scope'
}

/** Only compare within a channel already authorized by the native reads. */
export function linksObjective(task: MessageView, objective: MessageView): boolean {
  return !!task.task && !task.deleted && task.channel === objective.channel && isObjective(objective) && goalRefs(task.labels.goal).includes(objective.id)
}
