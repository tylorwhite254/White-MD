'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const archiver = require('archiver')

const BLOCKED = new Set(['.git', '.env', 'node_modules', 'data', 'auth_info', 'downloads', '.cache', '.DS_Store'])

function walk(root, current = root, files = []) {
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    if (BLOCKED.has(entry.name) || entry.name.endsWith('.log')) continue
    const absolute = path.join(current, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) walk(root, absolute, files)
    else if (entry.isFile()) files.push(absolute)
  }
  return files
}

async function createBotArchive({ root, customPluginDir }) {
  const outputPath = path.join(os.tmpdir(), `white-md-${process.pid}-${crypto.randomBytes(5).toString('hex')}.zip`)
  const output = fs.createWriteStream(outputPath)
  const archive = archiver('zip', { zlib: { level: 9 } })
  const completed = new Promise((resolve, reject) => {
    output.on('close', resolve)
    output.on('error', reject)
    archive.on('error', reject)
  })
  archive.pipe(output)

  for (const file of walk(root)) {
    const relative = path.relative(root, file).split(path.sep).join('/')
    archive.file(file, { name: `White_MD_fixed_v17/${relative}` })
  }

  if (customPluginDir && fs.existsSync(customPluginDir)) {
    for (const name of fs.readdirSync(customPluginDir).filter((name) => /^[a-z0-9_-]+\.js$/.test(name))) {
      archive.file(path.join(customPluginDir, name), { name: `White_MD_fixed_v17/src/plugins/custom-${name}` })
    }
  }

  await archive.finalize()
  await completed
  return { path: outputPath, size: fs.statSync(outputPath).size }
}

module.exports = { createBotArchive, walk }
