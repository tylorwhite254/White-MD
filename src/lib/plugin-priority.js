'use strict'

const PREFERRED_FILES = new Map([
  ['play', 'play.js'],
  ['games', 'game-service.js'],
  ['game', 'game-service.js']
])

function shouldReplaceDuplicate({ command, existingFilename, currentFilename, custom = false }) {
  if (custom) return false
  const preferred = PREFERRED_FILES.get(command)
  if (preferred) return currentFilename === preferred
  if (existingFilename === preferred) return false
  const existingIsTylor = existingFilename.startsWith('tylor-')
  const currentIsTylor = currentFilename.startsWith('tylor-')
  return existingIsTylor && !currentIsTylor
}

module.exports = { PREFERRED_FILES, shouldReplaceDuplicate }
