'use strict'

// Music: search YouTube and send the full song (engine: lib/play-engine.js).
const { sendFullSong } = require('../lib/play-engine')
const { sendButtons } = require('../lib/buttons')

module.exports = {
  command: ['play', 'ytmp3', 'playdoc', 'song'],
  aliases: ['plays', 'music', 'audio', 'mp3', 'ytaudio'],
  category: 'download',
  description: 'Search YouTube and send the full song',
  usage: '.play <song name | youtube link>',
  noAutoButtons: true,

  async execute({ socket, jid, args, message, command }) {
    const query = args.join(' ').trim()
    if (!query) return socket.sendMessage(jid, { text: `🎵 Example: .${command} shape of you` }, { quoted: message })
    const react = (text) => socket.sendMessage(jid, { react: { text, key: message.key } }).catch(() => {})
    await react('⏳')
    try {
      const track = await sendFullSong(socket, jid, query, { asDocument: command === 'playdoc', title: command })
      await react('✅')
      const name = track?.title || query
      await sendButtons(socket, jid, {
        text: `🎧 *${name}*`,
        buttons: [
          { id: `.video ${name}`, text: '🎬 Video' },
          { id: `.playdoc ${name}`, text: '📄 As file' },
          { id: `.lyrics ${name}`, text: '📝 Lyrics' }
        ]
      }, { quoted: message }).catch(() => {})
    } catch (error) {
      await react('❌')
      await socket.sendMessage(jid, { text: `❌ Could not get that song.\n> ${error?.message || 'unknown error'}\nTry another name.` }, { quoted: message }).catch(() => {})
    }
  }
}
