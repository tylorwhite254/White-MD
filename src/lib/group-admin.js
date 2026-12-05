'use strict'
// Works out who is a group admin from fresh group info, so admin commands work
// the moment someone is promoted. Matches phone numbers and WhatsApp's hidden
// (LID) ids, which newer groups use instead of phone numbers.

const num = (value = '') => String(value || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
const isLid = (jid) => /@(lid|hosted\.lid)$/i.test(String(jid || ''))
const isPn = (jid) => /@(s\.whatsapp\.net|c\.us)$/i.test(String(jid || ''))

// Hidden id -> phone number, learned from group info and incoming messages.
const lidToPn = new Map()
const MAX_LIDS = 20000

function rememberPair(lidJid, pnJid) {
  const lid = isLid(lidJid) ? num(lidJid) : ''
  const pn = isPn(pnJid) ? num(pnJid) : ''
  if (!lid || !pn) return
  if (lidToPn.size >= MAX_LIDS && !lidToPn.has(lid)) lidToPn.delete(lidToPn.keys().next().value)
  lidToPn.set(lid, pn)
}

function rememberParticipants(participants = []) {
  for (const p of participants) {
    const lid = [p?.lid, p?.id].find(isLid)
    const pn = [p?.jid, p?.phoneNumber, p?.pn, p?.id].find(isPn)
    if (lid && pn) rememberPair(lid, pn)
  }
}

// Phone-number JID for a hidden id, or '' when it is not known yet.
function pnForJid(jid) {
  if (!isLid(jid)) return ''
  const pn = lidToPn.get(num(jid))
  return pn ? `${pn}@s.whatsapp.net` : ''
}

function participantIds(participant) {
  return [participant?.id, participant?.lid, participant?.jid, participant?.phoneNumber, participant?.pn].map(num).filter(Boolean)
}

function botIds(socket) {
  return [socket?.user?.id, socket?.user?.lid, socket?.user?.phoneNumber].map(num).filter(Boolean)
}

// Every id the sender of a message is known by (digits only).
function senderIds(message) {
  const key = message?.key || {}
  const remote = String(key.remoteJid || '')
  const list = [key.participant, key.participantPn, key.participantAlt, key.participantLid, key.senderPn, key.senderLid]
  if (remote && !remote.endsWith('@g.us')) list.push(remote, key.remoteJidAlt)
  const ids = list.map(num).filter(Boolean)
  for (const jid of list) { const pn = pnForJid(jid); if (pn) ids.push(num(pn)) }
  return [...new Set(ids)]
}

function isAdminIn(participants, ids) {
  return participants.some((p) => p.admin && participantIds(p).some((id) => ids.includes(id)))
}

function isSudo(ids) {
  try {
    const { isSudoUser } = require('./access-control')
    return ids.some((id) => isSudoUser(id))
  } catch { return false }
}

// Last good copy per group, used only if WhatsApp refuses a fresh lookup (rate limit).
const lastMetadata = new Map()

async function freshMetadata(socket, jid) {
  try {
    const metadata = await socket.groupMetadata(jid)
    lastMetadata.set(jid, { metadata, at: Date.now() })
    if (lastMetadata.size > 300) lastMetadata.delete(lastMetadata.keys().next().value)
    return metadata
  } catch (error) {
    const saved = lastMetadata.get(jid)
    if (saved && Date.now() - saved.at < 10 * 60 * 1000) return saved.metadata
    throw error
  }
}

async function groupAccess({ socket, jid, message, config }) {
  // Always ask WhatsApp for current info: a cached copy would miss a fresh promotion.
  const metadata = await freshMetadata(socket, jid)
  const participants = metadata?.participants || []
  rememberParticipants(participants)
  const mine = botIds(socket)
  let sender = senderIds(message)
  // Add every id the group knows this member by, so a hidden id still matches the owner's number.
  const member = participants.find((p) => participantIds(p).some((id) => sender.includes(id)))
  if (member) sender = [...new Set([...sender, ...participantIds(member)])]
  const ownerNumber = num(config?.ownerNumber)
  const fromMe = Boolean(message?.key?.fromMe)
  const senderIsOwner = fromMe || Boolean(ownerNumber && sender.includes(ownerNumber)) || isSudo(sender)
  const senderIsBot = fromMe || sender.some((id) => mine.includes(id))
  const botIsAdmin = isAdminIn(participants, mine)
  const senderIsAdmin = isAdminIn(participants, sender) || (senderIsBot && botIsAdmin)
  // When the owner's own number runs the bot, the owner and the bot are the same member,
  // so being admin yourself makes the bot admin too.
  const ownerIsAdmin = ownerNumber ? isAdminIn(participants, [ownerNumber]) : false
  const sameAccount = ownerNumber && mine.includes(ownerNumber)
  return {
    metadata,
    participants,
    admins: participants.filter((p) => p.admin),
    senderIsOwner,
    senderIsAdmin,
    botIsAdmin: botIsAdmin || Boolean(sameAccount && ownerIsAdmin)
  }
}

// True when `jid` is the same member as any of `ids` (digits), using everything the group knows.
function sameMember(participants, jid, ids) {
  const own = num(jid)
  if (ids.includes(own)) return true
  const member = participants.find((p) => participantIds(p).includes(own))
  return Boolean(member && participantIds(member).some((id) => ids.includes(id)))
}

module.exports = { groupAccess, num, participantIds, botIds, senderIds, sameMember, rememberPair, rememberParticipants, pnForJid, isLid }
