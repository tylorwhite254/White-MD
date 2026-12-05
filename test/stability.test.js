const test = require('node:test')
const assert = require('node:assert/strict')
const { reconnectDelay, watchdogAction } = require('../src/lib/stability')
const { resolvePublicBase } = require('../src/lib/hosting')

test('reconnect waits grow from 3s and never exceed one minute', () => {
  assert.equal(reconnectDelay(0), 3000)
  assert.equal(reconnectDelay(1), 6000)
  assert.equal(reconnectDelay(2), 12000)
  assert.equal(reconnectDelay(50), 60000)
})

test('a just-accepted pairing code reconnects at once, a session conflict waits longer', () => {
  assert.equal(reconnectDelay(4, { restartRequired: true }), 500)
  assert.equal(reconnectDelay(0, { conflict: true }), 8000)
})

test('watchdog leaves an unpaired or online bot alone', () => {
  assert.equal(watchdogAction({ linked: false, online: false, offlineMs: 9e9, sinceLastForceMs: 9e9 }), 'ok')
  assert.equal(watchdogAction({ linked: true, online: true, offlineMs: 0, sinceLastForceMs: 9e9 }), 'ok')
})

test('watchdog forces a reconnect after 3 minutes offline and a clean restart after 15', () => {
  assert.equal(watchdogAction({ linked: true, online: false, offlineMs: 60000, sinceLastForceMs: 9e9 }), 'ok')
  assert.equal(watchdogAction({ linked: true, online: false, offlineMs: 4 * 60000, sinceLastForceMs: 9e9 }), 'force-reconnect')
  assert.equal(watchdogAction({ linked: true, online: false, offlineMs: 4 * 60000, sinceLastForceMs: 30000 }), 'ok')
  assert.equal(watchdogAction({ linked: true, online: false, offlineMs: 16 * 60000, sinceLastForceMs: 1000 }), 'restart-process')
})

test('Railway public domain is used for the pairing page address', () => {
  assert.equal(resolvePublicBase({ RAILWAY_PUBLIC_DOMAIN: 'white-md.up.railway.app' }, 8080), 'https://white-md.up.railway.app')
})
