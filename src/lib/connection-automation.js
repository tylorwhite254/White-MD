'use strict'

function channelInviteCode(value) {
  const match = String(value || '').match(/whatsapp\.com\/channel\/([A-Za-z0-9]+)/)
  return match?.[1] || ''
}

function normalizeChannelJid(value) {
  const jid = String(value || '').trim()
  return /^\d+@newsletter$/.test(jid) ? jid : ''
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms) })
  ]).finally(() => clearTimeout(timer))
}

// Baileys often throws on a follow that actually worked (it cannot parse the reply),
// or when the account already follows the channel. Treat those as success.
function followErrorMeansSuccess(error) {
  const text = String(error?.message || error || '').toLowerCase()
  return /unexpected response|already|subscribed|following|cannot read prop|undefined/.test(text)
}

async function resolveFromInvite(socket, url) {
  const invite = channelInviteCode(url)
  if (!invite) return ''
  if (typeof socket?.newsletterMetadata !== 'function') return ''
  const metadata = await withTimeout(socket.newsletterMetadata('invite', invite), 15000, 'Channel lookup')
  return normalizeChannelJid(metadata?.id) || (metadata?.id ? `${String(metadata.id).replace(/@newsletter$/, '')}@newsletter` : '')
}

async function resolveChannelJid(socket, { jid = '', url = '' }) {
  const configured = normalizeChannelJid(jid)
  if (configured) return configured
  if (!channelInviteCode(url)) throw new Error('Set AUTO_FOLLOW_CHANNEL_JID or a valid AUTO_FOLLOW_CHANNEL_URL.')
  if (typeof socket?.newsletterMetadata !== 'function') throw new Error('This WhatsApp library cannot resolve channel invite links.')
  const resolved = await resolveFromInvite(socket, url)
  if (!resolved) throw new Error('WhatsApp did not return a channel ID for the configured link.')
  return resolved
}

async function tryFollow(socket, jid, attempts, delayMs) {
  let lastError
  for (let i = 0; i < attempts; i++) {
    try {
      await withTimeout(socket.newsletterFollow(jid), 15000, 'Channel follow')
      return { ok: true, jid }
    } catch (error) {
      if (followErrorMeansSuccess(error)) return { ok: true, jid, assumed: true }
      lastError = error
      if (i < attempts - 1) await sleep(delayMs * (i + 1))
    }
  }
  throw lastError || new Error('Channel follow failed')
}

async function followChannel(socket, options = {}) {
  if (typeof socket?.newsletterFollow !== 'function') throw new Error('This WhatsApp library does not support channel following.')
  const attempts = options.attempts ?? 3
  const delayMs = options.delayMs ?? 3000
  const tried = new Set()
  let lastError
  // 1) configured JID, 2) JID looked up from the channel link (in case the JID is wrong or outdated)
  const candidates = [async () => normalizeChannelJid(options.jid), async () => resolveFromInvite(socket, options.url)]
  for (const getJid of candidates) {
    let jid = ''
    try { jid = await getJid() } catch (error) { lastError = error; continue }
    if (!jid || tried.has(jid)) continue
    tried.add(jid)
    try { return await tryFollow(socket, jid, attempts, delayMs) } catch (error) { lastError = error }
  }
  if (!tried.size) throw new Error('Set AUTO_FOLLOW_CHANNEL_JID or a valid AUTO_FOLLOW_CHANNEL_URL.')
  throw lastError
}

function inviteCode(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  return raw.split('chat.whatsapp.com/').pop().split(/[?\s/]/)[0]
}

async function joinGroup(socket, invite) {
  const code = inviteCode(invite)
  if (!code) return { ok: false, skipped: true, reason: 'AUTO_JOIN_GROUP_INVITE is not set.' }
  const info = await socket.groupGetInviteInfo(code)
  const jid = info?.id || ''
  const participating = await socket.groupFetchAllParticipating()
  if (jid && participating[jid]) return { ok: true, jid, alreadyJoined: true }
  const joinedJid = await socket.groupAcceptInvite(code)
  return { ok: true, jid: joinedJid || jid, alreadyJoined: false }
}

async function addPrivateContact(socket, { message, jid, groupJid, invite, notice, channelUrl }) {
  if (!groupJid || message?.key?.fromMe || jid === 'status@broadcast' || !jid?.endsWith('@s.whatsapp.net')) {
    return { ok: false, skipped: true }
  }
  if (!/^\d+@g\.us$/.test(groupJid)) throw new Error('The target group JID is invalid.')
  const participantJid = jid
  const response = typeof socket.groupParticipantsUpdate === 'function'
    ? await socket.groupParticipantsUpdate(groupJid, [participantJid], 'add')
    : []
  const status = String(response?.[0]?.status || '200')
  const added = status === '200'
  const code = inviteCode(invite)
  let inviteSent = false
  if (!added && code) {
    await socket.sendMessage(jid, { text: `${notice || 'Join our White MD group:'}\nhttps://chat.whatsapp.com/${code}${channelUrl ? `\n\nFollow our channel: ${channelUrl}` : ''}` })
    inviteSent = true
  }
  return { ok: added || inviteSent, added, inviteSent, status, participantJid }
}

module.exports = { addPrivateContact, channelInviteCode, followChannel, inviteCode, joinGroup, normalizeChannelJid, resolveChannelJid }
