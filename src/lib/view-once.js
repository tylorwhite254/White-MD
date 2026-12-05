'use strict'

const { downloadContentFromMessage } = require('@whiskeysockets/baileys')

const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage']
const MEDIA = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document' }

function unwrap(message) {
  let current = message || {}
  let wasViewOnce = false
  for (let i = 0; i < 6; i += 1) {
    const key = WRAPPERS.find((name) => current?.[name]?.message)
    if (!key) break
    if (key.startsWith('viewOnce')) wasViewOnce = true
    current = current[key].message
  }
  return { content: current || {}, wasViewOnce }
}

// Returns { type, media } for view-once media, or null.
function findViewOnce(message, { requireFlag = true } = {}) {
  const { content, wasViewOnce } = unwrap(message)
  const type = Object.keys(MEDIA).find((name) => content[name])
  if (!type) return null
  const media = content[type]
  if (requireFlag && !wasViewOnce && !media.viewOnce) return null
  return { type, media }
}

// Finds the contextInfo of any message type (text, image caption, ephemeral...).
function findContextInfo(message) {
  const { content } = unwrap(message)
  for (const value of Object.values(content || {})) {
    if (value && typeof value === 'object' && value.contextInfo) return value.contextInfo
  }
  return null
}

async function downloadViewOnce({ type, media }) {
  const stream = await downloadContentFromMessage(media, MEDIA[type])
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

function buildPayload({ type, media }, buffer, caption) {
  const payload = {}
  if (type === 'imageMessage') payload.image = buffer
  if (type === 'videoMessage') payload.video = buffer
  if (type === 'audioMessage') { payload.audio = buffer; payload.ptt = Boolean(media.ptt); payload.mimetype = media.mimetype || 'audio/ogg; codecs=opus' }
  if (type === 'documentMessage') { payload.document = buffer; payload.fileName = media.fileName || 'white-md-file'; payload.mimetype = media.mimetype || 'application/octet-stream' }
  const text = [caption, media.caption].filter(Boolean).join('\n\n')
  if (text && type !== 'audioMessage') payload.caption = text
  return payload
}

module.exports = { unwrap, findViewOnce, findContextInfo, downloadViewOnce, buildPayload }
