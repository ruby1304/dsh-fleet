import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import {
  SHADOW_CAMPAIGN_CHECKPOINT_PATH,
  SHADOW_CAMPAIGN_IMPLEMENTATION_PATH,
  SHADOW_CAMPAIGN_MANIFEST_PATH,
  SHADOW_CAMPAIGN_OUTBOX_PATH,
  SHADOW_CAMPAIGN_PROJECT,
  SHADOW_CAMPAIGN_TRANSACTION_PATH,
  SHADOW_OUTBOX_EXCLUSIONS,
  SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  appendShadowCycle,
  assertShadowCampaignOutbox,
  assertShadowCampaignState,
  assertShadowCheckpointTransaction,
  assertShadowOutboxManifest,
  canonicalSha256,
  createShadowCampaign,
  createShadowCampaignOutbox,
  createShadowCheckpointTransaction,
  scanSanitizedPayload,
  sealShadowOutboxManifest,
} from '../testing.mjs'

const nativePath = 'docs/delivery/experiment-shadow-loop-v1/native-bundle.json'
const checkpointPath = SHADOW_CAMPAIGN_CHECKPOINT_PATH
const outboxPath = SHADOW_CAMPAIGN_OUTBOX_PATH
const manifestPath = SHADOW_CAMPAIGN_MANIFEST_PATH
const transactionPath = SHADOW_CAMPAIGN_TRANSACTION_PATH
const implementationPath = SHADOW_CAMPAIGN_IMPLEMENTATION_PATH
const execFileAsync = promisify(execFile)
const faultPoints = new Set(['transaction', 'checkpoint', 'outbox', 'manifest'])

const [cycleId, sequenceText, startedAt, observedAt, sourceBaseCommit, runRecordsPath] = process.argv.slice(2)
if (!cycleId || !sequenceText || !startedAt || !observedAt || !sourceBaseCommit) {
  throw new TypeError('usage: node scripts/shadow-campaign-checkpoint.mjs <cycle-id> <sequence> <started-at> <observed-at> <source-base-commit> [sanitized-run-records.json]')
}
const sequence = Number(sequenceText)
if (!Number.isSafeInteger(sequence) || sequence < 1) throw new TypeError('sequence must be a positive safe integer')
if (!/^[a-f0-9]{40,64}$/.test(sourceBaseCommit)) throw new TypeError('source-base-commit must be a Git object id')
if (runRecordsPath !== undefined && (!/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-zA-Z0-9._/-]+$/.test(runRecordsPath) || runRecordsPath.includes('/Users/'))) throw new TypeError('run-records path must be a repository-relative sanitized path')
const faultAfter = process.env.SHADOW_CAMPAIGN_FAULT_AFTER
if (faultAfter !== undefined && !faultPoints.has(faultAfter)) throw new TypeError('SHADOW_CAMPAIGN_FAULT_AFTER is invalid')

const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
const sha256 = value => createHash('sha256').update(value).digest('hex')

async function readOptional(path) {
  try { return await readFile(path, 'utf8') } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return undefined
    throw error
  }
}

function parseJson(text, label) {
  try { return JSON.parse(text) } catch { throw new TypeError(`${label} is not valid JSON`) }
}

async function atomicWrite(path, content) {
  await mkdir(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid}`
  await writeFile(temporaryPath, content, { encoding: 'utf8', mode: 0o644 })
  await rename(temporaryPath, path)
}

function maybeFail(point) {
  if (faultAfter === point) throw new Error(`fault injection after ${point}`)
}

async function readHeadFile(path) {
  try {
    const { stdout } = await execFileAsync('git', ['show', `HEAD:${path}`], { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
    return stdout
  } catch {
    return undefined
  }
}

async function knownImplementationTexts(current) {
  const head = await readHeadFile(implementationPath)
  return [...new Set([current, head].filter(value => typeof value === 'string'))]
}

function assertManifestWithKnownImplementation(manifest, checkpointText, outboxText, implementations) {
  let lastError
  for (const implementation of implementations) {
    try {
      assertShadowOutboxManifest(manifest, { checkpoint: checkpointText, outbox: outboxText, implementation })
      return
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new TypeError('manifest implementation provenance is unavailable')
}

function assertTransactionWithKnownImplementation(transaction, implementations) {
  let lastError
  for (const implementation of implementations) {
    try {
      assertShadowCheckpointTransaction(transaction, implementation)
      return
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new TypeError('transaction implementation provenance is unavailable')
}

function transactionTexts(transaction) {
  return {
    checkpoint: jsonText(transaction.artifacts.checkpoint.value),
    outbox: jsonText(transaction.artifacts.outbox.value),
    manifest: jsonText(transaction.artifacts.manifest.value),
  }
}

async function recoverTransactionArtifacts(transaction) {
  const texts = transactionTexts(transaction)
  const targets = [
    { path: checkpointPath, text: texts.checkpoint, targetSha: transaction.artifacts.checkpoint.fileSha256, previousSha: transaction.previousArtifacts.checkpointFileSha256 },
    { path: outboxPath, text: texts.outbox, targetSha: transaction.artifacts.outbox.fileSha256, previousSha: transaction.previousArtifacts.outboxFileSha256 },
    { path: manifestPath, text: texts.manifest, targetSha: transaction.artifacts.manifest.fileSha256, previousSha: transaction.previousArtifacts.manifestFileSha256 },
  ]
  let recovered = false
  for (const target of targets) {
    const current = await readOptional(target.path)
    if (current !== undefined && sha256(current) === target.targetSha) continue
    if (current !== undefined && (target.previousSha === null || sha256(current) !== target.previousSha)) throw new TypeError(`materialized artifact drift at ${target.path}`)
    await atomicWrite(target.path, target.text)
    recovered = true
  }
  return recovered
}

function assertKeys(value, label, expected) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${label} must be an object`)
  if (canonicalSha256(Object.keys(value).sort()) !== canonicalSha256([...expected].sort())) throw new TypeError(`${label} keys are invalid`)
}

