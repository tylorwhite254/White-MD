'use strict'

// Rules that keep the bot online for weeks without anyone watching it.

const MAX_RECONNECT_DELAY_MS = 60000

/**
 * How long to wait before reconnect number `attempt` (0 = first try after a drop).
 * The wait doubles each time up to one minute, so an outage is retried forever
 * without hammering WhatsApp, which can get a number temporarily blocked.
 */
function reconnectDelay(attempt = 0, { conflict = false, restartRequired = false } = {}) {
  // WhatsApp asks for an immediate restart right after a pairing code is accepted.
  if (restartRequired) return 500
  const base = conflict ? 8000 : 3000
  const step = Math.max(0, Math.min(Number(attempt) || 0, 6))
  return Math.min(base * 2 ** step, MAX_RECONNECT_DELAY_MS)
}

/**
 * What the watchdog does with a linked bot that has been offline for `offlineMs`.
 * A bot that is still waiting to be paired is never touched.
 */
function watchdogAction({ linked, online, offlineMs, sinceLastForceMs, forceAfterMs = 3 * 60000, exitAfterMs = 15 * 60000 }) {
  if (!linked || online) return 'ok'
  if (offlineMs >= exitAfterMs) return 'restart-process'
  if (offlineMs >= forceAfterMs && sinceLastForceMs >= forceAfterMs) return 'force-reconnect'
  return 'ok'
}

module.exports = { reconnectDelay, watchdogAction, MAX_RECONNECT_DELAY_MS }
