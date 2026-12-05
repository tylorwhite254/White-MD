'use strict'

const { isOwner } = require('../lib/owner')

async function request(pathname, options = {}) {
  const base = String(process.env.GAME_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, '')
  return fetch(`${base}${pathname}`, {
    ...options,
    headers: { 'x-game-token': process.env.GAME_SERVICE_TOKEN || 'local-development-token', ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(options.timeout || 20000)
  })
}

module.exports = {
  command: ['games', 'game', 'gameprogress', 'steamcmd'],
  category: 'download',
  description: 'legal game catalogue, resumable downloads, progress and owner-only SteamCMD',

  async execute({ socket, jid, message, args, command, config, prefix }) {
    const reply = (text) => socket.sendMessage(jid, { text }, { quoted: message })
    if (command === 'steamcmd' && !isOwner(message, jid, config?.ownerNumber)) return reply('Only the White MD owner can run SteamCMD.')
    try {
      if (command === 'games') {
        const response = await request(`/api/games?q=${encodeURIComponent(args.join(' '))}`)
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
        if (!data.games?.length) return reply('No games matched. The default catalogue contains SuperTuxKart; the owner can add legal downloads with GAMES_CATALOG_FILE.')
        return reply(`*White MD Games*\n\n${data.games.map((game) => `• *${game.title}*\n  ${prefix}game ${game.id}`).join('\n\n')}`)
      }
      if (command === 'game') {
        const id = String(args[0] || '').toLowerCase()
        if (!id) return reply(`Usage: ${prefix}game supertuxkart`)
        const response = await request(`/api/games/${encodeURIComponent(id)}`)
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
        return reply(`*${data.title}*\nPlatform: ${data.platform || 'Unknown'}\nSize: ${(Number(data.bytes || 0) / 1e9).toFixed(2)} GB\n\nDownload: ${data.downloadUrl}${data.store ? `\nOfficial page: ${data.store}` : ''}`)
      }
      if (command === 'gameprogress') {
        const id = String(args[0] || '').toLowerCase()
        if (!id) return reply(`Usage: ${prefix}gameprogress supertuxkart`)
        const response = await request(`/api/progress/${encodeURIComponent(id)}/stream`, { timeout: 8000 })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const reader = response.body.getReader()
        const first = await reader.read()
        await reader.cancel().catch(() => {})
        const text = new TextDecoder().decode(first.value || new Uint8Array())
        const line = text.split('\n').find((row) => row.startsWith('data: '))
        if (!line) throw new Error('No progress update received')
        const data = JSON.parse(line.slice(6))
        return reply(`*Game download ${id}*\nState: ${data.state}\nProgress: ${data.percent}%\nReceived: ${data.received} / ${data.total || '?'} bytes\nSpeed: ${data.speed} bytes/s`)
      }
      const appid = String(args[0] || '').replace(/\D/g, '')
      if (!appid) return reply(`Usage: ${prefix}steamcmd <numeric appid>\nSteamCMD must be installed and ENABLE_STEAMCMD=true on the host.`)
      await reply(`SteamCMD started for app ${appid}. This can take several minutes.`)
      const response = await request(`/api/steamcmd/${appid}`, { method: 'POST', timeout: Number(process.env.STEAMCMD_TIMEOUT_MS || 900000) + 10000 })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || `HTTP ${response.status}`)
      }
      const output = await response.text()
      const lines = [...output.matchAll(/data: (.*)/g)].map((match) => { try { return JSON.parse(match[1]).line } catch { return '' } }).filter(Boolean)
      return reply(`*SteamCMD ${appid} finished*\n${lines.slice(-18).join('\n').slice(-3500) || 'No output.'}`)
    } catch (error) {
      return reply(`Game service error: ${error.message}\nThe bot is still running; try again after the game service restarts.`)
    }
  }
}
