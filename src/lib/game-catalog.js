'use strict'

const fs = require('node:fs')

// Only files the operator may legally distribute belong here. The uploaded
// placeholder NFS URLs were not usable, so the working open-source entry is
// enabled by default. Add your own catalogue through GAMES_CATALOG_FILE.
const DEFAULT_GAMES = [
  {
    id: 'supertuxkart',
    title: 'SuperTuxKart 1.5 (open source, Linux x86_64)',
    platform: 'Linux x86_64',
    bytes: 735211939,
    ext: '.tar.gz',
    file: 'https://github.com/supertuxkart/stk-code/releases/download/1.5/SuperTuxKart-1.5-linux-x86_64.tar.gz',
    store: 'https://supertuxkart.net/Download'
  },
  {
    id: 'supertuxkart-android',
    title: 'SuperTuxKart 1.5 (open source, Android)',
    platform: 'Android',
    bytes: 183727403,
    ext: '.apk',
    file: 'https://github.com/supertuxkart/stk-code/releases/download/1.5/SuperTuxKart-1.5.apk',
    store: 'https://supertuxkart.net/Download'
  }
]

function validGame(game) {
  return game && /^[a-z0-9][a-z0-9-]{0,60}$/.test(game.id) &&
    typeof game.title === 'string' && game.title.length <= 160 &&
    /^https:\/\//.test(game.file) && Number(game.bytes || 0) >= 0
}

function loadGames(file = process.env.GAMES_CATALOG_FILE) {
  const games = [...DEFAULT_GAMES]
  if (file && fs.existsSync(file)) {
    const custom = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(custom)) throw new Error('GAMES_CATALOG_FILE must contain a JSON array')
    for (const game of custom) if (validGame(game)) games.push(game)
  }
  return games
}

module.exports = { DEFAULT_GAMES, loadGames, validGame }
