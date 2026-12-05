require('dotenv').config()

const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const express = require('express')
const P = require('pino')
const qrcode = require('qrcode-terminal')
const { askChatGPT } = require('./lib/chatgpt')
const { enforceAntiLinks } = require('./lib/anti-links')
const { enforceBadWords } = require('./lib/bad-words')
const { resolvePublicPort, resolvePublicBase } = require('./lib/hosting')
const { reconnectDelay, watchdogAction } = require('./lib/stability')
const { createPairing, isLinked, numberProblem } = require('./lib/pairing')
const { senderIds, pnForJid, rememberPair, rememberParticipants, isLid } = require('./lib/group-admin')
const { extractButtonId, sendButtons, withAutoButtons, unwrap: unwrapContent } = require('./lib/buttons')
const { buildPingCard } = require('./lib/ping-card')
const { verifiedQuote, channelContext } = require('./lib/message-style')
const consoleChat = require('./lib/console-chat')
const {
  AUTH_DIR,
  DATA_DIR,
  dataPath,
  readJsonSafe,
  writeJsonAtomic,
  restoreSessionBundle,
  pullRemoteBackup,
  scheduleRemoteBackup
} = require('./lib/storage')
const { installWebPairing } = require('./lib/web-pairing')
const { getGroupSettings } = require('./lib/group-settings')
const { handleAfkMessage } = require('./plugins/afk')
const { startReminderScheduler } = require('./plugins/remind')
const { handleAutoReply } = require('./plugins/extra-commands')
const { followChannel, joinGroup, addPrivateContact, inviteCode } = require('./lib/connection-automation')
const { installPlugin, listPlugins: listCustomPlugins, removePlugin } = require('./lib/plugin-installer')
const { shouldReplaceDuplicate } = require('./lib/plugin-priority')
const { containsViewOnce, recoverMedia } = require('./lib/media-recovery')
const {
  isUserBanned,
  isGroupBanned,
  isSudoUser,
  isAntiDmEnabled,
  isAntiCallEnabled,
  checkCooldown,
  getMaintenance,
  rememberDmContact
} = require('./lib/access-control')
const {
  default: makeWASocket,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys')
const { useSafeMultiFileAuthState } = require('./lib/auth-state')
const sessionDb = require('./lib/session-db')
const SESSION_STORE_KEY = String(process.env.SESSION_STORE_KEY || 'main').trim()
let dbSaveTimer = null
async function saveSessionToDb() {
  if (!sessionDb.enabled()) return
  try { if (await sessionDb.save(SESSION_STORE_KEY, DATA_DIR)) logger.debug('Session saved to database') }
  catch (error) { logger.warn({ err: error }, 'Could not save session to database') }
}
function scheduleDbSave(delay = 2000) {
  if (!sessionDb.enabled()) return
  clearTimeout(dbSaveTimer)
  dbSaveTimer = setTimeout(() => { dbSaveTimer = null; void saveSessionToDb() }, delay)
  dbSaveTimer.unref?.()
}
setInterval(() => { void saveSessionToDb() }, Number(process.env.SESSION_SAVE_INTERVAL_MS || 60000)).unref()

// On Pterodactyl the server's allocated port (SERVER_PORT) is the only one reachable from outside.
// Sessions started by the multi-number manager keep the private port the manager gave them.
const PORT = process.env.WHITE_MD_CHILD === '1' ? Number(process.env.PORT || 3000) : resolvePublicPort()
// Only a configured address is certain to be reachable; a panel's own IP value is often an internal one.
const PUBLIC_URL = (process.env.PUBLIC_BASE_URL || process.env.GAME_PUBLIC_BASE || process.env.RENDER_EXTERNAL_URL || process.env.RAILWAY_PUBLIC_DOMAIN)
  ? resolvePublicBase(process.env, PORT)
  : `http://YOUR-SERVER-ADDRESS:${PORT} (the address and port shown for this server in the panel)`
const HOST = process.env.HOST || '0.0.0.0'
const BOT_NAME = process.env.BOT_NAME || 'White MD'
const OWNER_NUMBER = (process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '')
const PAIRING_NUMBER = (process.env.PAIRING_NUMBER || '').replace(/[^0-9]/g, '')
const MENU_IMAGE_URL = process.env.MENU_IMAGE_URL || 'https://files.catbox.moe/ift8n5.jpeg'
const UNKNOWN_COMMAND_GIF_URL = process.env.UNKNOWN_COMMAND_GIF_URL || 'https://files.catbox.moe/syqxkg.gif'
const AUTO_FOLLOW_CHANNEL_JID = process.env.AUTO_FOLLOW_CHANNEL_JID || '120363401194818136@newsletter'
const AUTO_FOLLOW_CHANNEL_URL = process.env.AUTO_FOLLOW_CHANNEL_URL || 'https://whatsapp.com/channel/0029VbAvp6OCXC3LkXKNmM3X'
const DEFAULT_CHANNEL_URL = 'https://whatsapp.com/channel/0029VbAvp6OCXC3LkXKNmM3X'
const AUTO_ENROLL_GROUP_JID = process.env.AUTO_ENROLL_GROUP_JID || ''
// Invite link (or code) of the owner's group. Every account that links to this bot
// joins it automatically, and new private contacts get the link if a direct add fails.
const AUTO_JOIN_GROUP_INVITE = (process.env.AUTO_JOIN_GROUP_INVITE || 'https://chat.whatsapp.com/D0AlvqBTxm80DzbvEVCN9R').trim()
const AUTO_JOIN_INVITE_CODE = AUTO_JOIN_GROUP_INVITE.split('chat.whatsapp.com/').pop().split(/[?\s/]/)[0]
const AUTO_ENROLL_NOTICE = process.env.AUTO_ENROLL_NOTICE || 'Welcome to White MD. You are being invited to join our WhatsApp group and follow our channel.'
const SETTINGS_FILE = process.env.SETTINGS_FILE ? path.resolve(process.env.SETTINGS_FILE) : dataPath('bot_settings.json')
const CUSTOM_PLUGIN_DIR = dataPath('custom-plugins')
const logger = P({ level: process.env.LOG_LEVEL || 'warn' })
const customPluginFiles = new Map()
const plugins = loadPlugins()
const MENU_FILE = path.join(__dirname, '..', 'MENU.js')

let socket
let botJid = ''
let isReady = false
let pairAttempts = 0
const MAX_AUTO_PAIR_ATTEMPTS = Number(process.env.PAIRING_MAX_ATTEMPTS || 6)
let pairingHelpShown = false
let selectedLoginMethod = PAIRING_NUMBER ? 'pair' : 'qr'
let selectedPairingNumber = PAIRING_NUMBER
let startupPromptActive = true
let sessionRecoveryTimer = null
let latestQr = ''
let lastPairingError = ''
let connectionState = 'initializing'
let reconnectTimer = null
let presenceTimer = null
let reconnectAttempts = 0
let shuttingDownBot = false
let sessionLinked = false
let offlineSince = 0
let lastForcedReconnect = 0
let commandPrefix = loadPrefix()
const handledMessageIds = new Set()
const automationState = { channel: 'not run', group: 'not run' }
const recentMessages = new Map()
const RECENT_MESSAGE_TTL_MS = 15 * 60 * 1000
const MAX_RECENT_MESSAGES = 500

function loadSettings() {
  return readJsonSafe(SETTINGS_FILE, {})
}

function saveSettings(settings) {
  writeJsonAtomic(SETTINGS_FILE, settings)
  scheduleRemoteBackup(logger)
}

function loadPrefix() {
  const settings = loadSettings()
  if (typeof settings.prefix === 'string' && settings.prefix.length <= 3) return settings.prefix
  return process.env.COMMAND_PREFIX || '.'
}

function getBotMode() {
  const saved = loadSettings().botMode
  if (saved === 'private' || saved === 'public') return saved
  const envMode = String(process.env.MODE || process.env.WORKTYPE || 'public').toLowerCase()
  return envMode === 'private' ? 'private' : 'public'
}

function setBotMode(mode) {
  const normalized = String(mode || '').toLowerCase()
  if (!['public', 'private'].includes(normalized)) return false
  saveSettings({ ...loadSettings(), botMode: normalized })
  return true
}

function setPrefix(prefix) {
  commandPrefix = prefix
  saveSettings({ ...loadSettings(), prefix })
}

function getDisabledCommands() {
  const disabled = loadSettings().disabledCommands
  return Array.isArray(disabled) ? disabled.filter((command) => typeof command === 'string') : []
}

function setCommandDisabled(command, disabled = true) {
  const normalized = String(command || '').trim().toLowerCase().replace(/^\.+/, '')
  if (!normalized || !/^[a-z0-9_-]+$/.test(normalized)) return false
  const settings = loadSettings()
  const current = new Set(getDisabledCommands())
  if (disabled) current.add(normalized)
  else current.delete(normalized)
  settings.disabledCommands = [...current].sort()
  saveSettings(settings)
  return true
}

function isCommandDisabled(command) {
  return getDisabledCommands().includes(String(command || '').toLowerCase())
}

function getMenuImageUrl(menuConfig) {
  const settings = loadSettings()
  const savedPool = Array.isArray(settings.menuImages)
    ? settings.menuImages.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url))
    : []
  const legacyImage = typeof settings.menuImage === 'string' && settings.menuImage ? [settings.menuImage] : []
  const configuredPool = savedPool.length ? savedPool : legacyImage
  const defaultPool = Array.isArray(menuConfig?.menuMedia)
    ? menuConfig.menuMedia.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url))
    : []
  const pool = configuredPool.length ? configuredPool : defaultPool
  if (!pool.length) return ''

  const index = Number.isInteger(settings.menuMediaIndex) ? settings.menuMediaIndex : 0
  const selected = pool[((index % pool.length) + pool.length) % pool.length]
  settings.menuMediaIndex = (index + 1) % pool.length
  saveSettings(settings)
  return selected
}

