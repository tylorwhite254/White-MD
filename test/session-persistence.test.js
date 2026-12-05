const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { useSafeMultiFileAuthState } = require('../src/lib/auth-state')

test('login survives a creds.json corrupted by a crash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'))
  const first = await useSafeMultiFileAuthState(dir)
  first.state.creds.registered = true
  await first.saveCreds()
  const id = first.state.creds.noiseKey.public.toString('hex')
  fs.writeFileSync(path.join(dir, 'creds.json'), '') // simulate crash mid-write
  const second = await useSafeMultiFileAuthState(dir)
  assert.strictEqual(second.state.creds.registered, true)
  assert.strictEqual(second.state.creds.noiseKey.public.toString('hex'), id)
})
