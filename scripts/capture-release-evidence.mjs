import { createHash } from 'node:crypto'
import { mkdir, rename, writeFile, readFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const kind = process.argv[2]
const outputDir = process.argv[3] === undefined ? undefined : resolve(process.argv[3])
if ((kind !== 'check' && kind !== 'build') || outputDir === undefined) {
  throw new TypeError('usage: node scripts/capture-release-evidence.mjs <check|build> <output-dir>')
}

const chunks = []
const child = spawn('pnpm', [kind], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', chunk => {
    const value = Buffer.from(chunk)
    chunks.push(value)
    process.stdout.write(value)
  })
}
const result = await new Promise((resolveResult, reject) => {
  child.once('error', reject)
  child.once('exit', (code, signal) => resolveResult({ code, signal }))
})
const raw = Buffer.concat(chunks)
const sha256 = value => createHash('sha256').update(value).digest('hex')
const rawSha256 = sha256(raw)
await mkdir(outputDir, { recursive: true, mode: 0o700 })
const rawPath = join(outputDir, `${kind}-${rawSha256}.log`)
const temporaryRaw = rawPath + `.tmp-${process.pid}`
await writeFile(temporaryRaw, raw, { mode: 0o600 })
await rename(temporaryRaw, rawPath)

const artifacts = []
for (const path of [join(root, 'platform.mjs'), join(root, 'platform-console.js')]) {
  const value = await readFile(path)
  artifacts.push({ name: basename(path), path, sha256: sha256(value), bytes: value.byteLength })
}
const manifest = {
  schemaVersion: 1,
  command: `pnpm ${kind}`,
  cwd: root,
  exitCode: result.code,
  signal: result.signal,
  capturedAt: new Date().toISOString(),
  raw: { path: rawPath, sha256: rawSha256, bytes: raw.byteLength },
  artifacts,
}
const manifestBody = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
const manifestSha256 = sha256(manifestBody)
const manifestPath = join(outputDir, `${kind}-${manifestSha256}.json`)
const temporaryManifest = manifestPath + `.tmp-${process.pid}`
await writeFile(temporaryManifest, manifestBody, { mode: 0o600 })
await rename(temporaryManifest, manifestPath)
process.stdout.write(JSON.stringify({ manifestPath, manifestSha256, rawPath, rawSha256, exitCode: result.code, artifacts }) + '\n')
if (result.code !== 0) process.exitCode = result.code ?? 1
