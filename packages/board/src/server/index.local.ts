// A Node server entry for self-hosted boards. Unlike index.ts, this entry never imports a Vercel
// backend, credentials, project discovery, or deployment identity.
import { createBoard, type Board, type BoardOptions } from './board.ts'

export function board(options: BoardOptions): Board {
  if (!options.backend) throw new Error('board: pass an explicit backend to the self-hosted server entry')
  return createBoard(options, {
    backend: () => { throw new Error('board: backend is required by the self-hosted server entry') },
    sync: () => import('../sync/engine.ts'),
    serving: null,
    sandbox: null,
  })
}

export * from './exports.ts'
export { markVerified } from './auth.ts'
