import { createHash } from 'node:crypto'
import { GROUPS } from './store.js'

export const LIVE_IDLE_MS = 6 * 60 * 60 * 1000
const HISTORY_MAX = 20

export function itemKey(record) {
  if (record.thread === '') return record.id
  return `t-${createHash('sha256').update(`${record.person}\n${record.thread}`).digest('hex').slice(0, 20)}`
}

export function liveNow(record, now) {
  if (record.live === null) return false
  const end = record.live.until !== undefined ? Date.parse(record.live.until) : Date.parse(record.time) + LIVE_IDLE_MS
  return now < end
}

export function groupOf(record, now) {
  if (record.attention === 'live' && !liveNow(record, now)) return { group: 'info', moved: 'ended' }
  return { group: record.attention, moved: null }
}

export function buildItems(records, now) {
  const byKey = new Map()
  for (const record of records) {
    const key = itemKey(record)
    const item = byKey.get(key)
    if (item === undefined) {
      byKey.set(key, { ...record, key, ids: [record.id], history: [] })
      continue
    }
    item.ids.push(record.id)
    item.read &&= record.read
    if (item.history.length < HISTORY_MAX) item.history.push({ id: record.id, time: record.time, title: record.title, spoken: record.spoken })
  }
  const items = [...byKey.values()].map(item => ({ ...item, ...groupOf(item, now), liveNow: liveNow(item, now) }))
  return items.sort((a, b) => (a.time === b.time ? 0 : a.time < b.time ? 1 : -1))
}

export function countItems(items) {
  const groups = Object.fromEntries(GROUPS.map(group => [group, 0]))
  let unread = 0
  for (const item of items) {
    groups[item.group] += 1
    if (!item.read) unread += 1
  }
  return { groups, unread }
}
