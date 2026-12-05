'use strict'

const { downloadContentFromMessage } = require('@whiskeysockets/baileys')
const { isOwner } = require('../lib/owner')

async function documentSource(message) {
  const current = message?.message?.documentMessage
  const quoted = message?.message?.extendedTextMessage?.contextInfo?.quotedMessage?.documentMessage
  const document = current || quoted
  if (!document) return ''
  const stream = await downloadContentFromMessage(document, 'document')
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > 200 * 1024) throw new Error('The JavaScript document is larger than 200 KB.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function inlineSource(text) {
  const raw = String(text || '').trim()
  const newline = raw.indexOf('\n')
  const firstLine = newline >= 0 ? raw.slice(0, newline) : raw
  const rest = newline >= 0 ? raw.slice(newline + 1) : ''
  if (rest.trim()) return rest
  return firstLine.split(/\s+/).slice(2).join(' ')
}

module.exports = {
  command: ['addfunc', 'addfunction'],
  category: 'owner',
  description: 'owner-only tested custom command installer with persistent loading and removal',

  async execute({ socket, jid, message, args, command, config, prefix, text }) {
    const reply = (value) => socket.sendMessage(jid, { text: value }, { quoted: message })
    if (!isOwner(message, jid, config?.ownerNumber)) return reply('Only the White MD owner can install functions.')
    const action = String(args[0] || '').toLowerCase()
    if (!action || action === 'help') {
      return reply(`*Add a JavaScript function*\n\n1. Reply to a .js document:\n${prefix}addfunc commandname\n\n2. Or paste a complete CommonJS plugin after the command name.\n\nOther actions:\n${prefix}addfunc list\n${prefix}addfunc remove commandname\n\nRequired shape: module.exports = { command: 'hello', execute: async ({ socket, jid }) => socket.sendMessage(jid, { text: 'Hello' }) }`)
    }
    if (action === 'list') {
      const list = config.listCustomFunctions()
      return reply(list.length ? `*Installed custom functions*\n${list.map((name) => `• ${prefix}${name}`).join('\n')}` : 'No custom functions are installed.')
    }
    if (action === 'remove' || action === 'delete') {
      const target = String(args[1] || '').toLowerCase()
      if (!target) return reply(`Usage: ${prefix}addfunc remove commandname`)
      return reply(config.removeCustomFunction(target) ? `Removed ${prefix}${target}. It will not load after restart.` : 'That custom function was not found.')
    }
    if (typeof config.addCustomFunction !== 'function') return reply('Custom functions are unavailable in this process.')
    try {
      await reply(`Testing ${prefix}${action} before installation…`)
      const source = await documentSource(message) || inlineSource(text)
      const installed = await config.addCustomFunction(action, source)
      return reply(`✅ *${prefix}${installed.command}* passed the syntax and plugin-loading tests and is active now.\n\nIt is stored in the persistent data folder and will load again after restart. Test its WhatsApp response once; external APIs or permissions used by the code still need their own live test.`)
    } catch (error) {
      return reply(`Function was not installed:\n${error.message}\n\nFix the JavaScript and send ${prefix}${command} ${action} again. The previous working bot was left unchanged.`)
    }
  }
}