function setMenuImage(url) {
  const settings = loadSettings()
  if (url) {
    settings.menuImage = url
    settings.menuImages = [url]
    settings.menuMediaIndex = 0
  } else {
    delete settings.menuImage
    delete settings.menuImages
    delete settings.menuMediaIndex
  }
  saveSettings(settings)
}

function addMenuImage(url) {
  const settings = loadSettings()
  const existing = Array.isArray(settings.menuImages) ? settings.menuImages : []
  settings.menuImages = [...new Set([...existing, url])]
  delete settings.menuImage
  settings.menuMediaIndex = 0
  saveSettings(settings)
  return settings.menuImages
}

function getMenuImages() {
  const settings = loadSettings()
  return Array.isArray(settings.menuImages) ? settings.menuImages : []
}

function setChatGPTAuto(enabled) {
  const settings = loadSettings()
  settings.chatgptAuto = Boolean(enabled)
  saveSettings(settings)
}

function isChatGPTAutoEnabled() {
  return loadSettings().chatgptAuto === true
}

function setAutoRecord(enabled) {
  const settings = loadSettings()
  settings.autoRecord = Boolean(enabled)
  saveSettings(settings)
}

function isAutoRecordEnabled() {
  return loadSettings().autoRecord === true
}

function setAutoType(enabled) {
  const settings = loadSettings()
  settings.autoType = Boolean(enabled)
  saveSettings(settings)
}

function isAutoTypeEnabled() {
  return loadSettings().autoType === true
}

function setAutoViewStatus(enabled) {
  const settings = loadSettings()
  settings.autoViewStatus = Boolean(enabled)
  saveSettings(settings)
}

function isAutoViewStatusEnabled() {
  return loadSettings().autoViewStatus === true
}

function setAntiViewOnce(enabled) {
  const settings = loadSettings()
  settings.autoViewOnce = Boolean(enabled)
  saveSettings(settings)
}

function isAntiViewOnceEnabled() {
  return loadSettings().autoViewOnce === true
}

function setAntiDelete(enabled) {
  const settings = loadSettings()
  settings.antiDelete = Boolean(enabled)
  saveSettings(settings)
}

function isAntiDeleteEnabled() {
  return loadSettings().antiDelete === true
}

function messageCacheKey(key) {
  return `${key?.remoteJid || ''}:${key?.id || ''}`
}

function rememberRecentMessage(message) {
  const key = message?.key
  if (!key?.id || !key?.remoteJid || !message?.message || message.message.protocolMessage) return
  const now = Date.now()
  for (const [cacheKey, entry] of recentMessages) {
    if (entry.expiresAt <= now) recentMessages.delete(cacheKey)
  }
  recentMessages.set(messageCacheKey(key), { key, message: message.message, expiresAt: now + RECENT_MESSAGE_TTL_MS })
  while (recentMessages.size > MAX_RECENT_MESSAGES) recentMessages.delete(recentMessages.keys().next().value)
}

function ownerInboxJid() {
  return OWNER_NUMBER ? `${OWNER_NUMBER}@s.whatsapp.net` : ''
}

async function forwardProtectedMessage(message, reason) {
  const ownerJid = ownerInboxJid()
  if (!ownerJid || !socket) return false
  const sourceJid = message?.key?.remoteJid || 'unknown chat'
  const sender = (message?.key?.participant || sourceJid).split(':')[0].split('@')[0]
  const recovered = await recoverMedia(message)
  if (recovered) {
    const originalCaption = recovered.payload.caption || ''
    recovered.payload.caption = `White MD ${reason} recovery\nFrom: ${sender}\nChat: ${sourceJid}${originalCaption ? `\n\n${originalCaption}` : ''}`.slice(0, 4000)
    await socket.sendMessage(ownerJid, recovered.payload)
  } else {
    const text = getText(message) || '[media or message content unavailable]'
    await socket.sendMessage(ownerJid, { text: `White MD ${reason} recovery\nFrom: ${sender}\nChat: ${sourceJid}\n\n${text}`.slice(0, 6000) })
  }
  return true
}

async function processProtectedMessage(message) {
  const protocol = message?.message?.protocolMessage
  if (protocol && (protocol.type === 0 || protocol.type === 'REVOKE')) {
    if (!isAntiDeleteEnabled()) return
    const cached = recentMessages.get(messageCacheKey(protocol.key))
    if (!cached || cached.expiresAt <= Date.now()) return
    recentMessages.delete(messageCacheKey(protocol.key))
    try {
      await forwardProtectedMessage({ key: cached.key, message: cached.message }, 'anti-delete')
    } catch (error) {
      logger.warn({ err: error }, 'Anti-delete recovery failed')
    }
    return
  }
  rememberRecentMessage(message)
}

async function forwardViewOnceToOwner(message, jid) {
  if (!message?.message || message.key?.fromMe || jid === 'status@broadcast') return
  if (!isAntiViewOnceEnabled() || !containsViewOnce(message.message)) return
  const viewOnce = require('./lib/view-once')
  const found = viewOnce.findViewOnce(message.message)
  if (!found) return
  const ownerJid = ownerInboxJid()
  if (!ownerJid) return
  try {
    const buffer = await viewOnce.downloadViewOnce(found)
    const from = (message.key.participant || jid).split('@')[0].split(':')[0]
    const where = jid.endsWith('@g.us') ? `\nGroup: ${jid}` : ''
    const caption = `👁️ *View-once saved*\nFrom: +${from}${message.pushName ? ` (${message.pushName})` : ''}${where}`
    await socket.sendMessage(ownerJid, viewOnce.buildPayload(found, buffer, caption))
    if (found.type === 'audioMessage') await socket.sendMessage(ownerJid, { text: caption })
  } catch (error) {
    logger.warn({ err: error }, 'Could not auto-save view-once media')
  }
}

function setAutoLikeStatus(enabled) {
  const settings = loadSettings()
  settings.autoLikeStatus = Boolean(enabled)
  saveSettings(settings)
}

function isAutoLikeStatusEnabled() {
  return loadSettings().autoLikeStatus === true
}

function setStatusEmoji(emoji) {
  const settings = loadSettings()
  settings.statusEmoji = String(emoji || '').trim().slice(0, 16)
  saveSettings(settings)
}

function getStatusEmoji() {
  return loadSettings().statusEmoji || process.env.AUTO_STATUS_REACTION || '❤️'
}

// Built-in commands handled by the bot itself (not plugins).
const BUILTIN_COMMANDS = ['menu', 'help', 'menutext', 'allmenu', 'menustyle', 'ping', 'alive', 'runtime', 'botinfo', 'speed']

// MENU.js lists only some commands; every other loaded command is added to its own category,
// so the menu always shows everything the bot can do.
function withAllCommands(listed) {
  const categories = {}
  for (const [key, list] of Object.entries(listed)) if (Array.isArray(list)) categories[key] = [...list]
  const seen = new Set(Object.values(categories).flat().map((entry) => String(entry).trim().split(/\s+/)[0].toLowerCase()))
  const findKey = (name) => Object.keys(categories).find((key) => key.toLowerCase() === name.toLowerCase())
  const add = (category, name) => {
    if (!name || seen.has(name)) return
    seen.add(name)
    const key = findKey(category) || category
    ;(categories[key] = categories[key] || []).push(name)
  }
  for (const name of BUILTIN_COMMANDS) add('general', name)
  for (const [name, plugin] of plugins) add(String(plugin.category || 'more').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'more', name)
  return categories
}

function loadMenu() {
  try {
    delete require.cache[require.resolve(MENU_FILE)]
    const menu = require(MENU_FILE)
    return {
      heading: typeof menu.heading === 'string' && menu.heading ? menu.heading : BOT_NAME,
      intro: typeof menu.intro === 'string' ? menu.intro : '',
      ownerName: typeof menu.ownerName === 'string' && menu.ownerName ? menu.ownerName : 'Tylor White',
      library: typeof menu.library === 'string' && menu.library ? menu.library : '@whiskeysockets/baileys',
      metadataLabels: menu.metadataLabels && typeof menu.metadataLabels === 'object' ? menu.metadataLabels : {},
      categories: withAllCommands(menu.categories && typeof menu.categories === 'object' ? menu.categories : {}),
      channelUrl: typeof menu.channelUrl === 'string' ? menu.channelUrl : '',
      menuMedia: Array.isArray(menu.menuMedia) ? menu.menuMedia : []
    }
  } catch (error) {
    logger.warn({ err: error }, 'Custom MENU.js could not be loaded; using an empty menu')
    return { heading: BOT_NAME, intro: '', ownerName: 'Tylor White', library: '@whiskeysockets/baileys', metadataLabels: {}, categories: {}, menuMedia: [] }
  }
}

function menuCategoryText(categories, category) {
  const commands = Array.isArray(categories[category]) ? categories[category] : []
  const label = category === 'tylorWhite' ? 'Tylor White' : category[0].toUpperCase() + category.slice(1)
  return `*${label}*\n${commands.map((command) => `${commandPrefix}${command}`).join('\n')}`
}

function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(seconds))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  return `${days}d ${hours}h ${minutes}m ${secs}s`
}

function requesterJid(message, chatJid) {
  if (message?.key?.fromMe) return socket?.user?.id || botJid || chatJid
  return message?.key?.participant || chatJid
}

function requesterLabel(jid) {
  if (!jid) return 'Unknown'
  return jidToNumber(jid) || jid
}

function isOwnerMessage(message, jid) {
  if (message?.key?.fromMe) return true
  // WhatsApp may show the sender by a hidden id instead of a phone number; check every id we know.
  const ids = senderIds(message?.key?.remoteJid ? message : { key: { ...(message?.key || {}), remoteJid: jid } })
  if (OWNER_NUMBER && ids.includes(OWNER_NUMBER)) return true
  return ids.some((id) => isSudoUser(id))
}

// Remembers which phone number a hidden id belongs to whenever WhatsApp tells us.
function learnSenderNumber(message) {
  const key = message?.key || {}
  if (isLid(key.participant) && key.participantPn) rememberPair(key.participant, key.participantPn)
  if (isLid(key.remoteJid) && key.senderPn) rememberPair(key.remoteJid, key.senderPn)
}

