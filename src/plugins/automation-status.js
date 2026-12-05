'use strict'

const { isOwner } = require('../lib/owner')

module.exports = {
  command: 'automation',
  category: 'owner',
  description: 'check or retry automatic channel follow and group joining',

  async execute({ socket, jid, message, args, config, prefix }) {
    const reply = (text) => socket.sendMessage(jid, { text }, { quoted: message })
    if (!isOwner(message, jid, config?.ownerNumber)) return reply('Only the White MD owner can control connection automation.')
    if (String(args[0] || '').toLowerCase() === 'retry') {
      await reply('Retrying channel follow and group join…')
      await config.runConnectionAutomation()
    }
    const state = config.getAutomationState()
    return reply(`*White MD automation*\nChannel: ${state.channel}\nGroup: ${state.group}\n\nUse ${prefix}automation retry after fixing a group invite or permission. Auto-add of new private contacts retries after failures until an add or invite succeeds.`)
  }
}
