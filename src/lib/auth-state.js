'use strict'

// Crash-safe replacement for Baileys' useMultiFileAuthState.
// Baileys writes creds.json in place, so a crash or restart mid-write leaves an empty/corrupt
// file and the bot asks for a new QR. Here every write goes to a temp file, is fsynced and then
// renamed (atomic), and creds.json keeps a .bak copy that is used if the main file is unreadable.
const fs = require('node:fs')
const path = require('node:path')
const { BufferJSON, initAuthCreds, proto } = require('@whiskeysockets/baileys')

const fixName = (name) => String(name).replace(/\//g, '__').replace(/:/g, '-')

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try { fs.writeSync(fd, text); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, file)
}

function readJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    if (!text.trim()) return null
    return JSON.parse(text, BufferJSON.reviver)
  } catch { return null }
}

function cleanupTemps(dir) {
  try { for (const f of fs.readdirSync(dir)) if (f.endsWith('.tmp')) fs.rmSync(path.join(dir, f), { force: true }) } catch {}
}

async function useSafeMultiFileAuthState(folder) {
  fs.mkdirSync(folder, { recursive: true })
  cleanupTemps(folder)
  const credsFile = path.join(folder, 'creds.json')
  const credsBak = path.join(folder, 'creds.json.bak')

  const writeData = (data, name) => {
    const file = path.join(folder, fixName(name))
    const text = JSON.stringify(data, BufferJSON.replacer)
    writeAtomic(file, text)
    if (name === 'creds.json') writeAtomic(credsBak, text)
  }
  const readData = (name) => readJson(path.join(folder, fixName(name)))
  const removeData = (name) => { try { fs.rmSync(path.join(folder, fixName(name)), { force: true }) } catch {} }

  let creds = readJson(credsFile)
  if (!creds) {
    creds = readJson(credsBak)
    if (creds) writeAtomic(credsFile, JSON.stringify(creds, BufferJSON.replacer)) // repaired from backup
  }
  if (!creds) creds = initAuthCreds()

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {}
          for (const id of ids) {
            let value = readData(`${type}-${id}.json`)
            if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value)
            data[id] = value
          }
          return data
        },
        set: async (data) => {
          for (const category of Object.keys(data)) {
            for (const id of Object.keys(data[category])) {
              const value = data[category][id]
              const name = `${category}-${id}.json`
              if (value) writeData(value, name)
              else removeData(name)
            }
          }
        }
      }
    },
    saveCreds: async () => writeData(creds, 'creds.json')
  }
}

module.exports = { useSafeMultiFileAuthState, writeAtomic }
