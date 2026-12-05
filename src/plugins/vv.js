'use strict'

const { findViewOnce, findContextInfo, downloadViewOnce, buildPayload } = require('../lib/view-once')

module.exports = {
  command: 'vv',
  aliases: ['viewonce', 'view-once', 'vv2'],
  description: 'recover quoted view-once media',

  async execute({ socket, message, jid, logger }) {
    const context = findContextInfo(message.message)
    const quoted = context?.quotedMessage
    if (!quoted) {
      await socket.sendMessage(jid, { text: 'Reply to a view-once image, video or voice note with .vv' }, { quoted: message })
      return
    }
    // Some WhatsApp versions drop the view-once flag on quotes, so accept any quoted media.
    const found = findViewOnce(quoted, { requireFlag: false })
    if (!found) {
      await socket.sendMessage(jid, { text: 'The replied message has no image, video or voice note.' }, { quoted: message })
      return
    }
    try {
      const buffer = await downloadViewOnce(found)
      await socket.sendMessage(jid, buildPayload(found, buffer), { quoted: message })
    } catch (error) {
      logger.error({ err: error }, 'View-once media recovery failed')
      await socket.sendMessage(jid, { text: 'I could not recover that media. It may have expired, or it was already opened on this phone.' }, { quoted: message })
    }
  }
}
