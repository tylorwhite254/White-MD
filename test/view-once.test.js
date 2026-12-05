const test = require('node:test')
const assert = require('node:assert')
const { findViewOnce, findContextInfo } = require('../src/lib/view-once')

test('detects wrapped and flagged view-once media, ignores normal media', () => {
  assert.ok(findViewOnce({ viewOnceMessageV2: { message: { imageMessage: {} } } }))
  assert.ok(findViewOnce({ videoMessage: { viewOnce: true } }))
  assert.equal(findViewOnce({ imageMessage: {} }), null)
})

test('.vv finds the reply even inside disappearing messages', () => {
  const ctx = findContextInfo({ ephemeralMessage: { message: { extendedTextMessage: { contextInfo: { quotedMessage: { imageMessage: {} } } } } } })
  assert.ok(ctx.quotedMessage)
})