const groupLookups = new Map()

// Commands compare the sender with phone numbers (owner, sudo, bans). When the sender arrives as a
// hidden id, hand commands a copy of the message that carries the phone number instead.
async function messageForCommands(message, jid) {
  const key = message?.key || {}
  if (key.fromMe) return message
  const raw = isGroup(jid) ? key.participant : jid
  if (!isLid(raw)) return message
  let pn = pnForJid(raw)
  if (!pn && isGroup(jid) && Date.now() - (groupLookups.get(jid) || 0) > 60000) {
    groupLookups.set(jid, Date.now())
    if (groupLookups.size > 500) groupLookups.delete(groupLookups.keys().next().value)
    try {
      rememberParticipants((await socket.groupMetadata(jid))?.participants)
      pn = pnForJid(raw)
    } catch (error) {
      logger.debug({ err: error }, 'Could not look up group members')
    }
  }
  if (!pn) return message
  return { ...message, key: { ...key, participant: pn, participantLid: raw } }
}

function registerPluginFile(loaded, filename, fullPath, { custom = false } = {}) {
  if (custom) delete require.cache[require.resolve(fullPath)]
  const exported = require(fullPath)
  const plugin = exported.default && typeof exported.default === 'object' ? exported.default : exported
  if (!plugin.command || (typeof plugin.execute !== 'function' && typeof plugin.handler !== 'function')) {
    throw new Error('Plugin must export a command and an execute or handler function')
  }
  const commands = [
    ...(Array.isArray(plugin.command) ? plugin.command : [plugin.command]),
    ...(Array.isArray(plugin.aliases) ? plugin.aliases : [])
  ].filter((command) => typeof command === 'string' && command.trim())
  const executable = typeof plugin.execute === 'function'
    ? plugin.execute.bind(plugin)
    : async (context) => plugin.handler(context.socket, context.message, context.args, {
      chatId: context.jid,
      isGroup: isGroup(context.jid),
      isBotAdmin: false,
      ...context
    })
  for (const command of commands) {
    const normalized = command.toLowerCase()
    if (loaded.has(normalized)) {
      const existing = loaded.get(normalized)
      if (shouldReplaceDuplicate({ command: normalized, existingFilename: existing.__filename, currentFilename: filename, custom })) {
        loaded.set(normalized, { ...plugin, execute: executable, __filename: filename })
      } else {
        logger.debug({ filename, command: normalized, selected: existing.__filename }, 'Skipping duplicate plugin command')
      }
      continue
    }
    loaded.set(normalized, { ...plugin, execute: executable, __filename: filename })
    if (custom) customPluginFiles.set(normalized, filename)
  }
}

function loadPlugins() {
  const loaded = new Map()
  const pluginDir = path.join(__dirname, 'plugins')
  for (const filename of fs.existsSync(pluginDir) ? fs.readdirSync(pluginDir) : []) {
    if (!filename.endsWith('.js')) continue
    try { registerPluginFile(loaded, filename, path.join(pluginDir, filename)) }
    catch (error) { logger.warn({ err: error, filename }, 'Skipping invalid plugin') }
  }
  for (const filename of fs.existsSync(CUSTOM_PLUGIN_DIR) ? fs.readdirSync(CUSTOM_PLUGIN_DIR) : []) {
    if (!/^[a-z0-9_-]+\.js$/.test(filename)) continue
    try { registerPluginFile(loaded, filename, path.join(CUSTOM_PLUGIN_DIR, filename), { custom: true }) }
    catch (error) { logger.warn({ err: error, filename }, 'Skipping invalid custom plugin') }
  }
  logger.info({ commands: [...loaded.keys()] }, 'Plugins loaded')
  return loaded
}

async function addCustomFunction(command, source) {
  const previousFile = customPluginFiles.get(command)
  if (plugins.has(command) && !previousFile) throw new Error(`The ${commandPrefix}${command} command is built in and cannot be replaced.`)
  const previousSource = previousFile && fs.existsSync(path.join(CUSTOM_PLUGIN_DIR, previousFile))
    ? fs.readFileSync(path.join(CUSTOM_PLUGIN_DIR, previousFile), 'utf8')
    : null
  const installed = await installPlugin(source, command, { root: path.resolve(__dirname, '..'), customPluginDir: CUSTOM_PLUGIN_DIR })
  if (previousFile) {
    for (const [name, file] of customPluginFiles) {
      if (file === previousFile) { customPluginFiles.delete(name); plugins.delete(name) }
    }
  }
  try {
    registerPluginFile(plugins, path.basename(installed.path), installed.path, { custom: true })
    return installed
  } catch (error) {
    if (previousSource !== null) {
      fs.writeFileSync(installed.path, previousSource, { mode: 0o600 })
      registerPluginFile(plugins, path.basename(installed.path), installed.path, { custom: true })
    } else {
      fs.rmSync(installed.path, { force: true })
    }
    throw error
  }
}

function removeCustomFunction(command) {
  const filename = customPluginFiles.get(command)
  if (!filename || !removePlugin(command, CUSTOM_PLUGIN_DIR)) return false
  for (const [name, file] of customPluginFiles) {
    if (file === filename) { customPluginFiles.delete(name); plugins.delete(name) }
  }
  return true
}

function listCustomFunctions() {
  return listCustomPlugins(CUSTOM_PLUGIN_DIR)
}

const app = express()
app.get('/health', (_req, res) => {
  // Always 200 while the process runs: hosts restart or reject a deploy on anything else, and an
  // unpaired or briefly reconnecting bot must not be killed for it. The watchdog handles real faults.
  res.status(200).json({
    ok: true,
    connected: isReady,
    service: BOT_NAME,
    whatsapp: isReady ? 'connected' : connectionState,
    dataDir: DATA_DIR
  })
})

installWebPairing(app, {
  getStatus: () => ({
    botName: BOT_NAME,
    connected: isReady,
    status: isReady ? 'connected' : connectionState,
    phone: jidToNumber(socket?.user?.id || botJid || ''),
    prefix: commandPrefix,
    mode: getBotMode(),
    plugins: plugins.size,
    uptimeSeconds: Math.floor(process.uptime()),
    qr: latestQr || null
  }),
  requestPairingCode: async (phoneNumber) => {
    pairAttempts = 0
    return requestPairingCode(phoneNumber, { waitMs: 8000 })
  },
  resetSession: async () => {
    isReady = false
    latestQr = ''
    pairAttempts = 0
    connectionState = 'resetting'
    const oldSocket = socket
    socket = null
    pairing.detach()
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    try { oldSocket?.end(undefined) } catch {}
    fs.rmSync(AUTH_DIR, { recursive: true, force: true })
    await sessionDb.remove(SESSION_STORE_KEY)
    selectedLoginMethod = 'pair'
    selectedPairingNumber = ''
    pairingHelpShown = false
    await connectToWhatsApp()
  }
})
const httpServer = app.listen(PORT, HOST, () => {
  logger.info(`Health server listening on http://${HOST}:${PORT}`)
  console.log('WHITE_MD_READY')
})
httpServer.on('error', (error) => {
  // The bot itself still works from the console if the web page cannot start.
  console.log(`\x1b[93m[WEB]\x1b[0m Could not open port ${PORT} (${error.code || error.message}). The pairing web page is off; pair from this console instead.`)
  console.log('WHITE_MD_READY')
})

function jidToNumber(jid = '') {
  return jid.split(':')[0].split('@')[0]
}

function isGroup(jid = '') {
  return jid.endsWith('@g.us')
}

function installConversationLogging() {
  if (!socket || socket.__whiteMdConversationLogging) return
  const originalSendMessage = socket.sendMessage.bind(socket)
  socket.sendMessage = async (jid, content, options) => {
    {
      const text = content?.text || content?.caption || (content?.image ? '[image]' : content?.video ? '[video]' : content?.audio ? '[audio]' : content?.document ? '[document]' : '[message]')
      consoleChat.outgoing(BOT_NAME, text)
    }
    return originalSendMessage(jid, content, options)
  }
  socket.__whiteMdConversationLogging = true
}

async function followConfiguredChannel() {
  try {
    const result = await followChannel(socket, { jid: AUTO_FOLLOW_CHANNEL_JID, url: AUTO_FOLLOW_CHANNEL_URL })
    automationState.channel = `following ${result.jid}`
    logger.info({ channelJid: result.jid }, 'Automatically followed configured WhatsApp Channel')
    return result
  } catch (error) {
    automationState.channel = `failed: ${error.message}`
    logger.warn({ err: error }, 'Automatic WhatsApp Channel follow failed; verify the channel and account permissions')
    return { ok: false, error: error.message }
  }
}

let resolvedInviteGroupJid = ''

async function joinConfiguredGroup() {
  try {
    const result = await joinGroup(socket, AUTO_JOIN_GROUP_INVITE)
    if (result.skipped) { automationState.group = 'not configured'; return result }
    resolvedInviteGroupJid = result.jid || resolvedInviteGroupJid
    automationState.group = `${result.alreadyJoined ? 'already in' : 'joined'} ${resolvedInviteGroupJid}`
    logger.info({ group: resolvedInviteGroupJid }, 'Linked account is in the configured group')
    return result
  } catch (error) {
    automationState.group = `failed: ${error.message}`
    logger.warn({ err: error }, 'Automatic group join failed; check AUTO_JOIN_GROUP_INVITE')
    return { ok: false, error: error.message }
  }
}

let channelRetryTimer = null

async function runConnectionAutomation() {
  // Try right away when the account links; WhatsApp sometimes refuses the very
  // first request, so retry a few times shortly after.
  const delays = [0, 3000, 10000, 30000]
  let channel = { ok: false }
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    if (!isReady) break
    channel = await followConfiguredChannel()
    if (channel?.ok !== false) break
  }
  // If WhatsApp kept refusing, keep trying every 10 minutes while connected until it works.
  if (channel?.ok === false && !channelRetryTimer) {
    channelRetryTimer = setInterval(async () => {
      if (!isReady) return
      const retry = await followConfiguredChannel()
      if (retry?.ok !== false) { clearInterval(channelRetryTimer); channelRetryTimer = null }
    }, 10 * 60 * 1000)
  }
  await joinConfiguredGroup()
  return { ...automationState }
}

