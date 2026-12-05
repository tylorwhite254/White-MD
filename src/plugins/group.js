'use strict'
// Core group admin commands: tagall, kick, add, promote, demote, open/close, link, delete, name, description.

const { groupAccess, num, botIds, sameMember } = require('../lib/group-admin')

const groupCommands = [
  'tagall',
  'kick',
  'remove',
  'add',
  'promote',
  'demote',
  'group',
  'grouplink',
  'linkgc',
  'clear',
  'delete',
  'del',
  'setgname',
  'setnamegc',
  'setgdesc',
  'setdesc'
]

// What WhatsApp calls each action. ("kick" is not a WhatsApp action; it must be sent as "remove".)
const ACTIONS = { kick: 'remove', remove: 'remove', add: 'add', promote: 'promote', demote: 'demote' }
const DONE = { remove: 'Removed', add: 'Added', promote: 'Promoted to admin', demote: 'Removed as admin' }
const ADD_ERRORS = {
  401: 'has blocked the bot',
  403: 'does not allow being added to groups',
  408: 'left recently and cannot be added back yet',
  409: 'is already in the group'
}

// Commands that only tag members: no admin rights needed for the bot.
const NO_BOT_ADMIN = new Set(['tagall'])

function unique(items) {
  return [...new Set(items.filter(Boolean))]
}

function contextInfo(message) {
  const content = message.message || {}
  return content.extendedTextMessage?.contextInfo ||
    content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo ||
    content.documentMessage?.contextInfo ||
    null
}

// People named in the command: @mentions, the person whose message was replied to, or typed numbers.
function targetsOf(message, args) {
  const context = contextInfo(message)
  const mentioned = context?.mentionedJid || []
  const list = [...mentioned]
  if (!mentioned.length && context?.stanzaId && context?.participant) list.push(context.participant)
  for (const arg of args) {
    if (mentioned.length && arg.startsWith('@')) continue
    const number = String(arg).replace(/[^0-9]/g, '')
    if (number.length >= 7 && number.length <= 15) list.push(`${number}@s.whatsapp.net`)
  }
  return unique(list)
}

async function getGroupContext({ socket, message, jid, config, command }) {
  if (!jid.endsWith('@g.us')) {
    await socket.sendMessage(jid, { text: 'This command can only be used in a group.' })
    return null
  }

  const access = await groupAccess({ socket, jid, message, config })
  if (!access.senderIsOwner && !access.senderIsAdmin) {
    await socket.sendMessage(jid, { text: 'Only group admins or the bot owner can use this command.' })
    return null
  }
  if (!NO_BOT_ADMIN.has(command) && !access.botIsAdmin) {
    await socket.sendMessage(jid, { text: 'Please make White MD a group administrator first.' })
    return null
  }

  return access
}

async function changeParticipants({ socket, jid, args, message, command, prefix, group, config }) {
  const action = ACTIONS[command]
  let targets = targetsOf(message, args)
  if (!targets.length) {
    const hint = action === 'add' ? '254700000000' : '@user (or reply to their message)'
    await socket.sendMessage(jid, { text: `Usage: ${prefix}${command} ${hint}` }, { quoted: message })
    return
  }

  const notes = []
  if (action === 'remove' || action === 'demote') {
    const protectedIds = unique([...botIds(socket), num(config?.ownerNumber)])
    const allowed = targets.filter((target) => !sameMember(group.participants, target, protectedIds))
    if (allowed.length !== targets.length) notes.push('The bot and its owner were skipped.')
    targets = allowed
    if (!targets.length) {
      await socket.sendMessage(jid, { text: notes.join('\n') }, { quoted: message })
      return
    }
  }

  const results = await socket.groupParticipantsUpdate(jid, targets, action)
  const rows = Array.isArray(results) && results.length ? results : targets.map((target) => ({ jid: target, status: '200' }))
  const done = rows.filter((row) => String(row.status) === '200').map((row) => row.jid || targets[0])
  const failed = rows.filter((row) => String(row.status) !== '200')

  const lines = []
  if (done.length) lines.push(`✅ ${DONE[action]}: ${done.map((id) => `@${num(id)}`).join(', ')}`)
  let needsLink = false
  for (const row of failed) {
    const who = `@${num(row.jid || '')}`
    if (action === 'add') {
      lines.push(`❌ ${who} ${ADD_ERRORS[row.status] || `could not be added (code ${row.status})`}.`)
      if (String(row.status) === '403' || String(row.status) === '408') needsLink = true
    } else {
      lines.push(`❌ ${who} could not be changed (code ${row.status}). They may not be in this group.`)
    }
  }
  if (needsLink) {
    try {
      lines.push(`Send them this link instead: https://chat.whatsapp.com/${await socket.groupInviteCode(jid)}`)
    } catch { /* the link is optional */ }
  }
  lines.push(...notes)
  await socket.sendMessage(jid, {
    text: lines.join('\n'),
    mentions: unique([...done, ...failed.map((row) => row.jid)])
  }, { quoted: message })
}

