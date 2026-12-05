'use strict'

// Keeps a full copy of each bot's login + settings in Postgres (DATABASE_URL), so the session
// survives crashes, restarts and redeploys on hosts with a wiped disk (Railway, Render, Heroku).
// Add a Postgres database to your Railway project and reference its DATABASE_URL in the bot service.
const fs = require('node:fs')
const path = require('node:path')
const { pack, unpack } = require('./session-backup')

const URL_ = String(process.env.DATABASE_URL || process.env.SESSION_DATABASE_URL || '').trim()
let poolPromise = null
const lastHash = new Map()

function enabled() { return Boolean(URL_) }

async function pool() {
  if (!enabled()) return null
  if (!poolPromise) {
    poolPromise = (async () => {
      const { Pool } = require('pg')
      const local = /localhost|127\.0\.0\.1|\.railway\.internal/.test(URL_)
      const p = new Pool({ connectionString: URL_, max: 2, ssl: local || process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false } })
      p.on('error', () => {})
      await p.query(`CREATE TABLE IF NOT EXISTS white_md_sessions (
        key text PRIMARY KEY, data text NOT NULL, hash text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`)
      return p
    })().catch((e) => { poolPromise = null; throw e })
  }
  return poolPromise
}

function hasCreds(dir) {
  try {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : e.name === 'creds.json' && fs.statSync(path.join(d, e.name)).size > 0)
    return fs.existsSync(dir) && walk(dir)
  } catch { return false }
}

/** Saves dir under key when it changed. Returns true when a write happened. */
async function save(key, dir) {
  const p = await pool()
  if (!p) return false
  const packed = pack(dir)
  if (!packed || lastHash.get(key) === packed.hash) return false
  await p.query(`INSERT INTO white_md_sessions (key, data, hash, updated_at) VALUES ($1,$2,$3,now())
    ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, hash = EXCLUDED.hash, updated_at = now()`, [key, packed.data, packed.hash])
  lastHash.set(key, packed.hash)
  return true
}

/** Restores key into dir when dir has no local login. */
async function restore(key, dir) {
  const p = await pool()
  if (!p || hasCreds(dir)) return false
  const { rows } = await p.query('SELECT data, hash FROM white_md_sessions WHERE key = $1', [key])
  if (!rows.length) return false
  fs.mkdirSync(dir, { recursive: true })
  unpack(rows[0].data, dir)
  lastHash.set(key, rows[0].hash)
  return true
}

/** Restores every phone-number session into sessionsDir/<phone>. */
async function restoreAll(sessionsDir) {
  const p = await pool()
  if (!p) return []
  const { rows } = await p.query("SELECT key FROM white_md_sessions WHERE key ~ '^[0-9]{7,15}$'")
  const restored = []
  for (const { key } of rows) if (await restore(key, path.join(sessionsDir, key))) restored.push(key)
  return restored
}

async function remove(key) {
  lastHash.delete(key)
  const p = await pool().catch(() => null)
  if (p) await p.query('DELETE FROM white_md_sessions WHERE key = $1', [key]).catch(() => {})
}

module.exports = { enabled, save, restore, restoreAll, remove, hasCreds }
