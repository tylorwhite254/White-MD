'use strict'

// Football results, tables, top scorers and fixtures (from the Vanta bot).
const { handleSports, getSportsCommands } = require('../lib/vanta/sports')

const names = [...getSportsCommands()]

module.exports = {
  command: 'sports',
  aliases: names.filter((name) => name !== 'sports'),
  category: 'sports',
  description: 'Football results, tables, scorers and fixtures (.epl, .laliga, .cl …)',
  usage: '.epl standings',
  async execute({ socket, jid, args, message, command }) {
    try { await handleSports(socket, jid, command, message, args.join(' ')) }
    catch (error) { await socket.sendMessage(jid, { text: `❌ Sports failed: ${error.message}` }, { quoted: message }).catch(() => {}) }
  }
}
