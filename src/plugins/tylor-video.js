'use strict'

// Video: search YouTube and send the mp4 (engine: lib/video-engine.js).
const { handleVideoCommand, VIDEO_COMMANDS } = require('../lib/video-engine')
const { sendButtons } = require('../lib/buttons')

module.exports = {
  command: 'video',
  aliases: [...VIDEO_COMMANDS.filter((name) => name !== 'video'), 'ytmp4', 'ytdl'],
  category: 'download',
  description: 'Search YouTube and send the video',
  usage: '.video <video name | youtube link>',
  noAutoButtons: true,

  async execute({ socket, jid, args, message, command }) {
    try {
      await handleVideoCommand(socket, jid, message, command, args)
      const query = args.join(' ').trim()
      if (query) {
        await sendButtons(socket, jid, {
          text: `🎬 *${query}*`,
          buttons: [
            { id: `.play ${query}`, text: '🎵 Audio' },
            { id: `.video ${query}`, text: '🔁 Again' }
          ]
        }, { quoted: message }).catch(() => {})
      }
    } catch (error) {
      await socket.sendMessage(jid, { text: `❌ Video failed.\n> ${error?.message || 'unknown error'}` }, { quoted: message }).catch(() => {})
    }
  }
}