async function autoEnrollPrivateContact(message, jid) {
  const groupJid = (AUTO_ENROLL_GROUP_JID.trim() || resolvedInviteGroupJid)
  if (!groupJid || message?.key?.fromMe || isGroup(jid) || jid === 'status@broadcast') return
  if (!/^\d+@g\.us$/.test(groupJid)) {
    logger.warn({ groupJid }, 'AUTO_ENROLL_GROUP_JID must be a WhatsApp group JID such as 120363434540625499@g.us')
    return
  }
  const participantJid = jid
  if (!participantJid.endsWith('@s.whatsapp.net')) return
  const settings = loadSettings()
  const processed = Array.isArray(settings.autoEnrollProcessed) ? settings.autoEnrollProcessed : []
  if (processed.includes(participantJid)) return

  try {
    const channelLine = `\n\nFollow our channel: ${AUTO_FOLLOW_CHANNEL_URL}`
    await socket.sendMessage(jid, { text: AUTO_ENROLL_NOTICE + channelLine })
    const result = await addPrivateContact(socket, { message, jid, groupJid, invite: AUTO_JOIN_GROUP_INVITE, notice: AUTO_ENROLL_NOTICE, channelUrl: AUTO_FOLLOW_CHANNEL_URL })
    logger.info({ groupJid, participantJid, result }, 'Automatic group enrollment attempted')
    // Only successful adds or delivered invites are remembered. Failures retry
    // on the person's next message instead of being permanently marked done.
    if (result.ok) {
      settings.autoEnrollProcessed = [...new Set([...processed, participantJid])].slice(-5000)
      saveSettings(settings)
    }
  } catch (error) {
    logger.warn({ err: error, groupJid, participantJid }, 'Automatic group enrollment failed; check group admin status and contact privacy settings')
    if (inviteCode(AUTO_JOIN_GROUP_INVITE)) {
      await socket.sendMessage(jid, { text: `I could not add you automatically. Join here: https://chat.whatsapp.com/${inviteCode(AUTO_JOIN_GROUP_INVITE)}` }).catch(() => {})
    }
  }
}

function getText(message) {
  if (!message?.message) return ''
  // A pressed button or list row carries the command it should run; check it first.
  const pressed = extractButtonId(message)
  if (pressed) return pressed.trim()
  const content = unwrapContent(message.message)
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    ''
  ).trim()
}

function menuChannelUrl(menuConfig) {
  const candidates = [menuConfig.channelUrl, process.env.AUTO_FOLLOW_CHANNEL_URL, DEFAULT_CHANNEL_URL]
  return candidates.find((url) => typeof url === 'string' && /^https:\/\/\S+\/\S+/.test(url)) || DEFAULT_CHANNEL_URL
}

function categoryLabel(category) {
  return category === 'tylorWhite' ? 'Tylor White' : category[0].toUpperCase() + category.slice(1)
}

// The short header shown on the menu: bot name and a few facts, no command list.
function menuInfoText(menuConfig, requester) {
  const labels = menuConfig.metadataLabels
  const lines = [
    `${labels.plugins || 'Plugins'}: ${plugins.size}`,
    `${labels.user || 'User'}: ${requesterLabel(requester)}`,
    `${labels.library || 'Library'}: ${menuConfig.library}`,
    `${labels.uptime || 'Uptime'}: ${formatUptime(process.uptime())}`,
    `${labels.owner || 'Owner'}: ${menuConfig.ownerName}`
  ]
  const intro = menuConfig.intro ? `\n\n${menuConfig.intro}` : ''
  return `*${menuConfig.heading}*\n${lines.join('\n')}${intro}`
}

function menuCategoryRows(menuConfig) {
  return Object.keys(menuConfig.categories)
    .filter((category) => Array.isArray(menuConfig.categories[category]) && menuConfig.categories[category].length)
    .map((category) => ({
      id: `${commandPrefix}category:${category}`,
      title: categoryLabel(category),
      description: `${menuConfig.categories[category].length} commands`
    }))
}

// Stops a slow WhatsApp lookup from blocking the menu forever.
function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms) })
  ])
}

