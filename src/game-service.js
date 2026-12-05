'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const express = require('express')
const { loadGames } = require('./lib/game-catalog')

const jobs = new Map()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sameToken(a, b) {
  const left = Buffer.from(String(a || '')), right = Buffer.from(String(b || ''))
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right)
}

function getJob(url) {
  const id = crypto.createHash('sha1').update(url).digest('hex').slice(0, 12)
  if (!jobs.has(id)) jobs.set(id, { id, state: 'idle', received: 0, total: 0, speed: 0, startedAt: 0, clients: new Set(), lastEmit: 0 })
  return jobs.get(id)
}

function emit(job, force = false) {
  const now = Date.now()
  if (!force && now - job.lastEmit < 200) return
  job.lastEmit = now
  const payload = JSON.stringify({ id: job.id, state: job.state, received: job.received, total: job.total, speed: Math.round(job.speed), percent: job.total ? +((job.received / job.total) * 100).toFixed(2) : 0 })
  for (const res of job.clients) res.write(`data: ${payload}\n\n`)
}

function createGameApp({ publicBase, token, dataDir }) {
  const app = express()
  const games = loadGames()
  app.use(express.json({ limit: '16kb' }))
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges')
    if (!sameToken(req.headers['x-game-token'], token)) return res.status(401).json({ error: 'game service authentication required' })
    next()
  })

  const withLinks = (game) => ({ ...game, downloadUrl: `${publicBase}/api/download/${game.id}`, progressUrl: `${publicBase}/api/progress/${game.id}/stream` })
  app.get('/api/health', (_req, res) => res.json({ ok: true, games: games.length }))
  app.get('/api/games', (req, res) => {
    const query = String(req.query.q || '').toLowerCase()
    const list = games.filter((game) => !query || game.title.toLowerCase().includes(query))
    res.json({ count: list.length, games: list.map(withLinks) })
  })
  app.get('/api/games/:id', (req, res) => {
    const game = games.find((entry) => entry.id === req.params.id)
    if (!game) return res.status(404).json({ error: 'game not found' })
    res.json(withLinks(game))
  })
  app.get('/api/progress/:id/stream', (req, res) => {
    const game = games.find((entry) => entry.id === req.params.id)
    if (!game) return res.status(404).end()
    const job = getJob(game.file)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    res.write('retry: 3000\n\n')
    job.clients.add(res)
    emit(job, true)
    const ping = setInterval(() => res.write(': ping\n\n'), 15000)
    req.on('close', () => { clearInterval(ping); job.clients.delete(res) })
  })
  app.get('/api/download/:id', async (req, res) => {
    const game = games.find((entry) => entry.id === req.params.id)
    if (!game) return res.status(404).json({ error: 'game not found' })
    const job = getJob(game.file)
    let upstream
    const controller = new AbortController()
    const connectTimeout = setTimeout(() => controller.abort(), 30000)
    try {
      upstream = await fetch(game.file, { headers: req.headers.range ? { Range: req.headers.range } : {}, redirect: 'follow', signal: controller.signal })
    } catch (error) {
      return res.status(502).json({ error: `upstream unreachable: ${error.message}` })
    } finally {
      clearTimeout(connectTimeout)
    }
    if (upstream.status === 416) {
      const range = upstream.headers.get('content-range')
      if (range) res.setHeader('Content-Range', range)
      await upstream.body?.cancel().catch(() => {})
      return res.status(416).end()
    }
    if (!upstream.ok) { await upstream.body?.cancel().catch(() => {}); return res.status(502).json({ error: `upstream ${upstream.status}` }) }
    const contentRange = upstream.headers.get('content-range')
    const match = contentRange?.match(/bytes (\d+)-\d+\/(\d+)/)
    const total = match ? Number(match[2]) : Number(upstream.headers.get('content-length') || 0)
    const start = match ? Number(match[1]) : 0
    res.status(upstream.status)
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const value = upstream.headers.get(name)
      if (value) res.setHeader(name, value)
    }
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Content-Disposition', `attachment; filename="${game.id}${game.ext || '.bin'}"`)
    job.state = 'downloading'; job.total = total || game.bytes || 0; job.received = start; job.startedAt = Date.now(); emit(job, true)
    const reader = upstream.body.getReader()
    let closed = false
    res.on('close', () => { if (!res.writableEnded) { closed = true; reader.cancel().catch(() => {}) } })
    try {
      while (!closed) {
        const { done, value } = await reader.read()
        if (done) break
        job.received += value.byteLength
        job.speed = (job.received - start) / Math.max(0.001, (Date.now() - job.startedAt) / 1000)
        emit(job)
        if (!res.write(Buffer.from(value))) await new Promise((resolve) => res.once('drain', resolve))
      }
      if (!closed) { job.state = 'done'; job.speed = 0; emit(job, true); res.end() }
    } catch {
      job.state = 'error'; emit(job, true); res.end()
    }
  })
  app.post('/api/steamcmd/:appid', async (req, res) => {
    if (process.env.ENABLE_STEAMCMD !== 'true') return res.status(503).json({ error: 'SteamCMD is disabled. Install steamcmd and set ENABLE_STEAMCMD=true on Render.' })
    const appid = String(req.params.appid).replace(/\D/g, '')
    if (!appid) return res.status(400).json({ error: 'bad appid' })
    const dir = path.join(dataDir, 'game-downloads', appid)
    fs.mkdirSync(dir, { recursive: true })
    const child = spawn('steamcmd', ['+force_install_dir', dir, '+login', 'anonymous', '+app_update', appid, 'validate', '+quit'], { stdio: ['ignore', 'pipe', 'pipe'] })
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const send = (line) => res.write(`data: ${JSON.stringify({ line })}\n\n`)
    child.stdout.on('data', (data) => data.toString().split(/\r?\n/).filter(Boolean).forEach(send))
    child.stderr.on('data', (data) => send(data.toString().trim()))
    child.on('error', (error) => { send(`SteamCMD could not start: ${error.message}`); res.end() })
    child.on('close', (code) => { send(`__exit__ ${code}`); res.end() })
    req.on('close', () => { if (!res.writableEnded) child.kill('SIGTERM') })
    setTimeout(() => { if (!res.writableEnded) { child.kill('SIGTERM'); send('__timeout__'); res.end() } }, Number(process.env.STEAMCMD_TIMEOUT_MS || 900000)).unref()
    await sleep(0)
  })
  return app
}

if (require.main === module) {
  const port = Number(process.env.GAME_API_PORT || 8787)
  const host = process.env.GAME_API_HOST || '127.0.0.1'
  const publicBase = String(process.env.GAME_PUBLIC_BASE || `http://localhost:${port}`).replace(/\/$/, '')
  const token = process.env.GAME_SERVICE_TOKEN || 'local-development-token'
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'))
  createGameApp({ publicBase, token, dataDir }).listen(port, host, () => console.log(`[games] listening on ${host}:${port}`))
}

module.exports = { createGameApp, getJob, sameToken }