async function assertTrackedLegacyTriple(checkpointText, outboxText, manifestText) {
  const [headCheckpoint, headOutbox, headManifest, headImplementation] = await Promise.all([
    readHeadFile(checkpointPath), readHeadFile(outboxPath), readHeadFile(manifestPath), readHeadFile(implementationPath),
  ])
  if ([headCheckpoint, headOutbox, headManifest, headImplementation].some(value => value === undefined)) throw new TypeError('legacy artifact provenance is unavailable from HEAD')
  if (checkpointText !== headCheckpoint || outboxText !== headOutbox || manifestText !== headManifest) throw new TypeError('legacy artifact drift does not match tracked HEAD')
  const checkpoint = parseJson(checkpointText, 'legacy checkpoint')
  const outbox = parseJson(outboxText, 'legacy outbox')
  const manifest = parseJson(manifestText, 'legacy manifest')
  assertKeys(manifest, 'legacy manifest', ['schemaVersion', 'createdAt', 'producer', 'artifacts', 'ingressMetadata', 'exclusions', 'manifestDigest'])
  assertKeys(manifest.producer, 'legacy manifest producer', ['project', 'sourceBaseCommit', 'implementation'])
  assertKeys(manifest.producer.implementation, 'legacy manifest implementation', ['path', 'fileSha256'])
  assertKeys(manifest.artifacts, 'legacy manifest artifacts', ['checkpoint', 'outbox'])
  assertKeys(manifest.artifacts.checkpoint, 'legacy manifest checkpoint', ['path', 'fileSha256', 'stateDigest'])
  assertKeys(manifest.artifacts.outbox, 'legacy manifest outbox', ['path', 'fileSha256', 'envelopeDigest'])
  assertKeys(manifest.ingressMetadata, 'legacy manifest ingressMetadata', ['campaignId', 'sequence', 'idempotencyKey', 'authentication', 'authenticated'])
  const { manifestDigest, ...manifestBody } = manifest
  const { stateDigest, ...stateBody } = checkpoint
  const { envelopeDigest, ...outboxBody } = outbox
  if (manifest.schemaVersion !== SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION || canonicalSha256(manifestBody) !== manifestDigest) throw new TypeError('legacy manifest digest is invalid')
  if (canonicalSha256(stateBody) !== stateDigest || canonicalSha256(outboxBody) !== envelopeDigest) throw new TypeError('legacy checkpoint or outbox digest is invalid')
  if (!/^[a-f0-9]{40,64}$/.test(manifest.producer.sourceBaseCommit) || manifest.createdAt !== checkpoint.updatedAt) throw new TypeError('legacy manifest source or time binding is invalid')
  if (manifest.producer.project !== SHADOW_CAMPAIGN_PROJECT || manifest.producer.implementation.path !== implementationPath || manifest.producer.implementation.fileSha256 !== sha256(headImplementation)) throw new TypeError('legacy manifest producer binding is invalid')
  if (manifest.artifacts.checkpoint.path !== checkpointPath || manifest.artifacts.outbox.path !== outboxPath || manifest.artifacts.checkpoint.fileSha256 !== sha256(checkpointText) || manifest.artifacts.outbox.fileSha256 !== sha256(outboxText)) throw new TypeError('legacy manifest file binding is invalid')
  if (manifest.artifacts.checkpoint.stateDigest !== stateDigest || manifest.artifacts.outbox.envelopeDigest !== envelopeDigest || outbox.payload?.stateDigest !== stateDigest) throw new TypeError('legacy manifest digest closure is invalid')
  if (manifest.ingressMetadata.campaignId !== checkpoint.campaign?.campaignId || manifest.ingressMetadata.sequence !== outbox.sequence || manifest.ingressMetadata.idempotencyKey !== outbox.idempotencyKey) throw new TypeError('legacy manifest ingress binding is invalid')
  if (manifest.ingressMetadata.authentication !== 'required-external' || manifest.ingressMetadata.authenticated !== false || outbox.ingress?.authenticated !== false) throw new TypeError('legacy artifact ingress truth is invalid')
  if (canonicalSha256([...manifest.exclusions].sort()) !== canonicalSha256([...SHADOW_OUTBOX_EXCLUSIONS].sort())) throw new TypeError('legacy manifest exclusions are invalid')
  if ([checkpoint, outbox, manifest].some(value => scanSanitizedPayload(value).length > 0)) throw new TypeError('legacy artifacts fail redaction validation')
  return { checkpoint, outbox, manifest }
}

