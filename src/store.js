import { open, readFile, readdir, rename, stat, writeFile, mkdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const PERSON_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/
const INBOX = 'inbox.jsonl'
const READ = 'read.json'
const SUMMARY = 'summary.json'

const text = value => (typeof value === 'string' ? value : '')
const list = value => (Array.isArray(value) ? value : [])
const words = value => (typeof value === 'string' ? value : value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(v => typeof v === 'string') ? value : '')

export const GROUPS = ['urgent', 'live', 'handled', 'info']
const MAX_THREAD = 120

const isoTime = value => {
  const at = Date.parse(text(value))
  return Number.isNaN(at) ? undefined : new Date(at).toISOString()
}

function liveOf(raw) {
  if (raw === true) return {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  const until = isoTime(raw.until)
  if (until !== undefined) out.until = until
  const from = isoTime(raw.progress?.from)
  const to = isoTime(raw.progress?.to)
  if (from !== undefined && to !== undefined && from < to) out.progress = { from, to }
  return out
}

function handledOf(raw) {
  const value = typeof raw === 'string' ? { text: raw } : raw
  if (value === null || typeof value !== 'object' || Array.isArray(value) || text(value.text).trim() === '') return null
  const at = isoTime(value.at)
  return at === undefined ? { text: value.text.trim() } : { text: value.text.trim(), at }
}

export function attentionOf(record) {
  if (GROUPS.includes(record.attention)) return record.attention
  if (record.handled !== null) return 'handled'
  if (record.live !== null) return 'live'
  if (record.lane === 'interrupt') return 'urgent'
  return 'info'
}

export function normalize(raw, person) {
  if (typeof raw !== 'object' || raw === null || !RECORD_ID_PATTERN.test(text(raw.id))) return undefined
  const time = Date.parse(text(raw.time))
  if (Number.isNaN(time)) return undefined
  const record = {
    id: raw.id,
    person,
    time: new Date(time).toISOString(),
    lane: text(raw.lane) || 'next-moment',
    domain: text(raw.domain),
    title: text(raw.title),
    spoken: text(raw.spoken),
    text: text(raw.text),
    links: list(raw.links).filter(link => typeof link === 'string' && /^https?:\/\//i.test(link)),
    files: list(raw.files).filter(file => typeof file?.name === 'string').map(file => ({
      name: file.name,
      size: typeof file.size === 'number' ? file.size : undefined,
      stored: file.stored === true,
      reason: text(file.reason) || undefined,
    })),
    source: text(raw.source),
    key: text(raw.key),
    attention: text(raw.attention),
    thread: text(raw.thread).trim().slice(0, MAX_THREAD),
    live: liveOf(raw.live),
    handled: handledOf(raw.handled),
    session: /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(text(raw.session)) ? raw.session : null,
    test: raw.test === true,
    push: raw.push !== false,
    routed: list(raw.routed).filter(row => typeof row?.destination === 'string').map(row => ({
      destination: row.destination,
      type: text(row.type),
      ok: row.ok === true,
      detail: text(row.detail) || undefined,
    })),
  }
  record.attention = attentionOf(record)
  if (record.live === null && record.attention === 'live') record.live = {}
  return record
}

export function parseLines(chunk, person) {
  const end = chunk.lastIndexOf(0x0a)
  if (end < 0) return { records: [], bad: 0, used: 0 }
  const records = []
  let bad = 0
  for (const line of chunk.subarray(0, end).toString('utf8').split('\n')) {
    if (line.trim() === '') continue
    let value
    try {
      value = JSON.parse(line)
    } catch {
      bad += 1
      continue
    }
    if (value?.type !== undefined) continue
    const record = normalize(value, person)
    if (record === undefined) bad += 1
    else records.push(record)
  }
  return { records, bad, used: end + 1 }
}

export async function readFrom(path, offset) {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    const length = Math.max(0, size - offset)
    const buffer = Buffer.alloc(length)
    if (length > 0) await handle.read(buffer, 0, length, offset)
    return buffer
  } finally {
    await handle.close()
  }
}

const HEAD_BYTES = 256

async function readHead(path, length) {
  try {
    const handle = await open(path, 'r')
    try {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, 0)
      return buffer.subarray(0, bytesRead).toString('latin1')
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
}

async function atomicWrite(path, value) {
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 })
  await rename(tmp, path)
}

function keyedQueue() {
  const tails = new Map()
  return (key, task) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task)
    const tail = run.catch(() => undefined)
    tails.set(key, tail)
    tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key)
    })
    return run
  }
}

export function isRead(marks, record) {
  if (marks.unread.includes(record.id)) return false
  return (marks.readBefore !== '' && record.time <= marks.readBefore) || marks.read.includes(record.id)
}

