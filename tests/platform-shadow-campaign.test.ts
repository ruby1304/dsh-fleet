import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'
import { canonicalSha256 } from '../src/platform/delivery.ts'
import type { ExperimentRunRecord } from '../src/platform/experiment.ts'
import { scanSanitizedPayload } from '../src/platform/handoff.ts'
import type { AgentDeployment } from '../src/platform/release-deployment.ts'
import type { NativeExperimentBundle } from '../src/platform/native-contract.ts'
import {
  SHADOW_OUTBOX_EXCLUSIONS,
  SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  appendShadowCycle,
  appendShadowDeploymentRevision,
  createShadowCampaign,
  createShadowCampaignOutbox,
  createShadowCheckpointTransaction,
  sealShadowOutboxManifest,
  verifyShadowCampaignOutbox,
  verifyShadowCampaignState,
  verifyShadowCheckpointTransaction,
  verifyShadowOutboxManifest,
  type ShadowCampaignOutbox,
  type ShadowCampaignState,
  type ShadowCheckpointTransaction,
  type ShadowOutboxManifest,
} from '../src/platform/shadow-campaign.ts'

const nativePath = 'docs/delivery/experiment-shadow-loop-v1/native-bundle.json'
const implementationPath = 'src/platform/shadow-campaign.ts'
const checkpointPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json'
const outboxPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json'
const sourceCommit = 'b93aaca19ab2d57bf1d66427990564658b58651a'
const checkpointScript = resolve('scripts/shadow-campaign-checkpoint.mjs')
const execFileAsync = promisify(execFile)

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const fileSha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

let native: NativeExperimentBundle
let implementationText: string

beforeAll(async () => {
  const [nativeText, sourceText] = await Promise.all([
    readFile(nativePath, 'utf8'),
    readFile(implementationPath, 'utf8'),
  ])
  native = JSON.parse(nativeText) as NativeExperimentBundle
  implementationText = sourceText
})

function createState(): ShadowCampaignState {
  return createShadowCampaign(native, {
    campaignId: 'aibaji-business-auditor-shadow-v1',
    windowId: 'phase3-window-20260821',
    createdAt: native.occurredAt,
    plannedCycleCount: 14,
  })
}

function appendFullCycle(state = createState()): ShadowCampaignState {
  return appendShadowCycle(state, {
    cycleId: 'phase3-cycle-0001',
    sequence: 1,
    startedAt: native.occurredAt,
    observedAt: native.observedAt,
    runRecords: native.payload.experiment.runRecords,
  })
}

function sealDeployment(value: Omit<AgentDeployment, 'deploymentDigest'>): AgentDeployment {
  return { ...value, deploymentDigest: canonicalSha256(value) }
}

function resealState(value: ShadowCampaignState): ShadowCampaignState {
  const { stateDigest: _ignored, ...body } = value
  return { ...body, stateDigest: canonicalSha256(body) }
}

function resealCycle(state: ShadowCampaignState, cycleIndex = 0): ShadowCampaignState {
  const cycle = state.cycles[cycleIndex]!
  const { cycleDigest: _ignored, ...body } = cycle
  state.cycles[cycleIndex] = { ...body, cycleDigest: canonicalSha256(body) }
  return resealState(state)
}

function resealDeploymentHistory(state: ShadowCampaignState, revisionIndex: number): ShadowCampaignState {
  const revision = state.deploymentHistory[revisionIndex]!
  const { revisionDigest: _ignored, ...body } = revision
  state.deploymentHistory[revisionIndex] = { ...body, revisionDigest: canonicalSha256(body) }
  return resealState(state)
}

function resealRecord(value: ExperimentRunRecord): ExperimentRunRecord {
  const { recordDigest: _ignored, ...body } = value
  return { ...body, recordDigest: canonicalSha256(body) }
}

function resealTransaction(value: ShadowCheckpointTransaction): ShadowCheckpointTransaction {
  const { transactionDigest: _ignored, ...body } = value
  return { ...body, transactionDigest: canonicalSha256(body) }
}

