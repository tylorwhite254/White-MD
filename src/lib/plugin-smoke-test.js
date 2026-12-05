'use strict'

// Runs in a short-lived child process with a sanitized environment. Loading a
// plugin proves its syntax and exports are usable without starting WhatsApp.
const file = process.argv[2]
const expected = String(process.argv[3] || '').toLowerCase()
try {
  const exported = require(file)
  const plugin = exported?.default && typeof exported.default === 'object' ? exported.default : exported
  const commands = [
    ...(Array.isArray(plugin?.command) ? plugin.command : [plugin?.command]),
    ...(Array.isArray(plugin?.aliases) ? plugin.aliases : [])
  ].filter((value) => typeof value === 'string').map((value) => value.toLowerCase())
  if (!commands.includes(expected)) throw new Error(`Plugin must export command or alias "${expected}"`)
  if (typeof plugin.execute !== 'function' && typeof plugin.handler !== 'function') {
    throw new Error('Plugin must export an execute(context) or handler function')
  }
  process.stdout.write(JSON.stringify({ ok: true, commands }))
} catch (error) {
  process.stderr.write(String(error?.stack || error))
  process.exitCode = 1
}
