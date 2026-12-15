import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const read = (path) => readFileSync(path, 'utf8')
const manifest = JSON.parse(read('orca-plugin.json'))
assert.equal(manifest.id, 'mattermost')
assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
for (const key of ['serverUrl', 'callsForServer', 'callsGateway']) {
  assert.equal(manifest.contributes.settings.find((s) => s.key === key)?.default, '', key)
}
for (const file of [manifest.main, ...manifest.contributes.panels.map((p) => p.entry)]) read(file)
for (const folder of ['panel', 'src']) {
  for (const file of readdirSync(folder)) {
    const path = folder + '/' + file
    assert.doesNotMatch(read(path), /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|\b(?:ghp_|github_pat_)[a-zA-Z0-9_]{32,}/, path)
  }
}