function messageToDelete({ socket, jid, message, group }) {
  const context = contextInfo(message)
  if (!context?.stanzaId) return null
  const participant = context.participant
  return {
    remoteJid: jid,
    fromMe: Boolean(participant && sameMember(group.participants, participant, botIds(socket))),
    id: context.stanzaId,
    participant
  }
}

module.exports = {
  command: groupCommands,
  category: 'group',
  description: 'group moderation and management',

  async execute(context) {
    const { socket, jid, args, command, message } = context
    const prefix = context.prefix || '.'
    const group = await getGroupContext(context)
    if (!group) return

    if (command === 'tagall') {
      const mentions = group.participants.map((participant) => participant.id)
      const note = args.join(' ').trim()
      const list = mentions.map((participant) => `• @${num(participant)}`).join('\n')
      await socket.sendMessage(jid, { text: `📢 *${note || 'Attention everyone'}*\n\n${list}`, mentions })
      return
    }

    if (ACTIONS[command]) {
      await changeParticipants({ socket, jid, args, message, command, prefix, group, config: context.config })
      return
    }

    if (['clear', 'delete', 'del'].includes(command)) {
      const key = messageToDelete({ socket, jid, message, group })
      if (!key) {
        await socket.sendMessage(jid, { text: `Reply to the message you want deleted with ${prefix}${command}.` }, { quoted: message })
        return
      }
      await socket.sendMessage(jid, { delete: key })
      return
    }

    if (['setgname', 'setnamegc'].includes(command)) {
      const subject = args.join(' ').trim()
      if (!subject) {
        await socket.sendMessage(jid, { text: `Usage: ${prefix}${command} New group name` })
        return
      }
      await socket.groupUpdateSubject(jid, subject.slice(0, 100))
      await socket.sendMessage(jid, { text: 'Group name updated.' })
      return
    }

    if (['setgdesc', 'setdesc'].includes(command)) {
      const description = args.join(' ').trim()
      if (!description) {
        await socket.sendMessage(jid, { text: `Usage: ${prefix}${command} New group description` })
        return
      }
      await socket.groupUpdateDescription(jid, description)
      await socket.sendMessage(jid, { text: 'Group description updated.' })
      return
    }

    const action = ['grouplink', 'linkgc'].includes(command) ? 'link' : (args[0] || '').toLowerCase()
    if (action === 'open' || action === 'unmute') {
      await socket.groupSettingUpdate(jid, 'not_announcement')
      await socket.sendMessage(jid, { text: 'Group opened. All participants can send messages.' })
    } else if (action === 'close' || action === 'mute') {
      await socket.groupSettingUpdate(jid, 'announcement')
      await socket.sendMessage(jid, { text: 'Group closed. Only admins can send messages.' })
    } else if (action === 'link') {
      const code = await socket.groupInviteCode(jid)
      await socket.sendMessage(jid, { text: `Group invite link: https://chat.whatsapp.com/${code}` })
    } else {
      await socket.sendMessage(jid, {
        text: `Usage: ${prefix}group open | ${prefix}group close | ${prefix}group link\nAliases: ${prefix}grouplink | ${prefix}linkgc`
      })
    }
  }
}