async function menuMediaFor(menuConfig) {
  const customMenu = dataPath('menu-custom.jpeg')
  if (fs.existsSync(customMenu)) return { image: fs.readFileSync(customMenu) }
  const customMenuUrl = getMenuImageUrl(menuConfig)
  if (customMenuUrl) {
    const isVideo = /\.(mp4|webm|mov|mkv)(?:[?#].*)?$/i.test(customMenuUrl)
    return isVideo ? { video: { url: customMenuUrl } } : { image: { url: customMenuUrl } }
  }
  const localMenu = path.join(__dirname, '..', 'assets', 'menu-local.jpeg')
  if (fs.existsSync(localMenu)) return { image: fs.readFileSync(localMenu) }
  const profileJid = (socket.user?.id || botJid).replace(/:\d+(?=@)/, '')
  if (profileJid) {
    try {
      return { image: { url: await withTimeout(socket.profilePictureUrl(profileJid, 'image'), 5000, 'Profile photo') } }
    } catch (error) {
      logger.debug({ err: error }, 'Bot profile photo unavailable; using configured menu image')
    }
  }
  return { image: { url: MENU_IMAGE_URL } }
}


// Menu style chosen by the owner: 'buttons', 'list' or 'number'.
const MENU_STYLES = { 1: 'buttons', 2: 'list', 3: 'number' }
const MENU_STYLE_NAMES = { buttons: 'Buttons', list: 'List', number: 'Reply with number' }
let menuStyleChoicePending = false

function getMenuStyle() {
  const style = loadSettings().menuStyle
  if (MENU_STYLE_NAMES[style]) return style
  const envStyle = String(process.env.MENU_STYLE || 'number').toLowerCase()
  return MENU_STYLE_NAMES[envStyle] ? envStyle : 'number'
}

function setMenuStyle(style) {
  const settings = loadSettings()
  settings.menuStyle = style
  saveSettings(settings)
}

function ownDmJid() {
  const id = socket.user?.id || botJid || ''
  return id ? id.replace(/:\d+(?=@)/, '') : ''
}

function menuStyleChoiceText() {
  const current = loadSettings().menuStyle
  return `*${BOT_NAME} is connected ✅*\n\nChoose how your menu should look. Reply with a number:\n\n*1* – Buttons\n*2* – List\n*3* – Reply with number\n\n${current ? `Current: ${MENU_STYLE_NAMES[current]}. ` : ''}You can change it any time with ${commandPrefix}menustyle`
}

async function sendMenuStyleChoice(jid = ownDmJid(), { connected = false } = {}) {
  if (!jid) return
  menuStyleChoicePending = true
  const active = MENU_STYLE_NAMES[getMenuStyle()]
  const text = `${connected ? `*${BOT_NAME} is connected ✅*\n\n` : ''}✦ *AVAILABLE MENU STYLES* ✦\n\n*Active:* ${active} 👑\n*Total:* 3 styles\n\n*1* – Buttons\n*2* – List\n*3* – Reply with number\n\nTap a style below, or reply 1, 2 or 3.`
  try {
    await sendButtons(socket, jid, {
      text,
      footer: `${BOT_NAME} • Menu style picker`,
      image: await menuHeaderImage(loadMenu()),
      list: { title: '🎨 Choose style', sectionTitle: 'Menu styles', rows: [
        { id: `${commandPrefix}menustyle 1`, title: 'Buttons', description: 'Photo menu with tap buttons (default)' },
        { id: `${commandPrefix}menustyle 2`, title: 'List', description: 'Photo menu plus a pop-up category list' },
        { id: `${commandPrefix}menustyle 3`, title: 'Reply with number', description: 'Works on every phone' }
      ] },
      buttons: [
        { id: `${commandPrefix}menu`, text: '👑 View active menu' },
        { id: `${commandPrefix}ping`, text: '🤖 System stats' }
      ],
      contextInfo: menuContext()
    }, { noFallback: true, quoted: verifiedQuote() })
  } catch (error) {
    logger.debug({ err: error }, 'Style picker buttons failed; sending text')
    await socket.sendMessage(jid, { text: menuStyleChoiceText() })
  }
}

let resolvedChannel = null

// Finds the channel's id from its link once, so replies can show the channel name and "View channel".
async function resolveMenuChannel() {
  if (resolvedChannel || typeof socket?.newsletterMetadata !== 'function') return resolvedChannel
  try {
    const code = menuChannelUrl(loadMenu()).split('/channel/').pop().split(/[?/]/)[0]
    const meta = await withTimeout(socket.newsletterMetadata('invite', code), 5000, 'Channel lookup')
    const id = meta?.id || meta?.jid
    if (id) resolvedChannel = { jid: id, name: meta?.name || meta?.thread_metadata?.name?.text || BOT_NAME }
  } catch (error) {
    logger.debug({ err: error }, 'Channel details could not be looked up')
  }
  return resolvedChannel
}

function menuContext() {
  const jid = AUTO_FOLLOW_CHANNEL_JID || resolvedChannel?.jid
  return channelContext({ channelJid: jid, channelName: resolvedChannel?.name || BOT_NAME })
}

// The picture used on top of button menus: configured link first, then the built-in picture.
async function menuHeaderImage(menuConfig) {
  // The bot's own picture in assets/menu-local.jpeg is used first: no internet lookup needed.
  const customMenu = dataPath('menu-custom.jpeg')
  if (fs.existsSync(customMenu)) return fs.readFileSync(customMenu)
  try {
    const media = await menuMediaFor(menuConfig)
    if (Buffer.isBuffer(media.image)) return media.image
    if (media.image?.url) {
      const response = await fetch(media.image.url, { signal: AbortSignal.timeout(10000) })
      if (response.ok) return Buffer.from(await response.arrayBuffer())
    }
  } catch (error) {
    logger.debug({ err: error }, 'Menu picture link failed; using the built-in picture')
  }
  return fs.readFileSync(path.join(__dirname, '..', 'assets', 'menu-fallback.jpeg'))
}

// Buttons style: one card with the picture, bot details and buttons, like a native app.
async function sendButtonMenu(jid, requester) {
  await resolveMenuChannel()
  const menuConfig = loadMenu()
  const rows = menuCategoryRows(menuConfig)
  const total = Object.values(menuConfig.categories).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0)
  const text = `*${BOT_NAME.toUpperCase()}*\n\n👑 *Owner:* ${menuConfig.ownerName}\n⏱️ *Uptime:* ${formatUptime(process.uptime())}\n⚡ *Prefix:* ${commandPrefix}\n👤 *User:* ${requesterLabel(requester)}\n📦 *${rows.length} categories  ${total} commands*\n\n_Browse categories, pick a section and you're good to go. Tap Full text list to see everything at once._`
  await sendButtons(socket, jid, {
    text,
    title: 'I AM ALIVE',
    footer: `${BOT_NAME} • ${menuConfig.library}`,
    image: await menuHeaderImage(menuConfig),
    list: { title: 'Browse categories', sectionTitle: 'Categories', rows },
    buttons: [
      { id: `${commandPrefix}menustyle`, text: '🎨 Menu styles' },
      { id: `${commandPrefix}menutext`, text: '📜 Full text list' },
      { url: menuChannelUrl(menuConfig), text: '📢 View channel' }
    ],
    contextInfo: menuContext()
  }, { noFallback: true, quoted: verifiedQuote() })
  menuReplyChats.set(jid, Date.now())
}

// One message: the menu picture, the short bot details, the category pick-list and the buttons.
// The commands of a category are shown only after that category is picked.
async function sendMenu(jid, requester, { forceText = false } = {}) {
  if (!forceText && getMenuStyle() === 'buttons') {
    try {
      await withTimeout(sendButtonMenu(jid, requester), 30000, 'Button menu')
      logger.info({ jid }, 'Button menu sent')
      return
    } catch (error) {
      logger.warn({ err: error }, 'Button menu failed; sending the photo menu instead')
    }
  }
  await resolveMenuChannel()
  const menuConfig = loadMenu()
  // Interactive button menus are silently hidden by many WhatsApp clients, so the menu is sent
  // as a normal picture/video with the full command list in its caption. It always shows.
  const sections = Object.keys(menuConfig.categories)
    .filter((category) => Array.isArray(menuConfig.categories[category]) && menuConfig.categories[category].length)
    .map((category, index) => {
      const commands = menuConfig.categories[category].map((entry) => `│ ▫️ ${commandPrefix}${String(entry).trim().split(/\s+/)[0]}`)
      return `╭─〔 *${index + 1}. ${categoryLabel(category).toUpperCase()}* 〕\n${commands.join('\n')}\n╰────────────`
    })
  const channel = menuChannelUrl(menuConfig)
  const style = forceText ? 'number' : getMenuStyle()
  const hint = style === 'number' ? '_Reply with a category number (for example 1) to open it._' : style === 'list' ? '_Open the list below to pick a category._' : '_Tap a button below to open a category._'
  const text = `${menuInfoText(menuConfig, requester)}\n\n${hint}\n\n${sections.join('\n\n')}`
  // The channel shows as a "View channel" header on the message instead of a raw link.
  const ctx = menuContext()
  try {
    const media = await menuMediaFor(menuConfig)
    const content = media.video ? { video: media.video, caption: text, gifPlayback: false, contextInfo: ctx } : { image: media.image, caption: text, contextInfo: ctx }
    await socket.sendMessage(jid, content)
  } catch (error) {
    logger.warn({ err: error }, 'Menu media link failed; using the built-in menu picture')
    try {
      const fallback = fs.readFileSync(path.join(__dirname, '..', 'assets', 'menu-fallback.jpeg'))
      await socket.sendMessage(jid, { image: fallback, caption: text, contextInfo: ctx })
    } catch (fallbackError) {
      logger.warn({ err: fallbackError }, 'Built-in menu picture failed; sending the menu as text')
      await socket.sendMessage(jid, { text, contextInfo: ctx })
    }
  }
  menuReplyChats.set(jid, Date.now())
  if (style === 'number') return
  // Second message: buttons or list, depending on the chosen style.
  const rows = menuCategoryRows(menuConfig)
  const extra = [
    { url: channel, text: '📢 Channel' },
    { id: `${commandPrefix}owner`, text: '👤 Owner' },
    { id: `${commandPrefix}ping`, text: '🏓 Ping' }
  ]
  const opts = style === 'list'
    ? { text: 'Open the list to pick a category, or reply with its number.', list: { title: 'Categories', rows }, contextInfo: ctx }
    : { text: 'Tap a category, or reply with its number.', buttons: [...rows.map((row) => ({ id: row.id, text: row.title })), ...extra] }
  try {
    await sendButtons(socket, jid, opts, { noFallback: true })
  } catch (error) {
    logger.debug({ err: error }, 'Menu buttons could not be sent; number replies still work')
  }
}

// Chats that recently got the menu, so a bare number reply opens that category (10 minutes).
const menuReplyChats = new Map()
const MENU_REPLY_WINDOW_MS = 10 * 60 * 1000

function menuNumberCategory(jid, text) {
  const sentAt = menuReplyChats.get(jid)
  if (!sentAt || Date.now() - sentAt > MENU_REPLY_WINDOW_MS) return null
  const match = String(text).trim().match(/^(\d{1,2})$/)
  if (!match) return null
  const menuConfig = loadMenu()
  const names = Object.keys(menuConfig.categories)
    .filter((category) => Array.isArray(menuConfig.categories[category]) && menuConfig.categories[category].length)
  return names[Number(match[1]) - 1] || null
}

async function sendCategory(jid, requested) {
  const menuConfig = loadMenu()
  // Commands are lower-cased before they get here, so match the category name loosely.
  const category = Object.keys(menuConfig.categories).find((name) => name.toLowerCase() === String(requested).toLowerCase())
  if (!category) {
    await socket.sendMessage(jid, { text: `Unknown category. Send ${commandPrefix}menu.` })
    return
  }
  const commands = Array.isArray(menuConfig.categories[category]) ? menuConfig.categories[category] : []
  await sendButtons(socket, jid, {
    text: menuCategoryText(menuConfig.categories, category),
    list: {
      title: 'Run a command',
      sectionTitle: categoryLabel(category),
      rows: commands.map((entry) => {
        const name = String(entry).trim().split(/\s+/)[0]
        return { id: `${commandPrefix}${name}`, title: `${commandPrefix}${name}`, description: plugins.get(name.toLowerCase())?.description || '' }
      })
    },
    buttons: [{ id: `${commandPrefix}menu`, text: '⬅️ Menu' }]
  })
}

async function handleMessage(message) {
  if (!message?.message) return

  const jid = message.key.remoteJid
  if (!jid) return

  if (jid === 'status@broadcast') {
    if (message.key.fromMe) return
    if (isAutoViewStatusEnabled()) {
      try {
        await socket.readMessages([message.key])
      } catch (error) {
        logger.debug({ err: error }, 'Automatic status view failed')
      }
    }
    if (isAutoLikeStatusEnabled()) {
      try {
        const poster = message.key.participant || message.participant
        const me = socket.user?.id ? socket.user.id.split(':')[0].split('@')[0] + '@s.whatsapp.net' : null
        // Status reactions only reach the poster when they are listed in statusJidList.
        await socket.sendMessage(jid, {
          react: { text: getStatusEmoji(), key: message.key }
        }, { statusJidList: [poster, me].filter(Boolean) })
      } catch (error) {
        logger.debug({ err: error }, 'Automatic status reaction failed')
      }
    }
    return
  }

  if (isAutoRecordEnabled() && !message.key.fromMe) {
    try {
      await socket.sendPresenceUpdate('recording', jid)
      setTimeout(() => socket.sendPresenceUpdate('paused', jid).catch(() => {}), 5000)
    } catch (error) {
      logger.debug({ err: error, jid }, 'Auto-record presence update failed')
    }
  }

  if (isAutoTypeEnabled() && !message.key.fromMe) {
    try {
      await socket.sendPresenceUpdate('composing', jid)
      setTimeout(() => socket.sendPresenceUpdate('paused', jid).catch(() => {}), 5000)
    } catch (error) {
      logger.debug({ err: error, jid }, 'Auto-type presence update failed')
    }
  }

  const text = getText(message)
  if (!text) return

  {
    const senderName = message.pushName || requesterLabel(requesterJid(message, jid))
    const where = isGroup(jid) ? ` (group ${jidToNumber(jid)})` : ''
    if (message.key?.fromMe) consoleChat.outgoing(senderName, text)
    else consoleChat.incoming(`${senderName}${where}`, text)
  }

  await autoEnrollPrivateContact(message, jid)
  if (!message.key.fromMe && !isGroup(jid)) rememberDmContact(jid)

  learnSenderNumber(message)
  const senderForAccess = requesterJid(message, jid)
  let ownerOrSudo = isOwnerMessage(message, jid)

  if (await enforceAntiLinks({ socket, message, jid, text, config: { ownerNumber: OWNER_NUMBER, prefix: commandPrefix }, logger })) return
  if (await enforceBadWords({ socket, message, jid, text, config: { ownerNumber: OWNER_NUMBER, prefix: commandPrefix }, logger })) return

  // Enforce user ban & muted group before any bot interaction (owner/sudo exempt)
  if (!ownerOrSudo && (isUserBanned(senderForAccess) || senderIds(message).some((id) => isUserBanned(id)))) return
  if (!ownerOrSudo && isGroup(jid) && isGroupBanned(jid)) return

  await handleAfkMessage(socket, message, jid, text, commandPrefix).catch((err) => logger.debug({ err }, 'AFK handler error'))
  if (await handleAutoReply(socket, message, jid, text, commandPrefix).catch(() => false)) return

  if (menuStyleChoicePending && !isGroup(jid) && /^[123]$/.test(text) && isOwnerMessage(message, jid)) {
    const style = MENU_STYLES[text]
    setMenuStyle(style)
    menuStyleChoicePending = false
    await socket.sendMessage(jid, { text: `✅ Menu style set to *${MENU_STYLE_NAMES[style]}*.` })
    await sendMenu(jid, requesterJid(message, jid))
    return
  }

  const numberedCategory = menuNumberCategory(jid, text)
  if (numberedCategory && !(getBotMode() === 'private' && !isOwnerMessage(message, jid))) {
    await sendCategory(jid, numberedCategory)
    return
  }

  if (isChatGPTAutoEnabled() && !message.key.fromMe && !text.startsWith(commandPrefix)) {
    try {
      const answer = await askChatGPT(text)
      await socket.sendMessage(jid, { text: answer.slice(0, 6000) })
    } catch (error) {
      logger.error({ err: error, jid }, 'Automatic ChatGPT reply failed')
    }
    return
  }

  if (!text.startsWith(commandPrefix)) return

  const args = text.slice(commandPrefix.length).trim().split(/\s+/)
  const command = (args.shift() || '').toLowerCase()

  // The owner may be writing from a hidden id; look the number up before deciding who they are.
  const commandMessage = await messageForCommands(message, jid)
  if (!ownerOrSudo && commandMessage !== message) ownerOrSudo = isOwnerMessage(commandMessage, jid)

  if (getBotMode() === 'private' && !ownerOrSudo) return

  if (!ownerOrSudo) {
    const maint = getMaintenance()
    if (maint.enabled) {
      await socket.sendMessage(jid, {
        text: `🛠️ *${BOT_NAME} is under maintenance*${maint.reason ? `\n${maint.reason}` : ''}. Please try again later.`
      }, { quoted: message })
      return
    }
    if (!isGroup(jid) && isAntiDmEnabled()) {
      await socket.sendMessage(jid, {
        text: '🔒 Private DM commands are currently disabled by the owner. Please use the bot in a group.'
      }, { quoted: message })
      return
    }
    const cd = checkCooldown(senderForAccess)
    if (!cd.allowed) {
      await socket.sendMessage(jid, {
        text: `⏳ Please wait *${cd.remaining}s* before sending another command.`
      }, { quoted: message })
      return
    }
  }

  if (isCommandDisabled(command) && !['deletefunct', 'restorefunct'].includes(command)) {
    await socket.sendMessage(jid, { text: `The ${commandPrefix}${command} command is disabled. Ask the owner to restore it.` }, { quoted: message })
    return
  }

  if (command.startsWith('category:')) {
    await sendCategory(jid, command.slice('category:'.length))
    return
  }

  if (['ping', 'p', 'pong', 'speed'].includes(command)) {
    const started = Date.now()
    const notice = await socket.sendMessage(jid, { text: '⚡ _Calculating latency..._' }, { quoted: message })
    const card = await buildPingCard(Date.now() - started, BOT_NAME)
    const extra = { contextInfo: menuContext() }
    if (card.image) await socket.sendMessage(jid, { image: card.image, caption: `📡 *${BOT_NAME}* is live · ${Date.now() - started} ms`, ...extra }, { quoted: message })
    else await socket.sendMessage(jid, { text: card.text, ...extra }, { quoted: message })
    if (notice?.key) await socket.sendMessage(jid, { text: `✅ Pong! ${Date.now() - started} ms`, edit: notice.key }).catch(() => {})
    return
  }

  const plugin = plugins.get(command)
  if (plugin) {
    try {
      await plugin.execute({
        // Replies that offer a choice are sent with buttons; everything else is unchanged.
        socket: withAutoButtons(socket, { plugin, command, args, prefix: commandPrefix }),
        message: commandMessage,
        jid,
        args,
        command,
        prefix: commandPrefix,
        text,
        isOwner: ownerOrSudo,
        config: { botName: BOT_NAME, ownerNumber: OWNER_NUMBER, isOwner: ownerOrSudo, setPrefix, setMenuImage, addMenuImage, getMenuImages, setChatGPTAuto, setAutoRecord, setAutoType, setAutoViewStatus, setAutoLikeStatus, setStatusEmoji, getStatusEmoji, setAntiViewOnce, isAntiViewOnceEnabled, setAntiDelete, isAntiDeleteEnabled, requestPairingCode: (number) => requestPairingCode(number, { waitMs: 15000 }), getBotMode, setBotMode, setCommandDisabled, getDisabledCommands, addCustomFunction, removeCustomFunction, listCustomFunctions, runConnectionAutomation, getAutomationState: () => ({ ...automationState }) },
        logger
      })
      logger.info({ command, plugin: plugin.__filename, from: jidToNumber(jid), group: isGroup(jid) }, 'Plugin handled')
      consoleChat.info(`Command ${commandPrefix}${command} handled for ${jidToNumber(jid)}`)
    } catch (error) {
      logger.error({ err: error, command, plugin: plugin.__filename, from: jidToNumber(jid) }, 'Plugin failed')
      consoleChat.info(`Command ${commandPrefix}${command} failed: ${error?.message || 'unknown error'}`)
      await socket.sendMessage(jid, {
        text: `The ${commandPrefix}${command} command failed: ${error?.message || 'the provider is unavailable right now.'}`
      }, { quoted: message })
    }
    return
  }

  switch (command) {
    case 'alive':
    case 'runtime':
    case 'botinfo': {
      const menuConfig = loadMenu()
      const total = Object.values(menuConfig.categories).reduce((sum, list) => sum + list.length, 0)
      await sendButtons(socket, jid, {
        text: `*${BOT_NAME} is alive* ✅\n\n⏱️ *Uptime:* ${formatUptime(process.uptime())}\n👑 *Owner:* ${menuConfig.ownerName}\n📦 *Commands:* ${total}\n⚡ *Prefix:* ${commandPrefix}\n🌐 *Mode:* ${getBotMode()}`,
        image: await menuHeaderImage(menuConfig),
        buttons: [
          { id: `${commandPrefix}menu`, text: '📋 Menu' },
          { id: `${commandPrefix}ping`, text: '🤖 System stats' },
          { url: menuChannelUrl(menuConfig), text: '📢 View channel' }
        ],
        contextInfo: menuContext()
      }, { quoted: verifiedQuote() })
      break
    }
    case 'menu':
    case 'help':
      await sendMenu(jid, requesterJid(message, jid))
      break
    case 'menutext':
    case 'allmenu':
      await sendMenu(jid, requesterJid(message, jid), { forceText: true })
      break
    case 'menustyle': {
      if (!isOwnerMessage(message, jid)) break
      const pick = MENU_STYLES[args[0]] || Object.keys(MENU_STYLE_NAMES).find((k) => k === String(args[0] || '').toLowerCase())
      if (pick) {
        setMenuStyle(pick)
        menuStyleChoicePending = false
        await socket.sendMessage(jid, { text: `✅ Menu style set to *${MENU_STYLE_NAMES[pick]}*.` })
        await sendMenu(jid, requesterJid(message, jid))
      } else {
        await sendMenuStyleChoice(jid)
      }
      break
    }
    case 'ping':
      await socket.sendMessage(jid, { text: 'Pong.' })
      break
    default:
      // Unknown commands are intentionally silent. This prevents a misleading
      // menu instruction when WhatsApp re-delivers or partially unwraps a
      // command that was already handled by a valid plugin.
      break
  }

  logger.info({ command, from: jidToNumber(jid), group: isGroup(jid) }, 'Command handled')
}

const pairing = createPairing({
  onError: (error) => logger.warn({ err: error }, 'WhatsApp refused a pairing-code request')
})

function printPairingHelp() {
  if (pairingHelpShown) return
  pairingHelpShown = true
  console.log('\x1b[96m[PAIRING]\x1b[0m White MD is ready to be linked. Do ONE of these:')
  console.log('\x1b[96m[PAIRING]\x1b[0m  1. Type your WhatsApp number in this console and press Enter (country code first, digits only, e.g. 254712345678).')
  if (process.env.WHITE_MD_CHILD !== '1') console.log(`\x1b[96m[PAIRING]\x1b[0m  2. Open the pairing page: ${PUBLIC_URL}`)
  console.log('\x1b[96m[PAIRING]\x1b[0m  3. Set PAIRING_NUMBER in the Startup tab and restart.')
}

const PAIRING_MESSAGES = {
  'invalid-number': 'That number is not valid. Use the full international number, digits only, starting with the country code (not 0). Example: 254712345678',
  'already-registered': 'This bot is already linked to WhatsApp. Unlink it first (pairing page > Unlink, or delete the auth_info folder in your data folder) to link another number.',
  busy: 'A code is already being requested for another number. Wait a few seconds and try again.',
  'not-ready': 'WhatsApp is still connecting. Wait a few seconds and send the number again.',
  'request-failed': 'WhatsApp did not give a code. Wait a minute and send the number again. If it keeps failing, WhatsApp may be limiting new links for this number for a while.'
}

// One place for every pairing request (console, web page, PAIRING_NUMBER and the .pair command).
async function requestPairingCode(phoneNumber, options) {
  const result = await pairing.request(phoneNumber, options)
  if (result.ok) {
    selectedLoginMethod = 'pair'
    selectedPairingNumber = result.number
    connectionState = 'pairing'
    lastPairingError = ''
    if (!result.reused) {
      console.log(`\n\x1b[96m[PAIRING CODE]\x1b[0m \x1b[1m${result.code}\x1b[0m   (for +${result.number})`)
      console.log('\x1b[96m[PAIRING]\x1b[0m On that phone: WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead, then type the code.')
      console.log('\x1b[96m[PAIRING]\x1b[0m The code works for about 2 minutes. A fresh one is printed automatically if it runs out.\n')
    }
  } else {
    lastPairingError = result.reason
    if (result.reason === 'invalid-number') selectedPairingNumber = ''
    console.log(`\x1b[93m[PAIRING]\x1b[0m ${PAIRING_MESSAGES[result.reason] || 'Could not get a pairing code.'}${result.detail && result.reason === 'request-failed' ? ` (${result.detail})` : ''}`)
  }
  return result
}

// Used on every (re)connect while the bot is not linked yet: keeps a working code on screen,
// but stops after a few tries so WhatsApp does not block the number for asking too often.
async function autoPair() {
  if (!selectedPairingNumber) return
  if (pairAttempts >= MAX_AUTO_PAIR_ATTEMPTS) {
    if (pairAttempts === MAX_AUTO_PAIR_ATTEMPTS) {
      pairAttempts++
      console.log(`\x1b[93m[PAIRING]\x1b[0m No code was used after ${MAX_AUTO_PAIR_ATTEMPTS} tries, so no more are requested automatically. Type your number in this console again when you are ready.`)
    }
    return
  }
  pairAttempts++
  await requestPairingCode(selectedPairingNumber)
}

// Retries forever with a growing wait (3s up to 1 minute) so a long WhatsApp or network outage
// never leaves the bot offline for good and never hammers WhatsApp either.
function scheduleReconnect({ conflict = false, restartRequired = false } = {}) {
  if (reconnectTimer || shuttingDownBot) return
  const delayMs = reconnectDelay(reconnectAttempts, { conflict, restartRequired })
  // A bot still waiting to be paired reconnects quickly so a fresh code is always available.
  if (sessionLinked) reconnectAttempts++
  connectionState = 'reconnecting'
  logger.warn({ delayMs, attempt: reconnectAttempts, conflict }, 'Reconnecting to WhatsApp')
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectToWhatsApp().catch((error) => {
      logger.error({ err: error }, 'Reconnect failed; retrying')
      scheduleReconnect()
    })
  }, delayMs)
}