export function createStore(dataDir) {
  const cache = new Map()
  const reading = keyedQueue()
  const writing = keyedQueue()

  async function persons() {
    let entries
    try {
      entries = await readdir(dataDir, { withFileTypes: true })
    } catch {
      return []
    }
    return entries.filter(entry => entry.isDirectory() && PERSON_PATTERN.test(entry.name)).map(entry => entry.name).sort()
  }

  const records = person => reading(person, () => readRecords(person))

  async function readRecords(person) {
    const path = join(dataDir, person, INBOX)
    let info
    try {
      info = await stat(path)
    } catch {
      cache.delete(person)
      return { records: [], bad: 0 }
    }
    let entry = cache.get(person)
    const replaced = entry !== undefined && entry.head !== '' && (await readHead(path, entry.head.length)) !== entry.head
    if (entry === undefined || entry.ino !== info.ino || info.size < entry.offset || replaced) {
      entry = { ino: info.ino, offset: 0, head: '', records: [], bad: 0 }
      cache.set(person, entry)
    }
    if (info.size > entry.offset) {
      if (entry.offset === 0) entry.head = await readHead(path, HEAD_BYTES)
      const parsed = parseLines(await readFrom(path, entry.offset), person)
      entry.records.push(...parsed.records)
      entry.bad += parsed.bad
      entry.offset += parsed.used
    }
    return { records: entry.records, bad: entry.bad }
  }

  async function marks(person) {
    try {
      const value = JSON.parse(await readFile(join(dataDir, person, READ), 'utf8'))
      const ids = key => list(value[key]).filter(id => typeof id === 'string')
      return { readBefore: text(value.readBefore), read: ids('read'), unread: ids('unread') }
    } catch {
      return { readBefore: '', read: [], unread: [] }
    }
  }

  async function saveMarks(person, value) {
    await mkdir(join(dataDir, person), { recursive: true })
    await atomicWrite(join(dataDir, person, READ), value)
  }

  const setRead = (person, ids, value) => writing(person, () => writeRead(person, ids, value))

  async function writeRead(person, ids, value) {
    const byId = new Map((await records(person)).records.map(row => [row.id, row]))
    const current = await marks(person)
    const read = new Set(current.read)
    const unread = new Set(current.unread)
    for (const id of ids) {
      const record = byId.get(id)
      if (record === undefined) continue
      const covered = current.readBefore !== '' && record.time <= current.readBefore
      read.delete(id)
      unread.delete(id)
      if (value && !covered) read.add(id)
      if (!value && covered) unread.add(id)
    }
    await saveMarks(person, { readBefore: current.readBefore, read: [...read], unread: [...unread] })
  }

  const markAllRead = person => writing(person, () => writeAllRead(person))

  async function writeAllRead(person) {
    const all = (await records(person)).records
    if (all.length === 0) return
    const readBefore = all.reduce((latest, record) => (record.time > latest ? record.time : latest), '')
    const current = await marks(person)
    const byId = new Map(all.map(record => [record.id, record]))
    await saveMarks(person, { readBefore, read: current.read.filter(id => byId.has(id) && byId.get(id).time > readBefore), unread: [] })
  }

  async function view(people) {
    const out = []
    let bad = 0
    for (const person of people) {
      const [{ records: rows, bad: skipped }, marked] = await Promise.all([records(person), marks(person)])
      bad += skipped
      for (const record of rows) out.push({ ...record, read: isRead(marked, record) })
    }
    out.sort((a, b) => (a.time === b.time ? 0 : a.time < b.time ? 1 : -1))
    return { items: out, bad }
  }

  async function summaryLine(people, maxHours, now = Date.now()) {
    let best = null
    for (const person of people) {
      let value
      try {
        value = JSON.parse(await readFile(join(dataDir, person, SUMMARY), 'utf8'))
      } catch {
        continue
      }
      const said = words(value?.text)
      const at = isoTime(value?.at)
      if (said === '' || at === undefined || now - Date.parse(at) > maxHours * 3600 * 1000) continue
      if (best === null || at > best.at) best = { text: said, at }
    }
    return best
  }

  async function file(people, id, name) {
    if (!RECORD_ID_PATTERN.test(id) || typeof name !== 'string' || name === '' || name.includes('/') || name.includes('\\') || name.startsWith('.')) return undefined
    for (const person of people) {
      const record = (await records(person)).records.find(row => row.id === id)
      const entry = record?.files.find(row => row.name === name && row.stored)
      if (entry !== undefined) return { path: join(dataDir, person, 'files', id, name), name }
    }
    return undefined
  }

  return { persons, records, marks, setRead, markAllRead, view, summaryLine, file }
}
