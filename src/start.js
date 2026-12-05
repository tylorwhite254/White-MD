// Picks how White MD runs. BOT_MODE=multi runs the web-pairing manager (Render);
// anything else runs a single bot that pairs from the panel console.
// The WhatsApp library can only be loaded by Node.js 22.12+ (or 20.19+). Say so clearly instead of crashing.
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 20 || (major === 20 && minor < 19) || (major === 21) || (major === 22 && minor < 12)) {
  console.error(`[WHITE MD] Node.js ${process.versions.node} is too old for this bot. On Pterodactyl choose the "Node.js 22" image in the Startup tab, then restart.`)
  process.exit(1)
}
const mode = String(process.env.BOT_MODE || 'panel').trim().toLowerCase()
if (mode === 'multi' || mode === 'web') require('./manager.js')
else require('./index.js')
