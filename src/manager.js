'use strict'

// Multi-session manager: runs one bot process per WhatsApp number.
// Each session gets its own data folder (auth + settings) and internal port.
require('dotenv').config()
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const express = require('express')
const crypto = require('node:crypto')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { resolvePublicPort, resolvePublicBase } = require('./lib/hosting')
const backup = require('./lib/session-backup')
const sessionDb = require('./lib/session-db')
const { managerPairingPage } = require('./lib/manager-page')
const { numberProblem } = require('./lib/pairing')

const PORT = resolvePublicPort()
const HOST = process.env.HOST || '0.0.0.0'
const ROOT = path.resolve(__dirname, '..')
const BASE_DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'))
const SESSIONS_DIR = path.join(BASE_DATA, 'sessions')
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 10)
const BASE_CHILD_PORT = Number(process.env.SESSION_BASE_PORT || 4100)
const SECRET = String(process.env.WEB_PAIR_SECRET || '').trim()
const GAME_API_PORT = Number(process.env.GAME_API_PORT || 8787)
const GAME_API_URL = `http://127.0.0.1:${GAME_API_PORT}`
const GAME_SERVICE_TOKEN = process.env.GAME_SERVICE_TOKEN || crypto.randomBytes(24).toString('hex')
const GAME_PUBLIC_BASE = resolvePublicBase(process.env, PORT)
let gameProc = null
let gameRestartTimer = null
let shuttingDown = false

fs.mkdirSync(SESSIONS_DIR, { recursive: true })

/** phone -> { phone, port, proc, startedAt, restarts } */
const sessions = new Map()

function cleanPhone(v) { return String(v || '').replace(/[^0-9]/g, '') }

function freePort() {
  const used = new Set([...sessions.values()].map((s) => s.port))
  let p = BASE_CHILD_PORT
  while (used.has(p)) p++
  return p
}

function startSession(phone) {
  const existing = sessions.get(phone)
  const port = existing?.port || freePort()
  const dataDir = path.join(SESSIONS_DIR, phone)
  fs.mkdirSync(dataDir, { recursive: true })
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_PAIRING: 'true',
    LOGIN_METHOD: '',
    PAIRING_NUMBER: '',
    WEB_PAIR_SECRET: '',
    SESSION_ID: '',
    SESSION_STORE_KEY: phone,
    // Tells the bot it is a managed session: it must use the private port above, not the panel's public port.
    WHITE_MD_CHILD: '1',
    GAME_API_URL,
    GAME_SERVICE_TOKEN,
    GAME_PUBLIC_BASE
  }
  delete env.AUTH_DIR
  delete env.SETTINGS_FILE
  const proc = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    cwd: ROOT, env, stdio: ['ignore', 'inherit', 'inherit']
  })
  const tokenFile = path.join(dataDir, '.owner-token')
  let token = existing?.token
  if (!token) { try { token = fs.readFileSync(tokenFile, 'utf8').trim() } catch {} }
  if (!token) { token = crypto.randomBytes(24).toString('hex'); fs.writeFileSync(tokenFile, token) }
  const entry = { phone, port, proc, token, startedAt: Date.now(), restarts: existing?.restarts || 0, stopping: false }
  sessions.set(phone, entry)
  proc.on('exit', (code) => {
    const cur = sessions.get(phone)
    if (!cur || cur.proc !== proc || cur.stopping) return
    // Restarts recently: back off up to 60s so a crash loop doesn't hammer WhatsApp; reset after 10 stable minutes.
    if (Date.now() - cur.startedAt > 10 * 60 * 1000) cur.restarts = 0
    cur.restarts++
    const delay = Math.min(5000 * cur.restarts, 60000)
    console.warn(`[manager] session ${phone} exited (${code}), restarting in ${delay / 1000}s`)
    setTimeout(() => { try { if (sessions.get(phone) === cur) startSession(phone) } catch (error) { console.error(`[manager] restart ${phone} failed:`, error.message) } }, delay)
  })
  return entry
}

function startGameService() {
  if (process.env.ENABLE_GAME_SERVER === 'false' || shuttingDown) return null
  const proc = spawn(process.execPath, [path.join(__dirname, 'game-service.js')], {
    cwd: ROOT,
    env: { ...process.env, GAME_API_PORT: String(GAME_API_PORT), GAME_API_HOST: '127.0.0.1', GAME_SERVICE_TOKEN, GAME_PUBLIC_BASE, DATA_DIR: BASE_DATA },
    stdio: ['ignore', 'inherit', 'inherit']
  })
  gameProc = proc
  proc.on('exit', (code) => {
    if (gameProc !== proc || shuttingDown) return
    gameProc = null
    console.warn(`[games] service exited (${code}), restarting in 5s`)
    clearTimeout(gameRestartTimer)
    gameRestartTimer = setTimeout(startGameService, 5000)
  })
  return proc
}