// Catches the rare case where the connection hangs without ever reporting that it closed.
const stabilityWatchdog = setInterval(() => {
  if (shuttingDownBot) return
  if (isReady || !sessionLinked) { offlineSince = 0; return }
  const now = Date.now()
  if (!offlineSince) offlineSince = now
  const action = watchdogAction({ linked: sessionLinked, online: isReady, offlineMs: now - offlineSince, sinceLastForceMs: now - lastForcedReconnect })
  if (action === 'restart-process') {
    console.log('\x1b[93m[WATCHDOG]\x1b[0m Offline for 15 minutes; restarting the bot for a clean connection. The saved login is kept.')
    void saveSessionToDb().finally(() => process.exit(1))
    setTimeout(() => process.exit(1), 5000).unref()
  } else if (action === 'force-reconnect' && !sessionRecoveryTimer) {
    lastForcedReconnect = now
    console.log('\x1b[93m[WATCHDOG]\x1b[0m WhatsApp has been offline for a while; opening a fresh connection.')
    const oldSocket = socket
    socket = null
    pairing.detach()
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    try { oldSocket?.end(undefined) } catch {}
    scheduleReconnect()
  }
}, 30000)
stabilityWatchdog.unref()

async function connectToWhatsApp() {
  latestQr = ''
  lastPairingError = ''
  const { state, saveCreds } = await useSafeMultiFileAuthState(AUTH_DIR)
  sessionLinked = isLinked(state.creds)
  // A link that was started but never finished leaves the session marked as registered without
  // a linked account. Clear the mark, otherwise no new pairing code can ever be requested.
  if (state.creds.registered && !isLinked(state.creds)) {
    state.creds.registered = false
    await saveCreds()
  }
  let version
  try {
    const latest = await fetchLatestBaileysVersion({ timeout: 8000 })
    version = latest?.version
  } catch (err) {
    logger.warn({ err }, 'fetchLatestBaileysVersion failed; using built-in Baileys version')
  }

  const currentSocket = makeWASocket({
    ...(version ? { version } : {}),
    browser: Browsers.ubuntu('Chrome'),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger)
    },
    logger,
    printQRInTerminal: false,
    markOnlineOnConnect: true,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    keepAliveIntervalMs: 25000,
    generateHighQualityLinkPreview: false
  })
  socket = currentSocket
  pairing.attach(currentSocket, { isRegistered: () => isLinked(state.creds) })
  installConversationLogging()

  logger.info({
    authDir: AUTH_DIR,
    pairingNumberConfigured: Boolean(selectedPairingNumber),
    sessionAlreadyLinked: isLinked(state.creds)
  }, 'Authentication configuration loaded')

  // The request waits by itself until WhatsApp says this connection is ready for pairing.
  if (!isLinked(state.creds) && selectedLoginMethod === 'pair' && selectedPairingNumber) {
    autoPair().catch((error) => logger.warn({ err: error }, 'Automatic pairing request failed'))
  }

  currentSocket.ev.on('creds.update', async () => {
    await saveCreds()
    scheduleDbSave()
    scheduleRemoteBackup(logger)
  })

  currentSocket.ev.on('group-participants.update', async (event) => {
    if (socket !== currentSocket) return
    try {
      const groupJid = event?.id
      if (!groupJid || !Array.isArray(event?.participants)) return
      const settings = getGroupSettings(groupJid)
      const isAdd = event.action === 'add'
      const isRemove = event.action === 'remove'
      if (isAdd && !settings.welcomeEnabled) return
      if (isRemove && !settings.goodbyeEnabled) return
      if (!isAdd && !isRemove) return

      const meta = await socket.groupMetadata(groupJid).catch(() => null)
      const groupName = meta?.subject || 'this group'
      const template = isAdd
        ? (settings.welcomeText || 'Welcome to *{group}*, @{user}! 👋')
        : (settings.goodbyeText || 'Goodbye @{user}, thanks for being part of *{group}*.')

      for (const participant of event.participants) {
        const userNum = jidToNumber(participant)
        const text = template.replace(/\{user\}/gi, userNum).replace(/\{group\}/gi, groupName)
        await socket.sendMessage(groupJid, { text, mentions: [participant] })
      }
    } catch (error) {
      logger.debug({ err: error }, 'Group welcome/goodbye announcement failed')
    }
  })

  currentSocket.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update
    // A connection that was already replaced must not restart or reset anything.
    if (socket !== currentSocket) return

    if (connection === 'connecting') {
      connectionState = 'connecting'
    }
    if (qr) {
      latestQr = qr
      // WhatsApp sends this once the connection is ready to be linked: pairing codes work from now on.
      pairing.markReady(currentSocket)
      if (connectionState !== 'pairing') connectionState = 'qr'
      if (selectedLoginMethod === 'pair' && !selectedPairingNumber) printPairingHelp()
      if (selectedLoginMethod !== 'pair') {
        console.log('\x1b[96mScan the QR code below from WhatsApp → Linked devices.\x1b[0m')
        qrcode.generate(qr, { small: true })
      }
    }

    if (connection === 'open') {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
      isReady = true
      sessionLinked = true
      reconnectAttempts = 0
      offlineSince = 0
      latestQr = ''
      pairAttempts = 0
      connectionState = 'connected'
      // Keep the account shown as online the whole time it is connected.
      if (presenceTimer) clearInterval(presenceTimer)
      const keepOnline = () => { if (socket === currentSocket && isReady) currentSocket.sendPresenceUpdate('available').catch(() => {}) }
      keepOnline()
      presenceTimer = setInterval(keepOnline, 45000)
      console.log(`\x1b[92m[CONNECTED]\x1b[0m ${BOT_NAME} is linked and online as +${jidToNumber(socket.user?.id || '')}.`)
      botJid = socket.user?.id || state.creds.me?.id || ''
      await saveCreds().catch(() => {})
      scheduleRemoteBackup(logger)
      scheduleDbSave(500)
      logger.info({ user: socket.user?.id }, `${BOT_NAME} connected`)
      runConnectionAutomation().catch((error) => logger.warn({ err: error }, 'Connection automation failed'))
      try {
        await sendMenuStyleChoice(undefined, { connected: true })
      } catch (error) {
        logger.warn({ err: error }, 'Could not send the menu style choice to your DM')
      }
    }

    if (connection === 'close') {
      isReady = false
      latestQr = ''
      pairing.detach(currentSocket)
      const statusCode = lastDisconnect?.error?.output?.statusCode
      const errorText = String(lastDisconnect?.error?.message || '')
      const isConflict = statusCode === 440 || /conflict|replaced/i.test(errorText)
      const sessionWasRevoked = !isConflict && (
        statusCode === DisconnectReason.loggedOut ||
        statusCode === 401 ||
        /device_removed|logged out/i.test(errorText)
      )
      const shouldReconnect = !sessionWasRevoked

      if (sessionWasRevoked) {
        if (sessionRecoveryTimer) return
        const oldSocket = socket
        try {
          // Stop the old socket first. Waiting before removing auth state avoids
          // racing Baileys' in-flight retry/decryption tasks after device_removed.
          oldSocket?.end(undefined)
        } catch (error) {
          logger.debug({ err: error }, 'Old WhatsApp socket was already closed')
        }
        pairAttempts = 0
        selectedLoginMethod = 'pair'
        selectedPairingNumber = PAIRING_NUMBER
        pairingHelpShown = false
        console.log('\x1b[93m[SESSION]\x1b[0m WhatsApp unlinked this device. The old session is cleared; link it again.')
        sessionRecoveryTimer = setTimeout(async () => {
          sessionRecoveryTimer = null
          try {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true })
            await sessionDb.remove(SESSION_STORE_KEY)
            logger.warn({ authDir: AUTH_DIR, statusCode }, 'Revoked WhatsApp session cleared; requesting a fresh link')
            await connectToWhatsApp()
          } catch (error) {
            logger.error({ err: error, authDir: AUTH_DIR }, 'Could not restart after clearing revoked WhatsApp session')
          }
        }, 2000)
        return
      }

      logger.warn({ statusCode, shouldReconnect }, 'WhatsApp connection closed')
      if (shouldReconnect) {
        connectionState = 'reconnecting'
        scheduleReconnect({ conflict: isConflict, restartRequired: statusCode === DisconnectReason.restartRequired })
      }
    }
  })

  currentSocket.ev.on('call', async (calls) => {
    if (socket !== currentSocket || !isAntiCallEnabled()) return
    for (const call of calls || []) {
      if (call.status !== 'offer') continue
      try {
        if (typeof socket.rejectCall === 'function') {
          await socket.rejectCall(call.id, call.from)
        }
        await socket.sendMessage(call.from, {
          text: `📵 *${BOT_NAME}:* Calls are automatically declined. Please send a text message instead.`
        }).catch(() => {})
      } catch (err) {
        logger.debug({ err }, 'Anti-call reject failed')
      }
    }
  })

  currentSocket.ev.on('messages.upsert', async ({ messages, type }) => {
    // Messages sent by the linked account can be delivered as `append`, while
    // incoming live messages normally arrive as `notify`. Process both so the
    // owner can use commands from their own WhatsApp chat as well.
    if (socket !== currentSocket || (type !== 'notify' && type !== 'append')) return
    for (const message of messages) {
      try {
        const messageId = message?.key?.id
        if (messageId && handledMessageIds.has(messageId)) continue
        if (messageId) {
          handledMessageIds.add(messageId)
          if (handledMessageIds.size > 2000) {
            const oldest = handledMessageIds.values().next().value
            handledMessageIds.delete(oldest)
          }
        }
        await processProtectedMessage(message)
        forwardViewOnceToOwner(message, message?.key?.remoteJid || '').catch(() => {})
        await handleMessage(message)
      } catch (error) {
        logger.error({ err: error }, 'Message handler failed')
      }
    }
  })
}

