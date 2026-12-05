'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { groupAccess } = require('../src/lib/group-admin')

const sock = (participants, user = { id: '254700000001:5@s.whatsapp.net', lid: '99887766:5@lid' }) => {
  let calls = 0
  return { user, calls: () => calls, groupMetadata: async () => { calls++; return { subject: 'g', participants } } }
}
const msg = (participant, fromMe = false) => ({ key: { remoteJid: 'x@g.us', participant, fromMe } })

test('bot admin is detected through its hidden (LID) id', async () => {
  const s = sock([{ id: '99887766@lid', admin: 'admin' }])
  const a = await groupAccess({ socket: s, jid: 'x@g.us', message: msg('1@s.whatsapp.net'), config: {} })
  assert.equal(a.botIsAdmin, true)
})

test('owner who runs the bot on their own number makes the bot admin when promoted', async () => {
  const s = sock([{ id: '11@lid', phoneNumber: '254700000001@s.whatsapp.net', admin: 'admin' }], { id: '254700000001:5@s.whatsapp.net' })
  const a = await groupAccess({ socket: s, jid: 'x@g.us', message: msg('254700000001@s.whatsapp.net', true), config: { ownerNumber: '254700000001' } })
  assert.equal(a.botIsAdmin, true)
  assert.equal(a.senderIsOwner, true)
})

test('fresh group info is read on every command so a new promotion counts immediately', async () => {
  const people = [{ id: '99887766@lid', admin: null }]
  const s = sock(people)
  const args = { socket: s, jid: 'x@g.us', message: msg('1@s.whatsapp.net'), config: {} }
  assert.equal((await groupAccess(args)).botIsAdmin, false)
  people[0].admin = 'admin'
  assert.equal((await groupAccess(args)).botIsAdmin, true)
  assert.equal(s.calls(), 2)
})

test('a plain member is not treated as admin', async () => {
  const s = sock([{ id: '5@s.whatsapp.net', admin: null }])
  const a = await groupAccess({ socket: s, jid: 'x@g.us', message: msg('5@s.whatsapp.net'), config: { ownerNumber: '1' } })
  assert.equal(a.senderIsAdmin, false)
  assert.equal(a.senderIsOwner, false)
})

test('the owner is recognised in a group that hides phone numbers', async () => {
  const s = sock([{ id: '555000111@lid', jid: '254711111111@s.whatsapp.net', admin: null }])
  const a = await groupAccess({ socket: s, jid: 'x@g.us', message: msg('555000111@lid'), config: { ownerNumber: '254711111111' } })
  assert.equal(a.senderIsOwner, true)
  assert.equal(a.senderIsAdmin, false)
})

const groupPlugin = require('../src/plugins/group')
const groupPlus = require('../src/plugins/group-plus')

function adminSocket(participants, updateResult) {
  const sent = []
  const updates = []
  return {
    sent, updates,
    user: { id: '254700000001:5@s.whatsapp.net', lid: '99887766:5@lid' },
    groupMetadata: async () => ({ subject: 'g', participants }),
    sendMessage: async (jid, content) => { sent.push(content) },
    groupParticipantsUpdate: async (jid, targets, action) => { updates.push({ targets, action }); return updateResult ? updateResult(targets) : targets.map((t) => ({ jid: t, status: '200' })) },
    groupInviteCode: async () => 'INVITECODE'
  }
}
const people = [
  { id: '99887766@lid', admin: 'admin' },
  { id: '111@lid', jid: '254722222222@s.whatsapp.net', admin: 'admin' },
  { id: '222@lid', jid: '254733333333@s.whatsapp.net', admin: null }
]
const run = (plugin, socket, command, args, message) => plugin.execute({ socket, jid: 'x@g.us', args, command, prefix: '.', message, config: { ownerNumber: '254700000001' } })

test('.kick removes the mentioned member (WhatsApp only accepts "remove")', async () => {
  const s = adminSocket(people)
  const message = { key: { remoteJid: 'x@g.us', participant: '111@lid' }, message: { extendedTextMessage: { text: '.kick @222', contextInfo: { mentionedJid: ['222@lid'] } } } }
  await run(groupPlugin, s, 'kick', ['@222'], message)
  assert.deepEqual(s.updates, [{ targets: ['222@lid'], action: 'remove' }])
  assert.match(s.sent.at(-1).text, /Removed/)
})

test('.kick works by replying to a message and never removes the bot itself', async () => {
  const s = adminSocket(people)
  const reply = (participant) => ({ key: { remoteJid: 'x@g.us', participant: '111@lid' }, message: { extendedTextMessage: { text: '.kick', contextInfo: { stanzaId: 'ABC', participant } } } })
  await run(groupPlugin, s, 'kick', [], reply('222@lid'))
  assert.deepEqual(s.updates, [{ targets: ['222@lid'], action: 'remove' }])
  await run(groupPlugin, s, 'kick', [], reply('99887766@lid'))
  assert.equal(s.updates.length, 1)
})

test('a member who is not an admin cannot use admin commands', async () => {
  const s = adminSocket(people)
  const message = { key: { remoteJid: 'x@g.us', participant: '222@lid' }, message: { extendedTextMessage: { text: '.kick', contextInfo: { mentionedJid: ['111@lid'] } } } }
  await run(groupPlugin, s, 'kick', ['@111'], message)
  await run(groupPlus, s, 'lock', [], message)
  assert.equal(s.updates.length, 0)
  assert.match(s.sent[0].text, /Only group admins/)
  assert.match(s.sent[1].text, /Only group admins/)
})

test('.add explains a privacy refusal and offers the invite link', async () => {
  const s = adminSocket(people, (targets) => targets.map((t) => ({ jid: t, status: '403' })))
  const message = { key: { remoteJid: 'x@g.us', participant: '111@lid' }, message: { conversation: '.add 254744444444' } }
  await run(groupPlugin, s, 'add', ['254744444444'], message)
  assert.deepEqual(s.updates, [{ targets: ['254744444444@s.whatsapp.net'], action: 'add' }])
  assert.match(s.sent.at(-1).text, /does not allow being added/)
  assert.match(s.sent.at(-1).text, /chat\.whatsapp\.com\/INVITECODE/)
})

test('timed open/close accepts minutes, hours and seconds up to a day', () => {
  assert.equal(groupPlus.parseDuration('30'), 30 * 60000)
  assert.equal(groupPlus.parseDuration('2h'), 2 * 3600000)
  assert.equal(groupPlus.parseDuration('45s'), 45000)
  assert.equal(groupPlus.parseDuration('25h'), 0)
  assert.equal(groupPlus.parseDuration('soon'), 0)
})

const { findBadWord } = require('../src/lib/bad-words')
test('banned words match whole words only', () => {
  assert.equal(findBadWord('you are a FOOL!', ['fool']), 'FOOL')
  assert.equal(findBadWord('that was foolish', ['fool']), '')
  assert.equal(findBadWord('hello', []), '')
})
