'use strict'

module.exports = {
  command: ['antiviewonce', 'autovv', 'autoviewonce', 'antidelete'],
  description: 'owner-only opt-in view-once forwarding and anti-delete recovery',

  async execute({ socket, jid, args, message, command, config, prefix }) {
    const sender = message.key.participant || jid
    const senderNumber = sender.split(':')[0].split('@')[0].replace(/[^0-9]/g, '')
    const isOwner = message.key.fromMe || (config.ownerNumber && senderNumber === String(config.ownerNumber).replace(/[^0-9]/g, ''))
    if (!isOwner) {
      await socket.sendMessage(jid, { text: 'Only the bot owner can change view-once or anti-delete settings.' })
      return
    }
    const value = (args[0] || '').toLowerCase()
    if (!['on', 'off'].includes(value)) {
      const enabled = command === 'antidelete' ? config.isAntiDeleteEnabled() : config.isAntiViewOnceEnabled()
      await socket.sendMessage(jid, { text: `${command} is ${enabled ? 'ON' : 'OFF'}.\nUsage: ${prefix}${command} on or ${prefix}${command} off\nAll recovery features are OFF by default.` })
      return
    }
    if (command === 'antidelete') config.setAntiDelete(value === 'on')
    else config.setAntiViewOnce(value === 'on')
    const label = command === 'antidelete' ? 'Anti-delete recovery' : 'Automatic view-once forwarding'
    await socket.sendMessage(jid, { text: `${label} is ${value === 'on' ? 'ON' : 'OFF'}.` })
  }
}
