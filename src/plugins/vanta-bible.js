'use strict'

// Bible verses (from the Vanta bot).
const { getBible } = require('../lib/vanta/religion')

module.exports = {
  command: 'verse',
  aliases: ['bibleverse'],
  category: 'religion',
  description: 'Look up a Bible verse',
  usage: '.verse John 3:16',
  async execute({ socket, jid, args, message }) {
    await socket.sendMessage(jid, { text: await getBible(args.join(' ')) }, { quoted: message }).catch(() => {})
  }
}
