'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createPairing, formatCode, isLinked, numberProblem } = require('../src/lib/pairing')

const fakeSocket = (impl) => {
  const calls = []
  return { calls, requestPairingCode: async (number) => { calls.push(number); return impl(number, calls.length) } }
}

test('a code is only requested after WhatsApp says the connection is ready', async () => {
  const pairing = createPairing()
  const socket = fakeSocket(() => 'ABCD1234')
  pairing.attach(socket)
  const pending = pairing.request('254712345678')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(socket.calls.length, 0)
  pairing.markReady(socket)
  assert.deepEqual(await pending, { ok: true, code: 'ABCD-1234', number: '254712345678' })
  assert.deepEqual(socket.calls, ['254712345678'])
})

test('asking before the connection is ready gives "not ready" instead of a broken code', async () => {
  const pairing = createPairing()
  const socket = fakeSocket(() => 'ABCD1234')
  pairing.attach(socket)
  assert.deepEqual(await pairing.request('254712345678', { waitMs: 40 }), { ok: false, reason: 'not-ready' })
  assert.equal(socket.calls.length, 0)
})

test('the same number asking again gets the same code, not "busy"', async () => {
  const pairing = createPairing()
  const socket = fakeSocket((_n, count) => `CODE000${count}`)
  pairing.attach(socket)
  pairing.markReady(socket)
  const first = await pairing.request('254712345678')
  const second = await pairing.request('+254 712 345 678')
  assert.equal(second.code, first.code)
  assert.equal(second.reused, true)
  assert.equal(socket.calls.length, 1)
})

test('after a reconnect the new connection is asked, never the closed one', async () => {
  const pairing = createPairing()
  const old = fakeSocket(() => 'OLDCODE1')
  const fresh = fakeSocket(() => 'NEWCODE1')
  pairing.attach(old)
  pairing.markReady(old)
  pairing.detach(old)
  pairing.attach(fresh)
  pairing.markReady(fresh)
  const result = await pairing.request('254712345678')
  assert.equal(result.code, 'NEWC-ODE1')
  assert.equal(old.calls.length, 0)
})

test('a failed request is retried once and then reported', async () => {
  const pairing = createPairing({ retryDelayMs: 5 })
  const flaky = fakeSocket((_n, count) => { if (count === 1) throw new Error('Connection Closed'); return 'GOOD1234' })
  pairing.attach(flaky)
  pairing.markReady(flaky)
  assert.equal((await pairing.request('254712345678')).code, 'GOOD-1234')

  const dead = fakeSocket(() => { throw new Error('rate-overlimit') })
  pairing.attach(dead)
  pairing.markReady(dead)
  const failed = await pairing.request('254712345678')
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'request-failed')
  assert.equal(dead.calls.length, 2)
})

test('numbers in local format (leading 0) or of the wrong length are refused', async () => {
  const pairing = createPairing()
  const socket = fakeSocket(() => 'ABCD1234')
  pairing.attach(socket)
  pairing.markReady(socket)
  assert.equal((await pairing.request('0712345678')).reason, 'invalid-number')
  assert.equal((await pairing.request('12345')).reason, 'invalid-number')
  assert.equal(numberProblem('254712345678'), '')
  assert.equal(socket.calls.length, 0)
})

test('an already linked bot refuses a new code', async () => {
  const pairing = createPairing()
  const socket = fakeSocket(() => 'ABCD1234')
  pairing.attach(socket, { isRegistered: () => true })
  pairing.markReady(socket)
  assert.equal((await pairing.request('254712345678')).reason, 'already-registered')
})

test('a session only counts as linked once WhatsApp confirmed the device', () => {
  assert.equal(isLinked({ registered: true, me: { id: '254712345678@s.whatsapp.net' } }), false)
  assert.equal(isLinked({ me: { id: '254712345678:3@s.whatsapp.net' }, account: {} }), true)
  assert.equal(isLinked({}), false)
  assert.equal(formatCode('abcd1234'), 'ABCD-1234')
})