async function stopSession(phone) {
  const s = sessions.get(phone)
  if (!s) return
  s.stopping = true
  try { await fetch(`http://127.0.0.1:${s.port}/api/reset-session`, { method: 'POST' }) } catch {}
  try { s.proc.kill('SIGTERM') } catch {}
  sessions.delete(phone)
  void backup.deleteBackup(phone)
  void sessionDb.remove(phone)
  setTimeout(() => {
    try { s.proc.kill('SIGKILL') } catch {}
    fs.rmSync(path.join(SESSIONS_DIR, phone), { recursive: true, force: true })
  }, 3000)
}

async function childJson(s, p, init) {
  const r = await fetch(`http://127.0.0.1:${s.port}${p}`, init)
  return { status: r.status, body: await r.json().catch(() => ({})) }
}

async function waitForChild(s, ms = 60000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { const r = await childJson(s, '/api/status'); if (r.body?.ok) return true } catch {}
    await new Promise((r) => setTimeout(r, 700))
  }
  return false
}

// One bad request or bot error must never take the manager (and every linked number) down.
process.on('unhandledRejection', (error) => console.error('[manager] unhandled rejection:', error?.message || error))
process.on('uncaughtException', (error) => console.error('[manager] uncaught exception:', error?.message || error))

// Restore sessions saved on disk (survives restarts when a persistent disk is mounted).
startGameService()
;(async () => {
  // Bring back numbers saved off-server, so a redeploy from GitHub keeps them linked.
  if (sessionDb.enabled()) {
    try {
      const fromDb = await sessionDb.restoreAll(SESSIONS_DIR)
      if (fromDb.length) console.log(`[database] restored ${fromDb.length} session(s): ${fromDb.join(', ')}`)
    } catch (error) { console.error('[database] restore failed:', error.message) }
  }
  try {
    const restored = await backup.restoreAll(SESSIONS_DIR)
    if (restored.length) console.log(`[backup] restored ${restored.length} session(s): ${restored.join(', ')}`)
    else if (!backup.enabled() && !sessionDb.enabled()) console.warn('[sessions] No DATABASE_URL or volume backup set: sessions are lost when the disk is wiped. Add a Postgres database (DATABASE_URL) or a volume at DATA_DIR.')
  } catch (error) { console.error('[backup] restore failed:', error.message) }
  for (const name of fs.readdirSync(SESSIONS_DIR)) {
    const phone = cleanPhone(name)
    if (phone && phone === name && !sessions.has(phone)) startSession(phone)
  }
})()
setInterval(async () => {
  for (const s of sessions.values()) {
    try { if (await backup.backupSession(s.phone, path.join(SESSIONS_DIR, s.phone))) console.log(`[backup] saved ${s.phone}`) }
    catch (error) { console.error(`[backup] ${s.phone}:`, error.message) }
  }
}, Number(process.env.SESSION_BACKUP_INTERVAL_MS || 60000)).unref()

const app = express()
app.use(express.json({ limit: '32kb' }))
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Pair-Secret, X-Delete-Token')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

function checkSecret(req, res) {
  if (!SECRET) return true
  if (String(req.headers['x-pair-secret'] || req.body?.secret || '').trim() === SECRET) return true
  res.status(401).json({ ok: false, error: 'Wrong or missing pairing secret.' })
  return false
}

app.get('/health', (_req, res) => res.json({ ok: true, sessions: sessions.size, gameService: Boolean(gameProc) }))

async function proxyGame(req, res) {
  try {
    const controller = new AbortController()
    const connectTimeout = setTimeout(() => controller.abort(), 35000)
    let upstream
    try {
      upstream = await fetch(`${GAME_API_URL}${req.originalUrl}`, {
        headers: { 'x-game-token': GAME_SERVICE_TOKEN, ...(req.headers.range ? { range: req.headers.range } : {}) },
        signal: controller.signal
      })
    } finally {
      clearTimeout(connectTimeout)
    }
    res.status(upstream.status)
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'cache-control']) {
      const value = upstream.headers.get(name)
      if (value) res.setHeader(name, value)
    }
    if (!upstream.body) return res.end()
    await pipeline(Readable.fromWeb(upstream.body), res)
  } catch (error) {
    if (!res.headersSent) res.status(503).json({ ok: false, error: 'Game service is restarting. Try again shortly.' })
    else if (!res.writableEnded) res.end()
  }
}
// Public read-only game catalogue/download routes. SteamCMD stays internal and
// can only be reached by the owner-only WhatsApp command through the token.
app.get(['/api/games', '/api/games/:id', '/api/download/:id', '/api/progress/:id/stream'], proxyGame)

function sameToken(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''))
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y)
}

// Public list: only how many slots are used. Numbers are never shown to everyone.
app.get('/api/sessions', (_req, res) => {
  res.json({ ok: true, max: MAX_SESSIONS, count: sessions.size, requiresSecret: Boolean(SECRET), sessions: [] })
})

