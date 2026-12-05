'use strict'

function validPort(value) {
  const port = Number(value)
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null
}

// Pterodactyl/Wings supplies SERVER_PORT. It must win over a stale PORT value
// from .env so the manager listens on the server's actual allocation.
function resolvePublicPort(env = process.env) {
  return validPort(env.SERVER_PORT) || validPort(env.PORT) || 3000
}

function resolvePublicBase(env = process.env, port = resolvePublicPort(env)) {
  const configured = env.GAME_PUBLIC_BASE || env.PUBLIC_BASE_URL || env.RENDER_EXTERNAL_URL
  if (configured) return String(configured).replace(/\/$/, '')
  // Railway gives every service with a public domain this variable.
  if (env.RAILWAY_PUBLIC_DOMAIN) return `https://${String(env.RAILWAY_PUBLIC_DOMAIN).replace(/^https?:\/\//, '').replace(/\/$/, '')}`
  if (env.SERVER_IP) return `http://${env.SERVER_IP}:${port}`
  return `http://localhost:${port}`
}

module.exports = { resolvePublicPort, resolvePublicBase, validPort }
