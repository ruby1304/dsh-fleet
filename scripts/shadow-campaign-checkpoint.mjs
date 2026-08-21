import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  SHADOW_OUTBOX_EXCLUSIONS,
  SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  appendShadowCycle,
  assertShadowCampaignOutbox,
  assertShadowCampaignState,
  assertShadowOutboxManifest,
  createShadowCampaign,
  createShadowCampaignOutbox,
  sealShadowOutboxManifest,
} from '../testing.mjs'

const nativePath = 'docs/delivery/experiment-shadow-loop-v1/native-bundle.json'
const checkpointPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json'
const outboxPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json'
const manifestPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json'
const implementationPath = 'src/platform/shadow-campaign.ts'

const [cycleId, sequenceText, startedAt, observedAt, sourceBaseCommit] = process.argv.slice(2)
if (!cycleId || !sequenceText || !startedAt || !observedAt || !sourceBaseCommit) {
  throw new TypeError('usage: node scripts/shadow-campaign-checkpoint.mjs <cycle-id> <sequence> <started-at> <observed-at> <source-base-commit>')
}
const sequence = Number(sequenceText)
if (!Number.isSafeInteger(sequence) || sequence < 1) throw new TypeError('sequence must be a positive safe integer')
if (!/^[a-f0-9]{40,64}$/.test(sourceBaseCommit)) throw new TypeError('source-base-commit must be a Git object id')

const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
const sha256 = value => createHash('sha256').update(value).digest('hex')

async function readOptional(path) {
  try { return await readFile(path, 'utf8') } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function atomicWrite(path, content) {
  await mkdir(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid}`
  await writeFile(temporaryPath, content, { encoding: 'utf8', mode: 0o644 })
  await rename(temporaryPath, path)
}

const [nativeText, existingCheckpointText, existingOutboxText, implementationText] = await Promise.all([
  readFile(nativePath, 'utf8'),
  readOptional(checkpointPath),
  readOptional(outboxPath),
  readFile(implementationPath, 'utf8'),
])
const native = JSON.parse(nativeText)
let state = existingCheckpointText === undefined
  ? createShadowCampaign(native, {
      campaignId: 'aibaji-business-auditor-shadow-v1',
      windowId: 'phase3-window-20260821',
      createdAt: native.occurredAt,
      plannedCycleCount: 14,
    })
  : JSON.parse(existingCheckpointText)
assertShadowCampaignState(state)

let previousOutbox
if (existingOutboxText !== undefined) {
  previousOutbox = JSON.parse(existingOutboxText)
  assertShadowCampaignOutbox(previousOutbox, state)
} else if (state.stateRevision > 0) {
  throw new TypeError('existing checkpoint has no replay-chain outbox')
}

const previousStateDigest = state.stateDigest
state = appendShadowCycle(state, {
  cycleId,
  sequence,
  startedAt,
  observedAt,
  runRecords: native.payload.experiment.runRecords,
})
const replayed = state.stateDigest === previousStateDigest
const outbox = replayed && previousOutbox !== undefined
  ? previousOutbox
  : createShadowCampaignOutbox(state, previousOutbox?.envelopeDigest ?? null)
assertShadowCampaignOutbox(outbox, state)

const checkpointText = jsonText(state)
const outboxText = jsonText(outbox)
const manifest = sealShadowOutboxManifest({
  schemaVersion: SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  createdAt: state.updatedAt,
  producer: {
    project: 'dsh-fleet',
    sourceBaseCommit,
    implementation: { path: implementationPath, fileSha256: sha256(implementationText) },
  },
  artifacts: {
    checkpoint: { path: checkpointPath, fileSha256: sha256(checkpointText), stateDigest: state.stateDigest },
    outbox: { path: outboxPath, fileSha256: sha256(outboxText), envelopeDigest: outbox.envelopeDigest },
  },
  ingressMetadata: {
    campaignId: state.campaign.campaignId,
    sequence: outbox.sequence,
    idempotencyKey: outbox.idempotencyKey,
    authentication: 'required-external',
    authenticated: false,
  },
  exclusions: [...SHADOW_OUTBOX_EXCLUSIONS],
})
assertShadowOutboxManifest(manifest, {
  checkpoint: checkpointText,
  outbox: outboxText,
  implementation: implementationText,
})

await atomicWrite(checkpointPath, checkpointText)
await atomicWrite(outboxPath, outboxText)
await atomicWrite(manifestPath, jsonText(manifest))

process.stdout.write(`${JSON.stringify({
  checkpointPath,
  outboxPath,
  manifestPath,
  stateRevision: state.stateRevision,
  cycleCount: state.cycles.length,
  stateDigest: state.stateDigest,
  envelopeDigest: outbox.envelopeDigest,
  manifestDigest: manifest.manifestDigest,
  replayed,
})}\n`)
