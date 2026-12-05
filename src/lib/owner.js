'use strict'

function numberFromJid(value) {
  return String(value || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '')
}

function isOwner(message, jid, ownerNumber) {
  if (message?.key?.fromMe) return true
  const sender = message?.key?.participant || message?.key?.remoteJid || jid
  const configured = String(ownerNumber || '').replace(/[^0-9]/g, '')
  return Boolean(configured && numberFromJid(sender) === configured)
}

module.exports = { isOwner, numberFromJid }
