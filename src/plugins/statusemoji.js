module.exports = {
  command: ['statusemoji', 'setstatusemoji'],
  description: 'choose the emoji used to react to statuses',

  async execute({ socket, jid, args, message, config, prefix }) {
    const sender = message.key.participant || jid
    const senderNumber = sender.split(':')[0].split('@')[0]
    const isOwner = message.key.fromMe || config.isOwner || (config.ownerNumber && senderNumber === config.ownerNumber)
    if (!isOwner) return socket.sendMessage(jid, { text: 'Only the bot owner can change the status emoji.' })
    const emoji = (args[0] || '').trim()
    if (!emoji) {
      return socket.sendMessage(jid, { text: `Current status emoji: ${config.getStatusEmoji()}\nUsage: ${prefix}statusemoji 🔥` })
    }
    config.setStatusEmoji(emoji)
    await socket.sendMessage(jid, { text: `✅ Status emoji set to ${config.getStatusEmoji()}. Turn on ${prefix}autolikestatus on if it is off.` })
  }
}
