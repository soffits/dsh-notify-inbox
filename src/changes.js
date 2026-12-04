import { watch } from 'node:fs'
import { join } from 'node:path'
import { createNotices } from '@soffits/dsh-plugin-sdk/host'

export const FILES = ['inbox.jsonl', 'read.json', 'summary.json']
const SETTLE_MS = 50

export function createChanges({ dataDir, persons, warn = () => {} }) {
  const notices = createNotices({ settleMs: SETTLE_MS })
  const watchers = new Map()
  let stopped = false

  function watchFolder(person) {
    if (stopped || watchers.has(person)) return
    try {
      const watcher = watch(join(dataDir, person), (_event, name) => {
        const file = name === null ? 'inbox.jsonl' : String(name)
        if (FILES.includes(file)) notices.notify(file, person)
      })
      watcher.on('error', error => {
        warn(`stopped watching ${person}: ${error.message}`)
        watcher.close()
        watchers.delete(person)
      })
      watchers.set(person, watcher)
    } catch (error) {
      if (error.code !== 'ENOENT') warn(`cannot watch ${person}: ${error.message}`)
    }
  }

  async function sync() {
    for (const person of await persons()) {
      if (!watchers.has(person)) {
        watchFolder(person)
        notices.notify('inbox.jsonl', person)
      }
    }
  }

  async function start() {
    if (stopped || watchers.has('')) return
    try {
      const top = watch(dataDir, () => { sync().catch(error => warn(`inbox folders not read: ${error.message}`)) })
      top.on('error', error => warn(`stopped watching the inbox folder: ${error.message}`))
      watchers.set('', top)
    } catch (error) {
      warn(`cannot watch ${dataDir}: ${error.message}`)
    }
    for (const person of await persons()) watchFolder(person)
  }

  function stop() {
    stopped = true
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
    notices.close()
  }

  return {
    start,
    stop,
    listen: notices.listen,
  }
}