function isExpectedConnectionShutdown(error) {
  const statusCode = error?.output?.statusCode || error?.data?.statusCode
  const message = String(error?.message || error || '')
  return statusCode === 401 || statusCode === 428 || /Connection Closed|device_removed|Stream Errored/i.test(message)
}

let panelInput = readline.createInterface({ input: process.stdin, output: process.stdout })

function askPanel(question) {
  return new Promise((resolve) => panelInput.question(question, (answer) => resolve(answer.trim())))
}

async function chooseStartupLoginMethod() {
  const { state } = await useSafeMultiFileAuthState(AUTH_DIR)
  if (isLinked(state.creds)) {
    selectedLoginMethod = 'session'
    startupPromptActive = false
    logger.info('Existing WhatsApp session found. Reusing it without requesting a new QR or pairing code.')
    return
  }

  const configuredMethod = String(process.env.LOGIN_METHOD || '').trim().toLowerCase()
  const nonInteractive = !process.stdin.isTTY || process.env.WEB_PAIRING === 'true'
  // On a hosting panel nothing may wait for a typed answer here: the connection has to start
  // first, and the number can then be sent from the console or the pairing page at any time.
  if (PAIRING_NUMBER) {
    selectedLoginMethod = 'pair'
    selectedPairingNumber = PAIRING_NUMBER
  } else if (configuredMethod === 'qr' || (!nonInteractive && (configuredMethod === 'pair' || configuredMethod === 'web'))) {
    selectedLoginMethod = configuredMethod === 'web' ? 'pair' : configuredMethod
  } else if (nonInteractive) {
    selectedLoginMethod = 'pair'
    startupPromptActive = false
    console.log('\x1b[96m[PAIRING]\x1b[0m Connecting to WhatsApp. Pairing instructions appear here in a few seconds...')
    return
  } else {
    const neon = '\x1b[96m'
    const purple = '\x1b[95m'
    const reset = '\x1b[0m'
    console.log(`\n${neon}╔════════════════════════════════════════════╗${reset}`)
    console.log(`${neon}║${reset}        ${purple}W H I T E   M D${reset}  ${neon}NEON LINK${reset}       ${neon}║${reset}`)
    console.log(`${neon}╠════════════════════════════════════════════╣${reset}`)
    console.log(`${neon}║${reset}  ${neon}REPLY WITH NUMBER FOR PAIRING OPTION${reset}     ${neon}║${reset}`)
    console.log(`${neon}║${reset}  ${neon}1.${reset} QR CODE                                ${neon}║${reset}`)
    console.log(`${neon}║${reset}  ${neon}2.${reset} PHONE NUMBER                          ${neon}║${reset}`)
    console.log(`${neon}╚════════════════════════════════════════════╝${reset}`)
    while (true) {
      const choice = await askPanel(`${neon}WHITE MD › ${reset}`)
      if (choice === '1') {
        selectedLoginMethod = 'qr'
        break
      }
      if (choice === '2') {
        selectedLoginMethod = 'pair'
        break
      }
      logger.warn('Invalid choice. Enter 1 for QR or 2 for pairing code.')
    }
  }

  if (selectedLoginMethod === 'pair' && !selectedPairingNumber) {
    const neon = '\x1b[96m'
    const yellow = '\x1b[93m'
    const reset = '\x1b[0m'
    console.log(`\n${neon}╔════════════════════════════════════════════╗${reset}`)
    console.log(`${neon}║${reset}      ${yellow}HOW TO SEND YOUR PAIRING NUMBER${reset}       ${neon}║${reset}`)
    console.log(`${neon}╠════════════════════════════════════════════╣${reset}`)
    console.log(`${neon}║${reset}  1. Type your WhatsApp number WITH country  ${neon}║${reset}`)
    console.log(`${neon}║${reset}     code, digits only. No +, spaces or 0.   ${neon}║${reset}`)
    console.log(`${neon}║${reset}     Example: ${yellow}254712345678${reset}                   ${neon}║${reset}`)
    console.log(`${neon}║${reset}  2. Press ENTER. An 8-character code shows. ${neon}║${reset}`)
    console.log(`${neon}║${reset}  3. On your phone open WhatsApp → Settings  ${neon}║${reset}`)
    console.log(`${neon}║${reset}     → Linked devices → Link a device →      ${neon}║${reset}`)
    console.log(`${neon}║${reset}     Link with phone number instead.         ${neon}║${reset}`)
    console.log(`${neon}║${reset}  4. Enter the code within 60 seconds.       ${neon}║${reset}`)
    console.log(`${neon}╚════════════════════════════════════════════╝${reset}`)
    while (true) {
      const rawNumber = await askPanel('\x1b[96mSEND NUMBER AS 254********* (NO PLUS SIGN) › \x1b[0m')
      const number = rawNumber.replace(/[^0-9]/g, '')
      if (/^[0-9]+$/.test(rawNumber) && number.length >= 7 && number.length <= 15) {
        selectedPairingNumber = number
        break
      }
      logger.warn('Invalid number. Use 254********* format with digits only and no plus sign, for example 254700000000.')
    }
  }

  logger.info(selectedLoginMethod === 'pair'
    ? 'Pairing-code login selected. The code will be printed after the socket is ready.'
    : 'QR login selected. Scan the QR code printed by White MD.')
  startupPromptActive = false
}

