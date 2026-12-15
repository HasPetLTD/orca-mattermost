import { createHash } from 'node:crypto'

// Keep keys short and free of URLs. This partitions storage, it does not encrypt it.
export function accountPrefix(server: string, userId: string): string {
  if (!server || !userId) throw new Error('Missing account identity')
  return 'mm_' + createHash('sha256').update(JSON.stringify([server, userId])).digest('hex').slice(0, 32) + '_'
}
