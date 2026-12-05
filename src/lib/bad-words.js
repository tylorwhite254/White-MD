'use strict'
// Removes messages that contain words the group admins have banned.

const { getGroupSettings, updateGroupSettings } = require('./group-settings')
const { groupAccess, num } = require('./group-admin')

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function getRule(jid) {
  const rule = getGroupSettings(jid).badWords
  return {
    enabled: Boolean(rule?.enabled),
    action: rule?.action === 'kick' ? 'kick' : 'delete',
    words: Array.isArray(rule?.words) ? rule.words.filter((w) => typeof w === 'string' && w) : []
  }
}

function saveRule(jid, patch) {
  const rule = { ...getRule(jid), ...patch }
  updateGroupSettings(jid, { badWords: rule })
  return rule
}

function cleanWord(word) {
  return String(word || '').trim().toLowerCase().slice(0, 40)
}

// Whole words only, so banning "ass" does not catch "class".
function findBadWord(text, words) {
  if (!text || !words.length) return ''
  const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${words.map(escapeRegex).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu')
  return pattern.exec(text)?.[1] || ''
}

async function enforceBadWords({ socket, message, jid, text, config, logger }) {
  if (!jid?.endsWith('@g.us') || message?.key?.fromMe || !text) return false
  if (text.startsWith(config?.prefix || '.')) return false
  const rule = getRule(jid)
  if (!rule.enabled || !findBadWord(text, rule.words)) return false
  try {
    const access = await groupAccess({ socket, jid, message, config })
    if (access.senderIsAdmin || access.senderIsOwner || !access.botIsAdmin) return false
    const sender = message.key.participant
    await socket.sendMessage(jid, { delete: message.key })
    if (rule.action === 'kick' && sender) {
      await socket.groupParticipantsUpdate(jid, [sender], 'remove')
      await socket.sendMessage(jid, { text: `🚫 @${num(sender)} was removed for using a banned word.`, mentions: [sender] })
    } else if (sender) {
      await socket.sendMessage(jid, { text: `⚠️ @${num(sender)} that word is not allowed here.`, mentions: [sender] })
    }
    return true
  } catch (error) {
    logger?.warn?.({ err: error, jid }, 'Banned-word check failed')
    return false
  }
}

module.exports = { enforceBadWords, findBadWord, getRule, saveRule, cleanWord }
