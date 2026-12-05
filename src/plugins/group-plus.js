'use strict'
// More group admin commands: lock, unlock, disappear, setgpp, delgpp, joinapproval, addmode,
// opentime, closetime, requests, members, invite, antibadword.

const { downloadMediaMessage } = require('@whiskeysockets/baileys')
const { groupAccess, num } = require('../lib/group-admin')
const { getRule, saveRule, cleanWord } = require('../lib/bad-words')

const commands = ['lock', 'unlock', 'disappear', 'ephemeral', 'setgpp', 'setgrouppic', 'delgpp',
  'joinapproval', 'addmode', 'opentime', 'closetime', 'requests', 'pending', 'members', 'invite',
  'antibadword', 'badword']

// Commands that work without the bot being an admin.
const NO_BOT_ADMIN = new Set(['members', 'antibadword', 'badword'])

const DISAPPEAR = { off: 0, 0: 0, '24h': 86400, '1d': 86400, '7d': 604800, '90d': 7776000 }
const MAX_TIMER_MS = 24 * 60 * 60 * 1000
const timers = new Map()

// "30", "30m", "2h" or "45s" -> milliseconds (plain numbers are minutes).
function parseDuration(value) {
  const match = String(value || '').trim().toLowerCase().match(/^(\d{1,4})\s*(s|m|h)?$/)
  if (!match) return 0
  const ms = Number(match[1]) * ({ s: 1000, m: 60000, h: 3600000 }[match[2] || 'm'])
  return ms > 0 && ms <= MAX_TIMER_MS ? ms : 0
}

function niceDuration(ms) {
  if (ms >= 3600000) return `${Math.round(ms / 360000) / 10} hour(s)`
  if (ms >= 60000) return `${Math.round(ms / 60000)} minute(s)`
  return `${Math.round(ms / 1000)} second(s)`
}

function imageMessageOf(message) {
  const content = message.message || {}
  if (content.imageMessage) return message
  const context = content.extendedTextMessage?.contextInfo
  if (context?.quotedMessage?.imageMessage) {
    return { key: { remoteJid: message.key.remoteJid, id: context.stanzaId, participant: context.participant }, message: context.quotedMessage }
  }
  return null
}