function rerunRecordsForCycle2(): ExperimentRunRecord[] {
  return native.payload.experiment.runRecords.map((source, index) => {
    const record = clone(source)
    record.runId = `${source.runId}-cycle2`
    const milliseconds = String(202 + index).padStart(3, '0')
    const timestamp = `2026-08-22T03:36:46.${milliseconds}Z`
    record.lifecycle = {
      state: 'completed',
      queuedAt: timestamp,
      startedAt: timestamp,
      finishedAt: timestamp,
      occurredAt: timestamp,
      observedAt: timestamp,
    }
    record.timing = { queueWaitMs: 0, executionMs: 0, endToEndMs: 0 }
    return resealRecord(record)
  })
}

function deploymentRevision(): AgentDeployment {
  const current = native.payload.deployment
  const { deploymentDigest: _ignored, ...body } = current
  return sealDeployment({
    ...clone(body),
    revision: current.revision + 1,
    updatedAt: '2026-08-21T04:00:00.000Z',
  })
}

async function prepareCheckpointScriptRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-shadow-campaign-'))
  for (const path of [nativePath, implementationPath]) {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(path, target)
  }
  return root
}

async function runCheckpointScript(root: string, faultAfter?: string, input: {
  cycleId?: string
  sequence?: number
  startedAt?: string
  observedAt?: string
  runRecordsPath?: string
} = {}): Promise<{ stdout: string; stderr: string }> {
  const args = [
    checkpointScript,
    input.cycleId ?? 'phase3-cycle-0001',
    String(input.sequence ?? 1),
    input.startedAt ?? native.occurredAt,
    input.observedAt ?? native.observedAt,
    sourceCommit,
  ]
  if (input.runRecordsPath !== undefined) args.push(input.runRecordsPath)
  return execFileAsync(process.execPath, args, {
    cwd: root,
    env: {
      ...process.env,
      ...(faultAfter === undefined ? {} : { SHADOW_CAMPAIGN_FAULT_AFTER: faultAfter }),
    },
  })
}

