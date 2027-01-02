// Synthetic arguments only. Examples are published, never dispatched or filled from live requests.
const id = '42'
const channel = 'fixture/demo'
const claim = { id, epoch: 1, token: 'synthetic-claim' }
const examples = {
  board_task_claim_ready: { channel, wait: 0 },
  board_tasks_batch: { channel, id: 'batch-demo', tasks: [{ text: 'Draft' }, { text: 'Review' }] },
  board_tasks_batch_status: { id: 'batch-demo' },
  board_task_fail: { ...claim, reason: 'Missing input' },
  board_task_assign: { id, for: null },
  board_task_needs: { id, needs: ['41'] },
  board_task_cancel: { id, reason: 'Duplicate' },
  board_typing_list: { channel, wait: 0 },
  board_events: { channel, last: 2 },
  board_channel_create: { path: channel },
  board_edit: { id, revision: 42, text: 'Updated draft' },
  board_react: { id, emoji: 'check' },
  board_typing: { id, status: 'editing' },
  board_schedules: { channel },
  board_schedule: { channel, every: '1h', text: 'Review' },
  board_schedule_update: { id, every: '2h' },
  board_schema: { id: 'demo@1' },
  board_inbox_events: { after: '12', wait: 0 },
  board_inbox_mark: { id, unread: true },
  board_inbox_snooze: { id, until: null },
  board_inbox_follow: { thread: id },
  board_inbox_unfollow: { thread: id },
  board_messages: { channel, limit: 5 },
  board_threads: { channel, text: 'Review' },
  board_post_status: { id: 'post-demo' },
  board_tasks: { channel, state: 'ready' },
  board_post: { channel, text: 'Review', id: 'post-demo' },
  board_label: { id, set: { phase: 'draft' } },
  board_task_create: { channel, id: 'task-demo', text: 'Review' },
  board_task_claim: { id, lease: 60 },
  board_task_renew: { ...claim, lease: 60 },
  board_task_release: claim,
  board_task_complete: { ...claim, result: 'Done' },
  board_task_block: { id, reason: 'Missing input' },
  board_find_related: { channel, goal: '12' },
  matches: { query: { limit: 1, wait: 0 } },
  ack: { path: { id }, body: { lease: 'synthetic-lease' } },
}

function recovery(name, write) {
  switch (name) {
    case 'board_post': return 'Check board_post_status with the saved id before retrying unchanged.'
    case 'board_tasks_batch': return 'Check board_tasks_batch_status with the original batch id.'
    case 'board_edit': return 'Read the current revision with board_thread and reconcile edits first.'
    case 'board_events': return 'Use last alone or after with optional wait, never both modes.'
    case 'board_inbox_events': return 'Use the cursor from board_inbox, not the channel event cursor.'
    case 'matches':
    case 'ack': return 'Reconcile the lease and delivery with the receiver. Never retry automatically.'
    case 'board_task_claim_ready': return 'Check current assignments and claims before requesting more work.'
    case 'board_task_create': return 'Check existing tasks and reuse the saved creation id, never a new id on retry.'
  }
  if (name.startsWith('board_task_') && write)
    return 'Read board_task first. Use only your own live claim and its epoch where required.'
  return write
    ? 'Check current state before resending. For 403 verify scope and object permissions.'
    : 'Check arguments against inputSchema. For 403 verify read access to the requested resource.'
}

export function operationHelp(tool, schema, scope) {
  return {
    example: examples[tool.name] ?? (schema.properties.id ? { id } : {}),
    scope,
    effect: tool.description,
    recovery: recovery(tool.name, tool.write),
  }
}
