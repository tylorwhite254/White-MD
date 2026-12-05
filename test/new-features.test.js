'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const { installPlugin, listPlugins, normalizeSource, removePlugin } = require('../src/lib/plugin-installer')
const { createBotArchive } = require('../src/lib/source-archive')
const { followChannel, joinGroup, addPrivateContact } = require('../src/lib/connection-automation')
const { createGameApp } = require('../src/game-service')
const addFunctionPlugin = require('../src/plugins/add-function')
const { shouldReplaceDuplicate } = require('../src/lib/plugin-priority')
const { resolvePublicPort, resolvePublicBase } = require('../src/lib/hosting')

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'white-md-new-test-')) }

test('Pterodactyl egg starts the multi-session manager and preserves panel data', () => {
  const egg = JSON.parse(fs.readFileSync(path.join(ROOT, 'egg-white-md.json'), 'utf8'))
  assert.equal(egg.meta.version, 'PTDL_v2')
  assert.match(egg.startup, /npm start/)
  assert.deepEqual(egg.config.startup.includes('WHITE_MD_READY'), true)
  const variables = new Map(egg.variables.map((variable) => [variable.env_variable, variable.default_value]))
  assert.equal(variables.get('DATA_DIR'), '/home/container/data')
  assert.equal(variables.get('MAX_SESSIONS'), '10')
  assert.equal(variables.get('USER_UPLOAD'), '1')
})

test('Pterodactyl allocation port and public address are used by the manager', () => {
  assert.equal(resolvePublicPort({ SERVER_PORT: '25565', PORT: '3000' }), 25565)
  assert.equal(resolvePublicPort({ PORT: '3100' }), 3100)
  assert.equal(resolvePublicPort({}), 3000)
  assert.equal(resolvePublicPort({ SERVER_PORT: '25565', SERVER_IP: '192.0.2.10' }), 25565)
  assert.equal(resolvePublicBase({ SERVER_PORT: '25565', SERVER_IP: '192.0.2.10' }), 'http://192.0.2.10:25565')
  assert.equal(resolvePublicBase({ PUBLIC_BASE_URL: 'https://bot.example/' }), 'https://bot.example')
})

test('tested native play and game-service plugins cannot be replaced by older duplicates', () => {
  assert.equal(shouldReplaceDuplicate({ command: 'play', existingFilename: 'play.js', currentFilename: 'tylor-play.js' }), false)
  assert.equal(shouldReplaceDuplicate({ command: 'play', existingFilename: 'tylor-play.js', currentFilename: 'play.js' }), true)
  assert.equal(shouldReplaceDuplicate({ command: 'games', existingFilename: 'game-service.js', currentFilename: 'games.js' }), false)
  assert.equal(shouldReplaceDuplicate({ command: 'game', existingFilename: 'game-service.js', currentFilename: 'games.js' }), false)
})

test('custom function installer tests, installs, lists and removes a plugin', async (t) => {
  const dir = tempDir(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const source = `module.exports = { command: 'hello', execute: async ({ socket, jid }) => socket.sendMessage(jid, { text: 'Hello' }) }`
  const installed = await installPlugin(source, 'hello', { root: ROOT, customPluginDir: dir })
  assert.equal(installed.command, 'hello')
  assert.deepEqual(listPlugins(dir), ['hello'])
  await installPlugin(source.replace('Hello', 'Hello again'), 'hello', { root: ROOT, customPluginDir: dir })
  assert.match(fs.readFileSync(installed.path, 'utf8'), /Hello again/)
  assert.equal(removePlugin('hello', dir), true)
  assert.equal(fs.existsSync(installed.path), false)
})

test('custom function installer converts export default and rejects broken code without installing it', async (t) => {
  const dir = tempDir(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.match(normalizeSource('export default { command: "ok" }'), /^module\.exports =/)
  await assert.rejects(installPlugin('module.exports = { command: "bad", execute: ( }', 'bad', { root: ROOT, customPluginDir: dir }))
  assert.deepEqual(listPlugins(dir), [])
})

test('addfunc is blocked for non-owners', async () => {
  const replies = []
  await addFunctionPlugin.execute({
    socket: { sendMessage: async (_jid, content) => replies.push(content.text) },
    jid: '254700000001@s.whatsapp.net',
    message: { key: { participant: '254700000001@s.whatsapp.net' } },
    args: ['hello'], command: 'addfunc', config: { ownerNumber: '254700000000' }
  })
  assert.equal(replies[0], 'Only the White MD owner can install functions.')
})

test('shared source ZIP excludes sessions and secrets and includes custom functions', async (t) => {
  const root = tempDir(); t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'data', 'sessions'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'index.js'), '// bot')
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=do-not-share')
  fs.writeFileSync(path.join(root, 'data', 'sessions', 'creds.json'), '{}')
  fs.writeFileSync(path.join(root, 'node_modules', 'x', 'index.js'), 'x')
  const custom = path.join(root, 'custom'); fs.mkdirSync(custom)
  fs.writeFileSync(path.join(custom, 'hello.js'), '// custom')
  const archive = await createBotArchive({ root, customPluginDir: custom })
  t.after(() => fs.rmSync(archive.path, { force: true }))
  const entries = execFileSync('unzip', ['-Z1', archive.path], { encoding: 'utf8' }).trim().split('\n')
  assert.ok(entries.includes('White_MD_fixed_v17/src/index.js'))
  assert.ok(entries.includes('White_MD_fixed_v17/src/plugins/custom-hello.js'))
  assert.ok(!entries.some((entry) => entry.includes('/.env') || entry.includes('/data/') || entry.includes('/node_modules/')))
})

