'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'white-md-antilink-test-'))
process.env.GROUP_SETTINGS_FILE = path.join(tempDir, 'group-settings.json')

const { enforceAntiLinks } = require('../src/lib/anti-links')
const antiLinkPlugin = require('../src/plugins/anti-links')
const { updateGroupSettings } = require('../src/lib/group-settings')

const GROUP = '120363000000000000@g.us'
const ADMIN_PHONE = '254700000001@s.whatsapp.net'
const ADMIN_LID = '111111111111111@lid'
const BOT_PHONE = '254700000009@s.whatsapp.net'
const BOT_LID = '999999999999999@lid'

function enabledSettings() {
  updateGroupSettings(GROUP, {
    antiLinks: { general: { enabled: true, action: 'delete' } }
  })
}

function makeSocket({ participants, sent = [], removed = [] } = {}) {
  return {
    user: { id: '254700000009:7@s.whatsapp.net', lid: BOT_LID },
    groupMetadata: async () => ({ participants }),
    sendMessage: async (jid, content) => sent.push({ jid, content }),
    groupParticipantsUpdate: async (jid, users, action) => removed.push({ jid, users, action })
  }
}

function linkMessage(participant, participantAlt) {
  return {
    key: {
      remoteJid: GROUP,
      participant,
      ...(participantAlt ? { participantAlt } : {}),
      id: 'MESSAGE_ID',
      fromMe: false
    },
    message: { extendedTextMessage: { text: 'Look at https://example.com/page' } }
  }
}

test.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))

test('antilink exempts an admin whose message uses a LID and metadata uses a phone JID', async () => {
  enabledSettings()
  const sent = []
  const socket = makeSocket({
    sent,
    participants: [
      { id: ADMIN_PHONE, lid: ADMIN_LID, admin: 'admin' },
      { id: BOT_PHONE, admin: 'admin' }
    ]
  })
  const handled = await enforceAntiLinks({
    socket,
    message: linkMessage(ADMIN_LID),
    jid: GROUP,
    text: 'Look at https://example.com/page',
    config: { ownerNumber: '254700000000', prefix: '.' }
  })
  assert.equal(handled, false)
  assert.equal(sent.length, 0)
})

test('antilink exempts an admin identified only by participantAlt and removes a device suffix', async () => {
  enabledSettings()
  const sent = []
  const socket = makeSocket({
    sent,
    participants: [
      { id: ADMIN_PHONE, admin: 'superadmin' },
      { id: BOT_PHONE, admin: 'admin' }
    ]
  })
  const handled = await enforceAntiLinks({
    socket,
    message: linkMessage(ADMIN_LID, '254700000001:12@s.whatsapp.net'),
    jid: GROUP,
    text: 'https://example.com',
    config: { ownerNumber: '254700000000', prefix: '.' }
  })
  assert.equal(handled, false)
  assert.equal(sent.length, 0)
})

test('antilink still deletes a regular member link and recognizes the bot through its LID', async () => {
  enabledSettings()
  const sent = []
  const socket = makeSocket({
    sent,
    participants: [
      { id: '254700000002@s.whatsapp.net', lid: '222222222222222@lid' },
      { id: BOT_LID, phoneNumber: BOT_PHONE, admin: 'admin' }
    ]
  })
  const handled = await enforceAntiLinks({
    socket,
    message: linkMessage('222222222222222@lid'),
    jid: GROUP,
    text: 'https://example.com',
    config: { ownerNumber: '254700000000', prefix: '.' }
  })
  assert.equal(handled, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].content.delete.id, 'MESSAGE_ID')
})

test('antilink setup accepts a LID admin and enables protection', async () => {
  const sent = []
  const socket = makeSocket({
    sent,
    participants: [
      { id: ADMIN_PHONE, lid: ADMIN_LID, admin: 'admin' },
      { id: BOT_LID, phoneNumber: BOT_PHONE, admin: 'admin' }
    ]
  })
  await antiLinkPlugin.execute({
    socket,
    jid: GROUP,
    args: ['on', 'delete'],
    command: 'antilink',
    message: { key: { remoteJid: GROUP, participant: ADMIN_LID } },
    config: { ownerNumber: '254700000000' }
  })
  assert.match(sent[0].content.text, /enabled with delete/)
  assert.equal(sent.some(({ content }) => /Only group admins/.test(content.text || '')), false)
})

test('antilink setup still rejects a regular group member', async () => {
  const sent = []
  const socket = makeSocket({
    sent,
    participants: [
      { id: '254700000002@s.whatsapp.net', lid: '222222222222222@lid' },
      { id: BOT_PHONE, admin: 'admin' }
    ]
  })
  await antiLinkPlugin.execute({
    socket,
    jid: GROUP,
    args: ['on'],
    command: 'antilink',
    message: { key: { remoteJid: GROUP, participant: '222222222222222@lid' } },
    config: { ownerNumber: '254700000000' }
  })
  assert.match(sent[0].content.text, /Only group admins/)
})