// Returns only the sessions whose owner tokens the caller holds (the browser that paired them).
app.post('/api/sessions/mine', async (req, res) => {
  const tokens = Array.isArray(req.body?.tokens) ? req.body.tokens.slice(0, 20).map(String) : []
  const owned = [...sessions.values()].filter((s) => tokens.some((t) => sameToken(t, s.token)))
  const list = await Promise.all(owned.map(async (s) => {
    let st = {}
    try { st = (await childJson(s, '/api/status')).body } catch {}
    return {
      phone: s.phone,
      connected: Boolean(st.connected),
      status: st.status || 'starting',
      prefix: st.prefix || null,
      plugins: st.plugins || 0,
      startedAt: s.startedAt,
      token: s.token
    }
  }))
  res.json({ ok: true, max: MAX_SESSIONS, count: sessions.size, sessions: list })
})

app.post('/api/sessions', async (req, res) => {
  if (!checkSecret(req, res)) return
  const phone = cleanPhone(req.body?.phone)
  if (numberProblem(phone)) {
    return res.status(400).json({ ok: false, error: 'Enter the full number starting with the country code (not 0), digits only. Example: 254712345678' })
  }
  if (sessions.has(phone)) {
    return res.status(409).json({ ok: false, reason: 'duplicate', error: 'This number is already paired. Tap "Delete & pair again" to remove the old session.' })
  }
  if (sessions.size >= MAX_SESSIONS) {
    return res.status(429).json({ ok: false, error: `Session limit reached (${MAX_SESSIONS}). Delete one first.` })
  }
  const s = startSession(phone)
  if (!(await waitForChild(s))) {
    await stopSession(phone)
    return res.status(503).json({ ok: false, error: 'Bot did not start in time. Try again.' })
  }
  // The socket needs a moment before it can issue a pairing code.
  for (let i = 0; i < 30; i++) {
    try {
      const r = await childJson(s, '/api/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone })
      })
      if (r.body?.ok) return res.json({ ok: true, phone, code: r.body.code, token: s.token })
      if (r.body?.reason !== 'not-ready' && r.body?.reason !== 'busy') {
        await stopSession(phone)
        return res.status(r.status || 500).json({ ok: false, error: r.body?.error || 'Pairing failed.' })
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 2500))
  }
  await stopSession(phone)
  res.status(503).json({ ok: false, error: 'WhatsApp did not return a code. Try again.' })
})

app.delete('/api/sessions/:phone', async (req, res) => {
  const phone = cleanPhone(req.params.phone)
  const s = sessions.get(phone)
  if (!s) return res.status(404).json({ ok: false, error: 'Session not found.' })
  // Owner choice: anyone who types a linked number may remove its session, from any browser.
  await stopSession(phone)
  res.json({ ok: true })
})

app.get('/api', (_req, res) => res.json({ ok: true, service: 'White MD session manager', sessions: sessions.size }))
// Built-in pairing page, so a number can be linked straight from the bot's own address.
app.get('/', (req, res) => {
  if (String(req.headers.accept || '').includes('text/html')) return res.type('html').send(managerPairingPage({ max: MAX_SESSIONS }))
  res.json({ ok: true, service: 'White MD session manager', sessions: sessions.size })
})

app.listen(PORT, HOST, () => {
  console.log(`[manager] listening on ${HOST}:${PORT}`)
  console.log('WHITE_MD_READY')
})

// A wedged child that cannot even serve its local status endpoint is replaced.
// Ordinary WhatsApp disconnects are handled inside the child and do not count.
const watchdog = setInterval(async () => {
  for (const s of sessions.values()) {
    if (s.stopping || Date.now() - s.startedAt < 120000) continue
    try {
      const response = await fetch(`http://127.0.0.1:${s.port}/api/status`, { signal: AbortSignal.timeout(6000) })
      if (!response.ok) throw new Error(`status ${response.status}`)
      s.watchdogFailures = 0
    } catch {
      s.watchdogFailures = (s.watchdogFailures || 0) + 1
      if (s.watchdogFailures >= 3) {
        console.warn(`[manager] session ${s.phone} is unresponsive; restarting it`)
        s.watchdogFailures = 0
        try { s.proc.kill('SIGTERM') } catch {}
      }
    }
  }
}, 30000)
watchdog.unref()

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    shuttingDown = true
    clearTimeout(gameRestartTimer)
    try { gameProc?.kill('SIGTERM') } catch {}
    const children = [...sessions.values()]
    for (const s of children) { s.stopping = true; try { s.proc.kill('SIGTERM') } catch {} }
    // Let each bot save its session before the container stops.
    const alive = () => children.some((s) => s.proc.exitCode === null && s.proc.signalCode === null)
    const started = Date.now()
    const wait = setInterval(() => { if (!alive() || Date.now() - started > 9000) { clearInterval(wait); process.exit(0) } }, 200)
  })
}
