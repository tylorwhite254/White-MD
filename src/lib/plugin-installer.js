'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')

const MAX_SOURCE_BYTES = 200 * 1024

function normalizeCommand(value) {
  const command = String(value || '').trim().toLowerCase().replace(/^\.+/, '')
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(command)) throw new Error('Use a command name of 1-32 letters, numbers, _ or -, starting with a letter.')
  return command
}

function normalizeSource(source) {
  let text = Buffer.isBuffer(source) ? source.toString('utf8') : String(source || '')
  if (!text.trim()) throw new Error('No JavaScript source was supplied.')
  if (Buffer.byteLength(text) > MAX_SOURCE_BYTES) throw new Error('The plugin is larger than the 200 KB limit.')
  if (text.includes('\u0000')) throw new Error('The source contains invalid binary data.')
  // Small compatibility fix for the most common ES-module plugin export.
  text = text.replace(/(^|\n)\s*export\s+default\s+/g, '$1module.exports = ')
  if (/^\s*import\s/m.test(text) || /^\s*export\s+(const|let|var|function|async|\{)/m.test(text)) {
    throw new Error('Use CommonJS require/module.exports, or a single "export default { ... }" plugin. Named imports/exports are not auto-converted.')
  }
  return `${text.trim()}\n`
}

function runNode(args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, {
      cwd: options.cwd,
      timeout: options.timeout || 12000,
      maxBuffer: 1024 * 1024,
      env: {
        PATH: process.env.PATH || '',
        NODE_PATH: path.join(options.root, 'node_modules'),
        NODE_ENV: 'test'
      }
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || stdout || error.message).trim().slice(-2500)
        reject(new Error(detail || 'Plugin test failed'))
        return
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

async function testPluginSource(source, commandName, { root }) {
  const command = normalizeCommand(commandName)
  const normalized = normalizeSource(source)
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'white-md-plugin-test-'))
  const candidate = path.join(tempDir, `${command}.js`)
  try {
    fs.writeFileSync(candidate, normalized, { mode: 0o600 })
    await runNode(['--check', candidate], { root, cwd: tempDir })
    const result = await runNode([path.join(root, 'src/lib/plugin-smoke-test.js'), candidate, command], { root, cwd: tempDir })
    return { source: normalized, report: JSON.parse(result.stdout) }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

async function installPlugin(source, commandName, { root, customPluginDir }) {
  const command = normalizeCommand(commandName)
  const tested = await testPluginSource(source, command, { root })
  fs.mkdirSync(customPluginDir, { recursive: true })
  const target = path.join(customPluginDir, `${command}.js`)
  const temporary = `${target}.${process.pid}.tmp`
  fs.writeFileSync(temporary, tested.source, { mode: 0o600 })
  fs.renameSync(temporary, target)
  return { command, path: target, report: tested.report }
}

function listPlugins(customPluginDir) {
  if (!fs.existsSync(customPluginDir)) return []
  return fs.readdirSync(customPluginDir)
    .filter((name) => /^[a-z0-9_-]+\.js$/.test(name))
    .map((name) => name.slice(0, -3))
    .sort()
}

function removePlugin(commandName, customPluginDir) {
  const command = normalizeCommand(commandName)
  const target = path.join(customPluginDir, `${command}.js`)
  if (!fs.existsSync(target)) return false
  fs.rmSync(target, { force: true })
  return true
}

module.exports = { MAX_SOURCE_BYTES, installPlugin, listPlugins, normalizeCommand, normalizeSource, removePlugin, testPluginSource }
