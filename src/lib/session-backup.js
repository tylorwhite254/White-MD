'use strict'

// Off-server copy of each number's login so sessions survive redeploys (GitHub updates wipe the disk).
// Saves to the TylorWhite site's private backup store; needs SESSION_BACKUP_SECRET in the environment.
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')

const URL_ = process.env.SESSION_BACKUP_URL || 'https://chat-number-switchboard.lovable.app/api/public/session-backups'
const SECRET = String(process.env.SESSION_BACKUP_SECRET || '').trim()
const SKIP_DIRS = new Set(['game-downloads', 'custom-plugins-tmp', 'tmp', 'downloads', 'cache', 'sessions'])
const MAX_FILE = 2 * 1024 * 1024
const lastHash = new Map()

function enabled() { return Boolean(SECRET && URL_) }
const headers = () => ({ 'content-type': 'application/json', 'x-backup-secret': SECRET })

function collect(dir, base = dir, out = {}) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) collect(full, base, out); continue }
    if (!entry.isFile()) continue
    const stat = fs.statSync(full)
    if (stat.size > MAX_FILE) continue
    out[path.relative(base, full).split(path.sep).join('/')] = fs.readFileSync(full).toString('base64')
  }
  return out
}

function pack(dir) {
  const files = collect(dir)
  if (!Object.keys(files).some((f) => f.endsWith('creds.json'))) return null // not linked yet
  const json = JSON.stringify(files)
  return { data: zlib.gzipSync(json).toString('base64'), hash: crypto.createHash('sha1').update(json).digest('hex') }
}

function unpack(data, dir) {
  const files = JSON.parse(zlib.gunzipSync(Buffer.from(data, 'base64')).toString('utf8'))
  for (const [rel, b64] of Object.entries(files)) {
    const target = path.resolve(dir, rel)
    if (!target.startsWith(path.resolve(dir) + path.sep)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, Buffer.from(b64, 'base64'))
  }
}

async function backupSession(phone, dir) {
  if (!enabled()) return false
  const packed = pack(dir)
  if (!packed || lastHash.get(phone) === packed.hash) return false
  const r = await fetch(URL_, { method: 'PUT', headers: headers(), body: JSON.stringify({ phone, data: packed.data }), signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error(`backup HTTP ${r.status}`)
  lastHash.set(phone, packed.hash)
  return true
}

/** Restores every saved number into sessionsDir; existing local folders with creds are kept. */
async function restoreAll(sessionsDir) {
  if (!enabled()) return []
  const r = await fetch(URL_, { headers: headers(), signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error(`restore HTTP ${r.status}`)
  const { backups = [] } = await r.json()
  const restored = []
  for (const b of backups) {
    if (!/^\d{7,15}$/.test(b.phone)) continue
    const dir = path.join(sessionsDir, b.phone)
    const hasLocal = fs.existsSync(dir) && Object.keys(collect(dir)).some((f) => f.endsWith('creds.json'))
    if (!hasLocal) { fs.mkdirSync(dir, { recursive: true }); unpack(b.data, dir); restored.push(b.phone) }
  }
  return restored
}

async function deleteBackup(phone) {
  lastHash.delete(phone)
  if (!enabled()) return
  await fetch(`${URL_}?phone=${encodeURIComponent(phone)}`, { method: 'DELETE', headers: headers(), signal: AbortSignal.timeout(15000) }).catch(() => {})
}

module.exports = { enabled, backupSession, restoreAll, deleteBackup, pack, unpack }