test('auto-follow resolves a public channel invite and follows the returned JID', async () => {
  const calls = []
  const socket = {
    newsletterMetadata: async (type, key) => { calls.push([type, key]); return { id: '120363401194818136' } },
    newsletterFollow: async (jid) => calls.push(['follow', jid])
  }
  const result = await followChannel(socket, { url: 'https://whatsapp.com/channel/ABC123' })
  assert.equal(result.jid, '120363401194818136@newsletter')
  assert.deepEqual(calls, [['invite', 'ABC123'], ['follow', '120363401194818136@newsletter']])
})

test('auto-join does not rejoin a group the account is already in', async () => {
  let accepted = false
  const socket = {
    groupGetInviteInfo: async () => ({ id: '123@g.us' }),
    groupFetchAllParticipating: async () => ({ '123@g.us': { id: '123@g.us' } }),
    groupAcceptInvite: async () => { accepted = true }
  }
  const result = await joinGroup(socket, 'https://chat.whatsapp.com/InviteCode')
  assert.equal(result.alreadyJoined, true)
  assert.equal(accepted, false)
})

test('auto-add sends the group invite when WhatsApp rejects a direct add', async () => {
  const sent = []
  const socket = {
    groupParticipantsUpdate: async () => [{ status: '403' }],
    sendMessage: async (jid, content) => sent.push({ jid, text: content.text })
  }
  const result = await addPrivateContact(socket, {
    message: { key: {} }, jid: '254700000001@s.whatsapp.net', groupJid: '123@g.us',
    invite: 'https://chat.whatsapp.com/InviteCode', notice: 'Welcome', channelUrl: 'https://whatsapp.com/channel/ABC123'
  })
  assert.equal(result.inviteSent, true)
  assert.match(sent[0].text, /https:\/\/chat\.whatsapp\.com\/InviteCode/)
})

test('game service requires its private token and returns the repaired legal catalogue', async (t) => {
  const app = createGameApp({ publicBase: 'https://bot.example', token: 'test-token', dataDir: tempDir() })
  const server = app.listen(0, '127.0.0.1')
  t.after(() => server.close())
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const denied = await fetch(`${base}/api/games`)
  assert.equal(denied.status, 401)
  const response = await fetch(`${base}/api/games`, { headers: { 'x-game-token': 'test-token' } })
  const data = await response.json()
  assert.equal(response.status, 200)
  assert.ok(data.games.some((game) => game.id === 'supertuxkart' && game.file.includes('SuperTuxKart-1.5-linux-x86_64.tar.gz')))
  assert.ok(data.games.every((game) => game.downloadUrl.startsWith('https://bot.example/api/download/')))
})

test('auto-follow falls back to the channel link when the configured JID fails', async () => {
  const follows = []
  const socket = {
    newsletterMetadata: async () => ({ id: '999' }),
    newsletterFollow: async (jid) => { follows.push(jid); if (jid === '111@newsletter') throw new Error('not-found') }
  }
  const result = await followChannel(socket, { jid: '111@newsletter', url: 'https://whatsapp.com/channel/ABC', attempts: 1, delayMs: 1 })
  assert.equal(result.jid, '999@newsletter')
  assert.deepEqual(follows, ['111@newsletter', '999@newsletter'])
})

test('auto-follow treats an unparseable WhatsApp reply as a successful follow', async () => {
  const socket = { newsletterFollow: async () => { throw new Error('unexpected response structure') } }
  const result = await followChannel(socket, { jid: '111@newsletter' })
  assert.equal(result.ok, true)
})
