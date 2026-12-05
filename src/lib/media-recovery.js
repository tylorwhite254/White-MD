'use strict'

const { downloadContentFromMessage } = require('@whiskeysockets/baileys')

const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage']
const MEDIA = {
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document'
}

function unwrapContent(message) {
  let current = message || {}
  let wasViewOnce = false
  for (let i = 0; i < 8; i += 1) {
    const wrapper = WRAPPERS.find((name) => current?.[name]?.message)
    if (!wrapper) break
    if (wrapper.startsWith('viewOnce')) wasViewOnce = true
    current = current[wrapper].message
  }
  return { content: current || {}, wasViewOnce }
}

function findMedia(message) {
  const { content, wasViewOnce } = unwrapContent(message)
  const type = Object.keys(MEDIA).find((name) => content[name])
  if (!type) return null
  return { type, media: content[type], wasViewOnce }
}

function containsViewOnce(message) {
  const found = findMedia(message)
  return Boolean(found && (found.wasViewOnce || found.media?.viewOnce === true))
}

function mediaType(message) {
  return findMedia(message)?.type || null
}

async function downloadMedia(found) {
  const stream = await downloadContentFromMessage(found.media, MEDIA[found.type])
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function buildPayload(found, buffer, caption = '') {
  const payload = {}
  if (found.type === 'imageMessage') payload.image = buffer
  if (found.type === 'videoMessage') payload.video = buffer
  if (found.type === 'audioMessage') {
    payload.audio = buffer
    payload.ptt = Boolean(found.media.ptt)
    payload.mimetype = found.media.mimetype || 'audio/ogg; codecs=opus'
  }
  if (found.type === 'documentMessage') {
    payload.document = buffer
    payload.fileName = found.media.fileName || 'white-md-file'
    payload.mimetype = found.media.mimetype || 'application/octet-stream'
  }
  const text = [caption, found.media.caption].filter(Boolean).join('\n\n')
  if (text && found.type !== 'audioMessage') payload.caption = text
  return payload
}

async function recoverMedia(message, caption = '') {
  const found = findMedia(message?.message || message)
  if (!found) return null
  const buffer = await downloadMedia(found)
  return { found, payload: buildPayload(found, buffer, caption) }
}

module.exports = { unwrapContent, findMedia, containsViewOnce, mediaType, downloadMedia, buildPayload, recoverMedia }
