'use strict'

const fs = require('node:fs')
const path = require('node:path')

const { createBotArchive } = require('../lib/source-archive')
const { dataPath, PROJECT_ROOT } = require('../lib/storage')

const API_ARCHIVE = path.join(__dirname, '../../assets/White-MD-APIs.zip')
const PLUGIN_ARCHIVE = path.join(__dirname, '../../assets/White-MD-Plugins.zip')

function isOwner(message, jid, ownerNumber) {
  if (message?.key?.fromMe) return true
  const sender = message?.key?.participant || jid
  const senderNumber = String(sender).split(':')[0].split('@')[0]
  return Boolean(ownerNumber && senderNumber === String(ownerNumber).replace(/[^0-9]/g, ''))
}

async function sendArchive({ socket, jid, message, filePath, fileName, caption }) {
  if (!fs.existsSync(filePath)) {
    await socket.sendMessage(jid, { text: `The ${fileName} archive is not available in this deployment.` }, { quoted: message })
    return
  }
  await socket.sendMessage(jid, {
    document: fs.readFileSync(filePath),
    mimetype: 'application/zip',
    fileName,
    caption
  }, { quoted: message })
}

module.exports = {
  command: ['shareapi', 'plugin', 'sharewhitemd'],
  description: 'owner-only API, plugin, or complete White MD source ZIP sharing',

  async execute({ socket, jid, message, command, config }) {
    if (!isOwner(message, jid, config?.ownerNumber)) {
      await socket.sendMessage(jid, { text: 'Only the White MD owner can share API or plugin archives.' }, { quoted: message })
      return
    }

    if (command === 'sharewhitemd') {
      let archive
      try {
        await socket.sendMessage(jid, { text: 'Preparing the complete White MD source ZIP without login sessions, passwords, or downloaded data…' }, { quoted: message })
        archive = await createBotArchive({ root: PROJECT_ROOT, customPluginDir: dataPath('custom-plugins') })
        await sendArchive({ socket, jid, message, filePath: archive.path, fileName: 'White_MD_multisession.zip', caption: 'Complete White MD multi-session bot • sessions and secrets excluded • Tylor White' })
      } finally {
        if (archive?.path) fs.rmSync(archive.path, { force: true })
      }
      return
    }

    if (command === 'shareapi') {
      await sendArchive({
        socket,
        jid,
        message,
        filePath: API_ARCHIVE,
        fileName: 'White-MD-APIs.zip',
        caption: 'White MD API catalog • Tylor White'
      })
      return
    }

    await sendArchive({
      socket,
      jid,
      message,
      filePath: PLUGIN_ARCHIVE,
      fileName: 'White-MD-Plugins.zip',
      caption: 'White MD plugins • Tylor White'
    })
  }
}