function buildManifest(state: ShadowCampaignState, outbox: ShadowCampaignOutbox): {
  manifest: ShadowOutboxManifest
  files: { checkpoint: string; outbox: string; implementation: string }
} {
  const checkpointText = `${JSON.stringify(state, null, 2)}\n`
  const outboxText = `${JSON.stringify(outbox, null, 2)}\n`
  const manifest = sealShadowOutboxManifest({
    schemaVersion: SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
    createdAt: state.updatedAt,
    producer: {
      project: 'dsh-fleet',
      sourceBaseCommit: sourceCommit,
      implementation: { path: implementationPath, fileSha256: fileSha(implementationText) },
    },
    artifacts: {
      checkpoint: { path: checkpointPath, fileSha256: fileSha(checkpointText), stateDigest: state.stateDigest },
      outbox: { path: outboxPath, fileSha256: fileSha(outboxText), envelopeDigest: outbox.envelopeDigest },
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
  return { manifest, files: { checkpoint: checkpointText, outbox: outboxText, implementation: implementationText } }
}

describe('Shadow campaign runtime checkpoint', () => {
  it('derives a deterministic schedule and keeps Promotion on hold', () => {
    const initial = createState()
    expect(initial.campaign.schedule).toHaveLength(6)
    expect(new Set(initial.campaign.schedule.map(item => item.scheduleKey))).toHaveLength(6)
    expect(verifyShadowCampaignState(initial)).toBe(true)

    const state = appendFullCycle(initial)
    expect(state.cycles).toHaveLength(1)
    expect(state.cycles[0]).toMatchObject({ sequence: 1, status: 'complete', expectedRunCount: 6 })
    expect(state.partialScorecard).toMatchObject({
      plannedCycleCount: 14,
      completedCycleCount: 1,
      observedRunCount: 6,
      productionPromotionAllowed: false,
    })
    expect(Object.fromEntries(state.partialScorecard.gates.map(gate => [gate.id, gate.status]))).toMatchObject({
      'experiment.automatic': 'passed',
      'campaign.cycle-coverage': 'hold',
      'shadow.duration-7d': 'hold',
      'usage.cost-observed': 'hold',
      'review.human-blind': 'hold',
      'promotion.production': 'hold',
    })
    expect(verifyShadowCampaignState(state)).toBe(true)
  })

  it('is append-only, replay-idempotent, partial-cycle aware, and ordered', () => {
    const initial = createState()
    const input = {
      cycleId: 'phase3-cycle-0001',
      sequence: 1,
      startedAt: native.occurredAt,
      observedAt: native.observedAt,
      runRecords: native.payload.experiment.runRecords,
    }
    const state = appendShadowCycle(initial, input)
    expect(appendShadowCycle(state, input)).toBe(state)
    expect(() => appendShadowCycle(state, { ...input, runRecords: input.runRecords.slice(0, 1) })).toThrow(/conflicts/)
    expect(() => appendShadowCycle(initial, { ...input, sequence: 2 })).toThrow(/out of order/)
    expect(() => appendShadowCycle(initial, { ...input, runRecords: [input.runRecords[0]!, input.runRecords[0]!] })).toThrow(/duplicate/)

    const partial = appendShadowCycle(initial, { ...input, runRecords: input.runRecords.slice(0, 2) })
    expect(partial.cycles[0]).toMatchObject({ status: 'partial' })
    expect(partial.partialScorecard).toMatchObject({ completedCycleCount: 0, partialCycleCount: 1, observedRunCount: 2 })
    expect(partial.partialScorecard.gates.find(gate => gate.id === 'experiment.automatic')?.status).toBe('hold')
  })

  it('rejects duplicate source runs and record digests across different cycles', () => {
    const state = appendFullCycle()
    expect(() => appendShadowCycle(state, {
      cycleId: 'phase3-cycle-0002',
      sequence: 2,
      startedAt: '2026-08-22T03:36:46.201Z',
      observedAt: '2026-08-22T03:36:46.209Z',
      runRecords: native.payload.experiment.runRecords,
    })).toThrow(/duplicate.*(?:source RunRecord|record digest)/i)
  })

  it('accepts a later cycle only when every source RunRecord is independently new and valid', () => {
    const state = appendFullCycle()
    const updated = appendShadowCycle(state, {
      cycleId: 'phase3-cycle-0002',
      sequence: 2,
      startedAt: '2026-08-22T03:36:46.201Z',
      observedAt: '2026-08-22T03:36:46.209Z',
      runRecords: rerunRecordsForCycle2(),
    })
    expect(updated.cycles).toHaveLength(2)
    expect(updated.partialScorecard.observedRunCount).toBe(12)
    expect(new Set(updated.cycles.flatMap(cycle => cycle.observations.map(item => item.sourceRunId))).size).toBe(12)
    expect(new Set(updated.cycles.flatMap(cycle => cycle.observations.map(item => item.recordDigest))).size).toBe(12)
    expect(verifyShadowCampaignState(updated)).toBe(true)
  })

  it('separates frozen Release identity from mutable Deployment revisions', () => {
    const state = appendFullCycle()
    const revision = deploymentRevision()
    const updated = appendShadowDeploymentRevision(state, revision, revision.updatedAt)
    expect(updated.campaign.release).toEqual(state.campaign.release)
    expect(updated.deploymentHistory).toHaveLength(2)
    expect(updated.deploymentHistory[1]).toMatchObject({ sequence: 2, deploymentDigest: revision.deploymentDigest })
    expect(verifyShadowCampaignState(updated)).toBe(true)
    expect(appendShadowDeploymentRevision(updated, revision, revision.updatedAt)).toBe(updated)
  })

  it('keeps an exact completed-cycle replay idempotent after a Deployment revision', () => {
    const input = {
      cycleId: 'phase3-cycle-0001',
      sequence: 1,
      startedAt: native.occurredAt,
      observedAt: native.observedAt,
      runRecords: native.payload.experiment.runRecords,
    }
    const state = appendShadowCycle(createState(), input)
    const updated = appendShadowDeploymentRevision(state, deploymentRevision(), '2026-08-21T04:00:00.000Z')
    expect(appendShadowCycle(updated, input)).toBe(updated)
  })

  it('rejects resealed Deployment history ID, digest, revision, time, and nested-key drift', () => {
    const baseline = appendShadowDeploymentRevision(appendFullCycle(), deploymentRevision(), '2026-08-21T04:00:00.000Z')
    const mutations: Array<(state: ShadowCampaignState) => void> = [
      state => { state.deploymentHistory[1]!.deploymentId = 'different-deployment' },
      state => { state.deploymentHistory[1]!.revision += 2 },
      state => { state.deploymentHistory[1]!.observedAt = '2026-08-21T03:00:00.000Z' },
      state => { state.deploymentHistory[1]!.deploymentDigest = state.deploymentHistory[0]!.deploymentDigest },
      state => { (state.deploymentHistory[1] as unknown as Record<string, unknown>).notes = 'unexpected' },
    ]
    for (const mutate of mutations) {
      const state = clone(baseline)
      mutate(state)
      expect(verifyShadowCampaignState(resealDeploymentHistory(state, 1))).toBe(false)
    }
  })

  it('independently rejects resealed RunRecords with forged result or measurement semantics', () => {
    const base = native.payload.experiment.runRecords[0]!
    const mutations: Array<(record: ExperimentRunRecord) => void> = [
      record => { record.hardGatePassed = false },
      record => { record.outputDigest = '0'.repeat(64) },
      record => {
        record.modelInvocations = { status: 'available', value: { count: -1 }, sourceRef: 'runner://phase1-offline' }
      },
      record => {
        record.toolCalls = { status: 'available', value: { count: 0, names: [], notes: 'opaque-business-detail' } as never, sourceRef: 'runner://phase1-offline' }
      },
      record => {
        record.cost = { status: 'available', value: { amountMinor: '-1', currency: 'usd' }, sourceRef: 'invalid source' }
      },
      record => {
        record.modelInvocations = { status: 'available', value: { count: 1 }, sourceRef: 'runner://phase1-offline' }
        record.usage = { status: 'available', value: { inputTokens: -1, cachedInputTokens: 2, outputTokens: 1 }, sourceRef: 'runner://phase1-offline' }
        record.cost = { status: 'unavailable', reasonCode: 'pricing-unavailable' }
      },
      record => {
        record.modelInvocations = { status: 'available', value: { count: 1 }, sourceRef: 'runner://phase1-offline' }
        record.usage = { status: 'unavailable', reasonCode: 'missing-provider-usage' }
        record.cost = { status: 'available', value: { amountMinor: '1', currency: 'USD' }, sourceRef: 'runner://phase1-offline' }
      },
    ]
    for (const mutate of mutations) {
      const record = clone(base)
      mutate(record)
      expect(() => appendShadowCycle(createState(), {
        cycleId: 'phase3-cycle-0001',
        sequence: 1,
        startedAt: native.occurredAt,
        observedAt: native.observedAt,
        runRecords: [resealRecord(record)],
      })).toThrow()
    }
  })

  it('rejects resealed checkpoint observations with nested fields or invalid primitive times', () => {
    const nested = clone(appendFullCycle())
    const toolValue = nested.cycles[0]!.observations[0]!.toolCalls
    if (toolValue.status !== 'available') throw new TypeError('fixture toolCalls must be available')
    ;(toolValue.value as unknown as Record<string, unknown>).notes = 'opaque-business-detail'
    expect(verifyShadowCampaignState(resealCycle(nested))).toBe(false)

    const invalidUsage = clone(appendFullCycle())
    invalidUsage.cycles[0]!.observations[0]!.usage = {
      status: 'available',
      value: { inputTokens: -1, cachedInputTokens: 2, outputTokens: 1 },
      sourceRef: 'runner://phase1-offline',
    }
    expect(verifyShadowCampaignState(resealCycle(invalidUsage))).toBe(false)

    const invalidTime = clone(appendFullCycle())
    invalidTime.cycles[0]!.observations[0]!.occurredAt = false as unknown as string
    expect(verifyShadowCampaignState(resealCycle(invalidTime))).toBe(false)
  })

  it('rejects digest drift, truth drift, Production, active Deployment, and invalid ordering', () => {
    const state = appendFullCycle()
    const digestDrift = clone(state)
    digestDrift.stateRevision += 1
    expect(verifyShadowCampaignState(digestDrift)).toBe(false)

    const liveClaim = clone(state)
    liveClaim.campaign.truth.live = true as false
    const { campaignDigest: _campaignDigest, ...campaignBody } = liveClaim.campaign
    liveClaim.campaign.campaignDigest = canonicalSha256(campaignBody)
    expect(verifyShadowCampaignState(resealState(liveClaim))).toBe(false)

    const current = native.payload.deployment
    const { deploymentDigest: _ignored, ...body } = current
    for (const forged of [
      sealDeployment({ ...clone(body), environment: 'production', status: 'production', active: false, revision: current.revision + 1, updatedAt: '2026-08-21T04:00:00.000Z' }),
      sealDeployment({ ...clone(body), active: true, revision: current.revision + 1, updatedAt: '2026-08-21T04:00:00.000Z' }),
    ]) {
      expect(() => appendShadowDeploymentRevision(state, forged, forged.updatedAt)).toThrow(/active or Production/)
    }
  })

  it('produces replay-safe, digest-bound outbox metadata without claiming transfer', () => {
    const state = appendFullCycle()
    const outbox = createShadowCampaignOutbox(state)
    expect(createShadowCampaignOutbox(state)).toEqual(outbox)
    expect(outbox).toMatchObject({
      sequence: 1,
      truth: { transferPrepared: true, authenticatedTransfer: false, live: false },
      ingress: { authentication: 'required-external', authenticated: false },
    })
    expect(verifyShadowCampaignOutbox(outbox, state)).toBe(true)

    const authenticated = clone(outbox)
    authenticated.ingress.authenticated = true as false
    const { envelopeDigest: _digest, ...body } = authenticated
    authenticated.envelopeDigest = canonicalSha256(body)
    expect(verifyShadowCampaignOutbox(authenticated, state)).toBe(false)

    const { manifest, files } = buildManifest(state, outbox)
    expect(verifyShadowOutboxManifest(manifest, files)).toBe(true)
    const driftedFiles = { ...files, checkpoint: `${files.checkpoint} ` }
    expect(verifyShadowOutboxManifest(manifest, driftedFiles)).toBe(false)
    const forgedManifest = sealShadowOutboxManifest({
      ...clone(manifest),
      ingressMetadata: { ...manifest.ingressMetadata, authenticated: true as false },
    })
    expect(verifyShadowOutboxManifest(forgedManifest, files)).toBe(false)

    const nestedMutations: Array<(value: ShadowOutboxManifest) => void> = [
      value => { (value.producer as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { (value.producer.implementation as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { (value.artifacts.checkpoint as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { (value.artifacts.outbox as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { (value.ingressMetadata as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { value.producer.project = 'another-project' as 'dsh-fleet' },
      value => { value.producer.implementation.path = 'src/platform/other.ts' },
      value => { value.artifacts.checkpoint.path = 'docs/other-checkpoint.json' },
    ]
    for (const mutate of nestedMutations) {
      const drifted = clone(manifest)
      mutate(drifted)
      expect(verifyShadowOutboxManifest(sealShadowOutboxManifest(drifted), files)).toBe(false)
    }
  })

  it('strictly validates the authoritative transaction and every nested artifact path', () => {
    const state = appendFullCycle()
    const outbox = createShadowCampaignOutbox(state)
    const { manifest } = buildManifest(state, outbox)
    const transaction = createShadowCheckpointTransaction({ state, outbox, manifest, implementation: implementationText })
    expect(verifyShadowCheckpointTransaction(transaction, implementationText)).toBe(true)
    const mutations: Array<(value: ShadowCheckpointTransaction) => void> = [
      value => { (value.previousArtifacts as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { (value.artifacts as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { (value.artifacts.checkpoint as unknown as Record<string, unknown>).notes = 'unexpected' },
      value => { value.artifacts.manifest.path = 'docs/other-manifest.json' as typeof value.artifacts.manifest.path },
      value => { value.generationId = 'forged-generation' },
    ]
    for (const mutate of mutations) {
      const drifted = clone(transaction)
      mutate(drifted)
      expect(verifyShadowCheckpointTransaction(resealTransaction(drifted), implementationText)).toBe(false)
    }
  })

  it('recovers an interrupted real checkpoint script transaction at every materialization point', async () => {
    for (const faultAfter of ['transaction', 'checkpoint', 'outbox', 'manifest']) {
      const root = await prepareCheckpointScriptRoot()
      try {
        await expect(runCheckpointScript(root, faultAfter)).rejects.toThrow()
        await expect(runCheckpointScript(root)).resolves.toBeDefined()
        const paths = [
          checkpointPath,
          outboxPath,
          'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json',
          'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-transaction.json',
        ]
        const before = await Promise.all(paths.map(path => readFile(join(root, path), 'utf8')))
        await expect(runCheckpointScript(root)).resolves.toBeDefined()
        const after = await Promise.all(paths.map(path => readFile(join(root, path), 'utf8')))
        expect(after).toEqual(before)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  }, 30_000)

  it('fails closed when a materialized manifest drifts from the authoritative transaction', async () => {
    const root = await prepareCheckpointScriptRoot()
    try {
      await runCheckpointScript(root)
      const manifestPath = join(root, 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
      manifest.unexpected = true
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      await expect(runCheckpointScript(root)).rejects.toThrow(/artifact drift/i)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('continues through the real script only with a repository-relative file of new RunRecords', async () => {
    const root = await prepareCheckpointScriptRoot()
    try {
      await runCheckpointScript(root)
      const recordsPath = join(root, 'fixtures/cycle-0002-run-records.json')
      await mkdir(dirname(recordsPath), { recursive: true })
      await writeFile(recordsPath, `${JSON.stringify(rerunRecordsForCycle2(), null, 2)}\n`, 'utf8')
      await runCheckpointScript(root, undefined, {
        cycleId: 'phase3-cycle-0002',
        sequence: 2,
        startedAt: '2026-08-22T03:36:46.201Z',
        observedAt: '2026-08-22T03:36:46.209Z',
        runRecordsPath: 'fixtures/cycle-0002-run-records.json',
      })
      const state = JSON.parse(await readFile(join(root, checkpointPath), 'utf8')) as ShadowCampaignState
      expect(state.cycles).toHaveLength(2)
      expect(state.partialScorecard.observedRunCount).toBe(12)
      expect(verifyShadowCampaignState(state)).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects raw content, credentials, and absolute user paths before handoff', () => {
    expect(scanSanitizedPayload({ rawOutput: 'business text' })).not.toEqual([])
    expect(scanSanitizedPayload({ credential: 'not-a-real-secret' })).not.toEqual([])
    expect(scanSanitizedPayload({ sourceRef: '/Users/example/private/file.json' })).not.toEqual([])
  })

  it('verifies the frozen Phase 3 checkpoint and transfer manifest byte for byte', async () => {
    const manifestPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json'
    const transactionPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-transaction.json'
    const [checkpointText, outboxText, manifestText, transactionText] = await Promise.all([
      readFile(checkpointPath, 'utf8'),
      readFile(outboxPath, 'utf8'),
      readFile(manifestPath, 'utf8'),
      readFile(transactionPath, 'utf8'),
    ])
    const state = JSON.parse(checkpointText) as ShadowCampaignState
    const outbox = JSON.parse(outboxText) as ShadowCampaignOutbox
    const manifest = JSON.parse(manifestText) as ShadowOutboxManifest
    const transaction = JSON.parse(transactionText) as ShadowCheckpointTransaction
    expect(verifyShadowCampaignState(state)).toBe(true)
    expect(verifyShadowCampaignOutbox(outbox, state)).toBe(true)
    expect(verifyShadowOutboxManifest(manifest, {
      checkpoint: checkpointText,
      outbox: outboxText,
      implementation: implementationText,
    })).toBe(true)
    expect(verifyShadowCheckpointTransaction(transaction, implementationText)).toBe(true)
    expect(transaction.artifacts.checkpoint.fileSha256).toBe(fileSha(checkpointText))
    expect(transaction.artifacts.outbox.fileSha256).toBe(fileSha(outboxText))
    expect(transaction.artifacts.manifest.fileSha256).toBe(fileSha(manifestText))
    expect(manifest.artifacts.checkpoint.fileSha256).toBe(fileSha(checkpointText))
    expect(manifest.artifacts.outbox.fileSha256).toBe(fileSha(outboxText))
    expect(manifest.producer.implementation.fileSha256).toBe(fileSha(implementationText))
    expect(manifest.producer.sourceBaseCommit).toBe(sourceCommit)
    expect(outbox.truth).toMatchObject({ transferPrepared: true, authenticatedTransfer: false, live: false })
  })
})
