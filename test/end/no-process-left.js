const test = require('brittle')
const { execFileSync } = require('child_process')
const { POSIX } = require('../helpers')

test('no process the tests started is left running', { skip: !POSIX }, (t) => {
  const ps = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
  const procs = ps
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
  const ours = new Set([String(process.pid)])
  const left = []
  for (let grew = true; grew;) {
    grew = false
    for (const [pid, ppid, ...command] of procs) {
      if (ours.has(ppid) && !ours.has(pid) && !command.join(' ').startsWith('ps ')) {
        ours.add(pid)
        left.push(command.join(' '))
        grew = true
      }
    }
  }
  t.alike(left, [])
})
