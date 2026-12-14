const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { isBuiltin } = require('module')
const { dependencies } = require('../package.json')

test('every module capy-kit loads is a dependency, as a server installs it without the dev ones', (t) => {
  for (const dir of ['bin', 'lib']) {
    for (const file of fs.readdirSync(path.join(__dirname, '..', dir))) {
      const text = fs.readFileSync(path.join(__dirname, '..', dir, file), 'utf8')
      for (const [, id] of text.matchAll(/require\('([^.'][^']*)'\)/g)) {
        if (isBuiltin(id)) continue
        const name = id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0]
        t.ok(dependencies[name], `${dir}/${file} loads ${name}`)
      }
    }
  }
})
