'use strict'
// Hands out WhatsApp pairing codes safely.
// - Waits until WhatsApp is actually ready before asking (asking too early is the usual cause
//   of "could not generate a code").
// - Always asks the connection that is live right now, never an older, closed one.
// - Gives the same code back if the same number asks again while it is still valid,
//   instead of answering "busy".

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function cleanNumber(value) {
  return String(value || '').replace(/[^0-9]/g, '')
}

// Returns '' when the number is fine, or a short reason when it is not.
function numberProblem(number) {
  if (number.length < 7 || number.length > 15) return 'length'
  if (number.startsWith('0')) return 'leading-zero'
  return ''
}

function formatCode(code) {
  const clean = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean
}

function createPairing({ readyTimeoutMs = 45000, reuseMs = 100000, retryDelayMs = 2000, onError = () => {} } = {}) {
  let current = null

  function release(slot) {
    if (!slot) return
    for (const waiter of slot.waiters.splice(0)) waiter(false)
  }

  function attach(socket, { isRegistered = () => false } = {}) {
    release(current)
    current = { socket, ready: false, waiters: [], isRegistered, last: null, inFlight: null }
  }

  function detach(socket) {
    if (!current || (socket && current.socket !== socket)) return
    release(current)
    current = null
  }

  function markReady(socket) {
    if (!current || current.socket !== socket || current.ready) return
    current.ready = true
    for (const waiter of current.waiters.splice(0)) waiter(true)
  }

  async function waitForSlot(ms) {
    const end = Date.now() + ms
    while (!current && Date.now() < end) await sleep(Math.min(250, Math.max(10, end - Date.now())))
    return current
  }

  function waitReady(slot, ms) {
    if (slot.ready) return Promise.resolve(true)
    return new Promise((resolve) => {
      const waiter = (ok) => { clearTimeout(timer); resolve(ok) }
      const timer = setTimeout(() => {
        const index = slot.waiters.indexOf(waiter)
        if (index >= 0) slot.waiters.splice(index, 1)
        resolve(false)
      }, ms)
      slot.waiters.push(waiter)
    })
  }

  async function request(phone, { waitMs = readyTimeoutMs } = {}) {
    const number = cleanNumber(phone)
    const problem = numberProblem(number)
    if (problem) return { ok: false, reason: 'invalid-number', detail: problem }

    const started = Date.now()
    const slot = await waitForSlot(waitMs)
    if (!slot) return { ok: false, reason: 'not-ready' }
    if (slot.isRegistered()) return { ok: false, reason: 'already-registered' }
    if (slot.inFlight) {
      if (slot.inFlight.number === number) return slot.inFlight.promise
      return { ok: false, reason: 'busy' }
    }
    if (slot.last && slot.last.number === number && Date.now() - slot.last.at < reuseMs) {
      return { ok: true, code: slot.last.code, number, reused: true }
    }

    const promise = (async () => {
      const left = Math.max(0, waitMs - (Date.now() - started))
      if (!(await waitReady(slot, left)) || current !== slot) return { ok: false, reason: 'not-ready' }
      if (slot.isRegistered()) return { ok: false, reason: 'already-registered' }
      let lastError = null
      for (let attempt = 0; attempt < 2; attempt++) {
        if (current !== slot) return { ok: false, reason: 'not-ready' }
        try {
          const code = formatCode(await slot.socket.requestPairingCode(number))
          if (!code) throw new Error('WhatsApp returned an empty pairing code')
          slot.last = { number, code, at: Date.now() }
          return { ok: true, code, number }
        } catch (error) {
          lastError = error
          onError(error)
          if (attempt === 0) await sleep(retryDelayMs)
        }
      }
      return { ok: false, reason: 'request-failed', detail: lastError?.message || '' }
    })()

    slot.inFlight = { number, promise }
    try {
      return await promise
    } finally {
      if (slot.inFlight?.promise === promise) slot.inFlight = null
    }
  }

  return { attach, detach, markReady, request, isReady: () => Boolean(current?.ready) }
}

// A session counts as linked only when WhatsApp has confirmed the device.
// (The "registered" flag alone is set too early and stays set after a failed link.)
function isLinked(creds) {
  return Boolean(creds?.me?.id && creds?.account)
}

module.exports = { createPairing, cleanNumber, numberProblem, formatCode, isLinked }
