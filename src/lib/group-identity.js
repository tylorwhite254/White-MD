'use strict'

// WhatsApp can identify one account by a phone JID, a LID, or a device-specific
// JID. Group metadata and incoming messages do not always use the same form.
function normalizeJid(value) {
  const raw = String(value || '').trim().toLowerCase()
  const at = raw.lastIndexOf('@')
  if (at < 1 || at === raw.length - 1) return ''
  const local = raw.slice(0, at).split(':')[0]
  let domain = raw.slice(at + 1)
  if (!local) return ''
  if (domain === 'c.us' || domain === 'hosted') domain = 's.whatsapp.net'
  if (domain === 'hosted.lid') domain = 'lid'
  return `${local}@${domain}`
}

function uniqueJids(values) {
  return [...new Set(values.map(normalizeJid).filter(Boolean))]
}

function messageSenderJids(message) {
  const key = message?.key || {}
  const remoteJid = String(key.remoteJid || '')
  const privateChatIds = remoteJid && !remoteJid.endsWith('@g.us')
    ? [remoteJid, key.remoteJidAlt]
    : []
  return uniqueJids([
    key.participant,
    key.participantAlt,
    key.senderPn,
    message?.participant,
    ...privateChatIds
  ])
}

function participantJids(participant) {
  return uniqueJids([
    participant?.id,
    participant?.lid,
    participant?.phoneNumber,
    participant?.pn
  ])
}

function socketJids(socket) {
  return uniqueJids([
    socket?.user?.id,
    socket?.user?.lid,
    socket?.user?.phoneNumber,
    socket?.user?.pn
  ])
}

function identitiesMatch(left, right) {
  const rightIds = new Set(uniqueJids(right))
  return uniqueJids(left).some((jid) => rightIds.has(jid))
}

function findGroupParticipant(metadata, identities) {
  const participants = Array.isArray(metadata?.participants) ? metadata.participants : []
  return participants.find((participant) => identitiesMatch(identities, participantJids(participant)))
}

function isGroupAdmin(participant) {
  return Boolean(participant?.admin)
}

function phoneNumberFromJids(values) {
  for (const jid of uniqueJids(values)) {
    const [local, domain] = jid.split('@')
    if (domain === 's.whatsapp.net' && /^\d+$/.test(local)) return local
  }
  return ''
}

module.exports = {
  findGroupParticipant,
  identitiesMatch,
  isGroupAdmin,
  messageSenderJids,
  normalizeJid,
  participantJids,
  phoneNumberFromJids,
  socketJids
}