function migrateTrackedLegacyState(native, legacy) {
  if (!Array.isArray(legacy.checkpoint.cycles) || legacy.checkpoint.cycles.length !== 1 || !Array.isArray(legacy.checkpoint.deploymentHistory) || legacy.checkpoint.deploymentHistory.length !== 1) throw new TypeError('legacy campaign shape is not eligible for the one-time producer migration')
  const oldCycle = legacy.checkpoint.cycles[0]
  const nativeDigests = native.payload.experiment.runRecords.map(record => record.recordDigest).sort()
  const oldDigests = oldCycle.observations.map(observation => observation.recordDigest).sort()
  if (canonicalSha256(nativeDigests) !== canonicalSha256(oldDigests)) throw new TypeError('legacy cycle does not bind the frozen native RunRecords')
  let state = createShadowCampaign(native, {
    campaignId: legacy.checkpoint.campaign.campaignId,
    windowId: legacy.checkpoint.campaign.windowId,
    createdAt: legacy.checkpoint.campaign.createdAt,
    plannedCycleCount: legacy.checkpoint.campaign.plannedCycleCount,
    minimumDurationMs: legacy.checkpoint.campaign.minimumDurationMs,
  })
  state = appendShadowCycle(state, {
    cycleId: oldCycle.cycleId,
    sequence: oldCycle.sequence,
    startedAt: oldCycle.startedAt,
    observedAt: oldCycle.observedAt,
    runRecords: native.payload.experiment.runRecords,
  })
  return state
}

const [nativeText, implementationText, transactionText, checkpointTextAtStart, outboxTextAtStart, manifestTextAtStart] = await Promise.all([
  readFile(nativePath, 'utf8'), readFile(implementationPath, 'utf8'), readOptional(transactionPath), readOptional(checkpointPath), readOptional(outboxPath), readOptional(manifestPath),
])
const native = parseJson(nativeText, 'native bundle')
const runRecords = runRecordsPath === undefined ? native.payload.experiment.runRecords : parseJson(await readFile(runRecordsPath, 'utf8'), 'run records')
if (!Array.isArray(runRecords)) throw new TypeError('run records must be a JSON array')
const implementationCandidates = await knownImplementationTexts(implementationText)
let existingTransaction
let existingCheckpointText = checkpointTextAtStart
let existingOutboxText = outboxTextAtStart
let existingManifestText = manifestTextAtStart
let previousOutbox
let priorEnvelopeDigest = null
let migratedLegacy = false
let recovered = false

if (transactionText !== undefined) {
  existingTransaction = parseJson(transactionText, 'checkpoint transaction')
  assertTransactionWithKnownImplementation(existingTransaction, implementationCandidates)
  recovered = await recoverTransactionArtifacts(existingTransaction)
  const texts = transactionTexts(existingTransaction)
  existingCheckpointText = texts.checkpoint
  existingOutboxText = texts.outbox
  existingManifestText = texts.manifest
}