module.exports = {
  command: commands,
  category: 'group',
  description: 'more group admin tools',
  parseDuration,

  async execute({ socket, message, jid, args, command, prefix = '.', config, logger }) {
    const reply = (text, extra = {}) => socket.sendMessage(jid, { text, ...extra }, { quoted: message })
    if (!jid.endsWith('@g.us')) return reply('This command only works in groups.')

    const access = await groupAccess({ socket, jid, message, config })
    if (!access.senderIsOwner && !access.senderIsAdmin) return reply('Only group admins or the bot owner can use this command.')
    if (!NO_BOT_ADMIN.has(command) && !access.botIsAdmin) return reply('Please make the bot a group admin first.')
    const option = String(args[0] || '').toLowerCase()

    switch (command) {
      case 'lock':
        await socket.groupSettingUpdate(jid, 'locked')
        return reply('🔒 Group settings locked. Only admins can change the name, picture and description.')
      case 'unlock':
        await socket.groupSettingUpdate(jid, 'unlocked')
        return reply('🔓 Group settings unlocked. Everyone can change the name, picture and description.')

      case 'disappear':
      case 'ephemeral': {
        if (!(option in DISAPPEAR)) return reply(`Usage: ${prefix}${command} off | 24h | 7d | 90d`)
        await socket.groupToggleEphemeral(jid, DISAPPEAR[option])
        return reply(DISAPPEAR[option] ? `⏳ Disappearing messages turned on (${option}).` : 'Disappearing messages turned off.')
      }

      case 'setgpp':
      case 'setgrouppic': {
        const image = imageMessageOf(message)
        if (!image) return reply(`Send a picture with the caption ${prefix}${command}, or reply to a picture with it.`)
        const buffer = await downloadMediaMessage(image, 'buffer', {}, { logger, reuploadRequest: socket.updateMediaMessage })
        await socket.updateProfilePicture(jid, buffer)
        return reply('🖼️ Group picture updated.')
      }
      case 'delgpp':
        await socket.removeProfilePicture(jid)
        return reply('Group picture removed.')

      case 'joinapproval': {
        if (!['on', 'off'].includes(option)) return reply(`Usage: ${prefix}joinapproval on | off`)
        await socket.groupJoinApprovalMode(jid, option)
        return reply(option === 'on' ? '✅ New members now need admin approval to join.' : 'Admin approval for new members turned off.')
      }

      case 'addmode': {
        if (!['all', 'admins'].includes(option)) return reply(`Usage: ${prefix}addmode all | admins`)
        await socket.groupMemberAddMode(jid, option === 'all' ? 'all_member_add' : 'admin_add')
        return reply(option === 'all' ? 'Everyone can now add new members.' : 'Only admins can now add new members.')
      }

      case 'opentime':
      case 'closetime': {
        const opening = command === 'opentime'
        if (option === 'cancel') {
          clearTimeout(timers.get(jid))
          timers.delete(jid)
          return reply('Timer cancelled.')
        }
        const ms = parseDuration(args.join(''))
        if (!ms) return reply(`Usage: ${prefix}${command} 30m (also 45s, 2h, up to 24h) | ${prefix}${command} cancel`)
        clearTimeout(timers.get(jid))
        const timer = setTimeout(async () => {
          timers.delete(jid)
          try {
            await socket.groupSettingUpdate(jid, opening ? 'not_announcement' : 'announcement')
            await socket.sendMessage(jid, { text: opening ? '🔊 Time is up. The group is open again.' : '🔇 Time is up. The group is now closed.' })
          } catch (error) {
            logger?.warn?.({ err: error, jid }, 'Timed group open/close failed')
          }
        }, ms)
        timer.unref?.()
        timers.set(jid, timer)
        return reply(`⏱️ The group will ${opening ? 'open' : 'close'} in ${niceDuration(ms)}. The timer is lost if the bot restarts.`)
      }

      case 'requests':
      case 'pending': {
        const pending = await socket.groupRequestParticipantsList(jid)
        if (!pending?.length) return reply('There are no pending join requests.')
        const ids = pending.map((p) => p.jid).filter(Boolean)
        return reply(`📥 *${ids.length} pending join request(s)*\n\n${ids.map((id) => `• @${num(id)}`).join('\n')}\n\nUse ${prefix}approve or ${prefix}reject.`, { mentions: ids })
      }

      case 'members': {
        const total = access.participants.length
        const admins = access.admins.length
        return reply(`👥 *${access.metadata.subject || 'This group'}*\nMembers: ${total}\nAdmins: ${admins}\nOthers: ${total - admins}`)
      }

      case 'invite': {
        const number = String(args[0] || '').replace(/[^0-9]/g, '')
        if (number.length < 7 || number.length > 15 || number.startsWith('0')) return reply(`Usage: ${prefix}invite 254700000000`)
        const code = await socket.groupInviteCode(jid)
        await socket.sendMessage(`${number}@s.whatsapp.net`, {
          text: `You are invited to join *${access.metadata.subject || 'our group'}*:\nhttps://chat.whatsapp.com/${code}`
        })
        return reply(`✅ Invite link sent to +${number}.`)
      }

      case 'antibadword':
      case 'badword': {
        const rule = getRule(jid)
        const words = args.slice(1).join(' ').split(',').map(cleanWord).filter(Boolean)
        if (option === 'on' || option === 'off') {
          saveRule(jid, { enabled: option === 'on' })
          const note = option === 'on' && !rule.words.length ? `\nNo words are banned yet. Add some with ${prefix}antibadword add word1, word2` : ''
          const adminNote = option === 'on' && !access.botIsAdmin ? '\nMake the bot an admin so it can delete messages.' : ''
          return reply(`Banned-word filter is now ${option.toUpperCase()}.${note}${adminNote}`)
        }
        if (option === 'add') {
          if (!words.length) return reply(`Usage: ${prefix}antibadword add word1, word2`)
          const updated = saveRule(jid, { words: [...new Set([...rule.words, ...words])].slice(0, 200) })
          return reply(`✅ Banned words: ${updated.words.length}.`)
        }
        if (option === 'remove' || option === 'del') {
          if (!words.length) return reply(`Usage: ${prefix}antibadword remove word1, word2`)
          const updated = saveRule(jid, { words: rule.words.filter((word) => !words.includes(word)) })
          return reply(`✅ Banned words: ${updated.words.length}.`)
        }
        if (option === 'action') {
          const action = String(args[1] || '').toLowerCase()
          if (!['delete', 'kick'].includes(action)) return reply(`Usage: ${prefix}antibadword action delete | kick`)
          saveRule(jid, { action })
          return reply(`Banned words are now handled with: ${action}.`)
        }
        if (option === 'list') {
          return reply(rule.words.length ? `🚫 *Banned words*\n${rule.words.join(', ')}` : 'No words are banned in this group.')
        }
        return reply(`*Banned-word filter*: ${rule.enabled ? 'ON' : 'OFF'} (${rule.action}), ${rule.words.length} word(s)\n\n${prefix}antibadword on | off\n${prefix}antibadword add word1, word2\n${prefix}antibadword remove word1\n${prefix}antibadword list\n${prefix}antibadword action delete | kick`)
      }
    }
  }
}