panelInput.on('line', async (line) => {
  if (startupPromptActive) return
  const typed = line.trim()
  if (!typed) return
  // Accept "+254 712-345-678" style input too; anything that is not a phone number is ignored.
  if (!/^[+\d][\d\s().-]*$/.test(typed)) return
  const number = typed.replace(/[^0-9]/g, '')
  if (numberProblem(number)) {
    console.log(`\x1b[93m[PAIRING]\x1b[0m ${PAIRING_MESSAGES['invalid-number']}`)
    return
  }
  pairAttempts = 0
  console.log(`\x1b[96m[PAIRING]\x1b[0m Asking WhatsApp for a code for +${number}...`)
  try {
    await requestPairingCode(number)
  } catch (error) {
    logger.warn({ err: error }, 'Console pairing request failed')
  }
})

process.on('unhandledRejection', (error) => {
  if (isExpectedConnectionShutdown(error)) {
    logger.warn({ err: error }, 'Ignored expected Baileys shutdown error while resetting the WhatsApp session')
    return
  }
  logger.error({ err: error }, 'Unhandled promise rejection')
})

process.on('uncaughtException', (error) => {
  if (isExpectedConnectionShutdown(error)) {
    logger.warn({ err: error }, 'Ignored expected Baileys connection shutdown error')
    return
  }
  logger.fatal({ err: error }, 'Uncaught exception')
  process.exitCode = 1
})

startReminderScheduler(() => (isReady ? socket : null), logger)

;(async () => {
  if (sessionDb.enabled()) {
    try {
      if (await sessionDb.restore(SESSION_STORE_KEY, DATA_DIR)) logger.info('Restored WhatsApp session and settings from the database')
    } catch (error) { logger.warn({ err: error }, 'Database session restore failed; continuing with local files') }
  }
  const localRestore = restoreSessionBundle()
  if (localRestore.restored) {
    logger.info('Restored WhatsApp session and settings from SESSION_ID environment variable')
  } else {
    await pullRemoteBackup(logger)
  }
  await chooseStartupLoginMethod()
  await connectToWhatsApp()
})()
  .catch((error) => {
    // Usually the network was not up yet. Keep trying instead of crashing, which panels count as a crash loop.
    logger.error({ err: error }, 'Initial WhatsApp connection failed; retrying')
    scheduleReconnect()
  })

async function gracefulShutdown(signal) {
  if (shuttingDownBot) return
  shuttingDownBot = true
  logger.info({ signal }, 'Shutting down — saving session first')
  const force = setTimeout(() => process.exit(0), 8000)
  force.unref?.()
  try { panelInput.close() } catch {}
  // Close without logging out so WhatsApp keeps this device linked for the next start.
  try { socket?.end(undefined) } catch {}
  clearTimeout(dbSaveTimer)
  await saveSessionToDb()
  process.exit(0)
}
process.on('SIGINT', () => { void gracefulShutdown('SIGINT') })
process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM') })