let state
if (existingCheckpointText === undefined && existingOutboxText === undefined && existingManifestText === undefined) {
  state = createShadowCampaign(native, { campaignId: 'aibaji-business-auditor-shadow-v1', windowId: 'phase3-window-20260821', createdAt: native.occurredAt, plannedCycleCount: 14 })
} else {
  if (existingCheckpointText === undefined || existingOutboxText === undefined || existingManifestText === undefined) throw new TypeError('checkpoint, outbox, and manifest must exist as a complete set')
  const existingState = parseJson(existingCheckpointText, 'existing checkpoint')
  const existingOutbox = parseJson(existingOutboxText, 'existing outbox')
  const existingManifest = parseJson(existingManifestText, 'existing manifest')
  try {
    assertShadowCampaignState(existingState)
    assertShadowCampaignOutbox(existingOutbox, existingState)
    assertManifestWithKnownImplementation(existingManifest, existingCheckpointText, existingOutboxText, implementationCandidates)
    state = existingState
    previousOutbox = existingOutbox
  } catch (error) {
    if (existingTransaction !== undefined) throw error
    const legacy = await assertTrackedLegacyTriple(existingCheckpointText, existingOutboxText, existingManifestText)
    state = migrateTrackedLegacyState(native, legacy)
    priorEnvelopeDigest = legacy.outbox.envelopeDigest
    migratedLegacy = true
  }
}

const previousStateDigest = state.stateDigest
state = appendShadowCycle(state, { cycleId, sequence, startedAt, observedAt, runRecords })
const replayed = state.stateDigest === previousStateDigest
const outbox = replayed && previousOutbox !== undefined ? previousOutbox : createShadowCampaignOutbox(state, previousOutbox?.envelopeDigest ?? priorEnvelopeDigest)
assertShadowCampaignOutbox(outbox, state)

const nextCheckpointText = jsonText(state)
const nextOutboxText = jsonText(outbox)
const manifest = sealShadowOutboxManifest({
  schemaVersion: SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  createdAt: state.updatedAt,
  producer: { project: SHADOW_CAMPAIGN_PROJECT, sourceBaseCommit, implementation: { path: implementationPath, fileSha256: sha256(implementationText) } },
  artifacts: {
    checkpoint: { path: checkpointPath, fileSha256: sha256(nextCheckpointText), stateDigest: state.stateDigest },
    outbox: { path: outboxPath, fileSha256: sha256(nextOutboxText), envelopeDigest: outbox.envelopeDigest },
  },
  ingressMetadata: { campaignId: state.campaign.campaignId, sequence: outbox.sequence, idempotencyKey: outbox.idempotencyKey, authentication: 'required-external', authenticated: false },
  exclusions: [...SHADOW_OUTBOX_EXCLUSIONS],
})
assertShadowOutboxManifest(manifest, { checkpoint: nextCheckpointText, outbox: nextOutboxText, implementation: implementationText })
const nextManifestText = jsonText(manifest)

const targetMatchesExistingTransaction = existingTransaction !== undefined && existingTransaction.artifacts.checkpoint.fileSha256 === sha256(nextCheckpointText) && existingTransaction.artifacts.outbox.fileSha256 === sha256(nextOutboxText) && existingTransaction.artifacts.manifest.fileSha256 === sha256(nextManifestText)
const transaction = targetMatchesExistingTransaction ? existingTransaction : createShadowCheckpointTransaction({
  state,
  outbox,
  manifest,
  implementation: implementationText,
  previousTransactionDigest: existingTransaction?.transactionDigest ?? null,
  previousArtifacts: {
    checkpointFileSha256: existingCheckpointText === undefined ? null : sha256(existingCheckpointText),
    outboxFileSha256: existingOutboxText === undefined ? null : sha256(existingOutboxText),
    manifestFileSha256: existingManifestText === undefined ? null : sha256(existingManifestText),
  },
})
assertShadowCheckpointTransaction(transaction, implementationText)

const nextTransactionText = jsonText(transaction)
if (transactionText === undefined || sha256(transactionText) !== sha256(nextTransactionText)) await atomicWrite(transactionPath, nextTransactionText)
maybeFail('transaction')
if (existingCheckpointText === undefined || sha256(existingCheckpointText) !== sha256(nextCheckpointText)) await atomicWrite(checkpointPath, nextCheckpointText)
maybeFail('checkpoint')
if (existingOutboxText === undefined || sha256(existingOutboxText) !== sha256(nextOutboxText)) await atomicWrite(outboxPath, nextOutboxText)
maybeFail('outbox')
if (existingManifestText === undefined || sha256(existingManifestText) !== sha256(nextManifestText)) await atomicWrite(manifestPath, nextManifestText)
maybeFail('manifest')

process.stdout.write(`${JSON.stringify({ checkpointPath, outboxPath, manifestPath, transactionPath, runRecordsSource: runRecordsPath ?? nativePath, stateRevision: state.stateRevision, cycleCount: state.cycles.length, stateDigest: state.stateDigest, envelopeDigest: outbox.envelopeDigest, manifestDigest: manifest.manifestDigest, transactionDigest: transaction.transactionDigest, replayed, recovered, migratedLegacy })}\n`)
