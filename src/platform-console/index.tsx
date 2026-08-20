import React, { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Activity,
  Braces,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  Clock3,
  Database,
  FileText,
  FlaskConical,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Square,
  WifiOff,
  XCircle,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type {
  AgentSummary,
  AuditEvent,
  BenchmarkRun,
  LogQuery,
  LogQueryMode,
  PlatformSnapshot,
  PlatformTask,
} from '../platform/types.ts'

const TOKENS = {
  bg: '#eef0f2',
  bg2: '#e6e9ed',
  panel: '#ffffff',
  panelSoft: '#fafbfc',
  fg: '#181a1c',
  fg2: '#5f6670',
  fg3: '#8b949f',
  fg4: '#c2cad3',
  accent: '#e0411b',
  accentSoft: '#fdecdf',
  good: '#0e8a4f',
  goodSoft: '#e1f3ea',
  warn: '#b8790c',
  warnSoft: '#fbf2dd',
  info: '#0f5f6e',
  infoSoft: '#e0eef0',
  border: 'rgba(20,30,50,0.07)',
  borderStrong: 'rgba(20,30,50,0.13)',
  shadowCard: '0 1px 2px rgba(0,0,0,0.04), 0 7px 20px rgba(20,30,50,0.06)',
  fontSans: '"Noto Sans SC","PingFang SC","Source Han Sans SC",-apple-system,sans-serif',
  fontMono: '"JetBrains Mono","SF Mono","Cascadia Code",Menlo,monospace',
} as const

const CSS = `
:root{color:${TOKENS.fg};background:${TOKENS.bg};font-family:${TOKENS.fontSans};font-synthesis:none}
*{box-sizing:border-box;letter-spacing:0}
html,body,#root{min-height:100%;margin:0}
body{background:${TOKENS.bg};font-size:14px;-webkit-font-smoothing:antialiased}
button,input,select,textarea{font:inherit;letter-spacing:0}
button{cursor:pointer}
.mono,.num{font-family:${TOKENS.fontMono};font-variant-numeric:tabular-nums}
.app{min-height:100vh}
.topbar{position:sticky;top:0;z-index:20;background:rgba(238,240,242,.88);backdrop-filter:saturate(160%) blur(14px);border-bottom:1px solid ${TOKENS.border}}
.topbar-inner{max-width:1320px;margin:0 auto;padding:14px 24px 0}
.brand-row{display:flex;align-items:center;gap:12px;min-height:40px}
.logo{width:32px;height:32px;border-radius:7px;display:grid;place-items:center;color:#fff;background:${TOKENS.accent};box-shadow:0 4px 12px rgba(224,65,27,.24);flex:0 0 auto}
.brand{min-width:0}.brand-title{font-size:16px;font-weight:700;line-height:1.2}.brand-sub{margin-top:3px;color:${TOKENS.fg3};font-size:11px}
.grow{flex:1}
.connection{display:flex;align-items:center;gap:7px;color:${TOKENS.fg2};font-size:12px;white-space:nowrap}
.dot{width:7px;height:7px;border-radius:50%;background:${TOKENS.good};box-shadow:0 0 0 3px ${TOKENS.goodSoft}}
.dot.off{background:${TOKENS.fg4};box-shadow:none}
.icon-button{width:34px;height:34px;border:0;border-radius:7px;background:transparent;color:${TOKENS.fg2};display:grid;place-items:center}
.icon-button:hover{background:${TOKENS.bg2};color:${TOKENS.fg}}
.icon-button:disabled{opacity:.45;cursor:not-allowed}
.identity-row{display:flex;align-items:flex-end;justify-content:space-between;gap:18px;padding:15px 0 12px}
.page-title{font-size:24px;line-height:1.2;font-weight:700;margin:0}.page-meta{display:flex;align-items:center;gap:8px;margin-top:7px;color:${TOKENS.fg3};font-size:12px;flex-wrap:wrap}
.facts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.fact{display:inline-flex;align-items:center;gap:6px;min-height:29px;padding:0 10px;border-radius:999px;background:${TOKENS.panel};border:1px solid ${TOKENS.border};font-size:11.5px;color:${TOKENS.fg2};white-space:nowrap}
.fact.good{color:${TOKENS.good};background:${TOKENS.goodSoft}}.fact.info{color:${TOKENS.info};background:${TOKENS.infoSoft}}
.tabs{display:flex;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tab{height:39px;padding:0 14px;border:0;border-bottom:2px solid transparent;background:transparent;color:${TOKENS.fg2};display:flex;align-items:center;gap:7px;white-space:nowrap;font-weight:600}
.tab:hover{color:${TOKENS.fg}}.tab.active{color:${TOKENS.accent};border-bottom-color:${TOKENS.accent}}
.main{max-width:1320px;margin:0 auto;padding:22px 24px 44px}
.error-banner{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;margin-bottom:14px;border-radius:7px;background:${TOKENS.accentSoft};color:#a93218;border:1px solid rgba(224,65,27,.12)}
.error-banner button{margin-left:auto;border:0;background:transparent;color:inherit;font-weight:700}
.grid-query{display:grid;grid-template-columns:minmax(380px,.78fr) minmax(0,1.22fr);gap:14px;align-items:start}
.panel{background:${TOKENS.panel};border:1px solid ${TOKENS.border};border-radius:8px;box-shadow:${TOKENS.shadowCard}}
.panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px;border-bottom:1px solid ${TOKENS.border}}
.panel-title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700}.panel-note{font-size:11.5px;color:${TOKENS.fg3}}
.panel-body{padding:18px}
.field-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.field{display:flex;flex-direction:column;gap:7px}.field.full{grid-column:1/-1}.field label{font-size:11.5px;color:${TOKENS.fg2};font-weight:600}
.input,.select,.textarea{width:100%;border:1px solid ${TOKENS.borderStrong};border-radius:6px;background:${TOKENS.panelSoft};color:${TOKENS.fg};outline:none;transition:border-color .15s,box-shadow .15s}
.input,.select{height:38px;padding:0 10px}.textarea{min-height:78px;padding:10px;resize:vertical}
.input:focus,.select:focus,.textarea:focus{border-color:${TOKENS.accent};box-shadow:0 0 0 3px rgba(224,65,27,.10)}
.input:disabled{color:${TOKENS.fg3};background:${TOKENS.bg}}
.segment{display:grid;grid-template-columns:repeat(2,1fr);padding:3px;border-radius:7px;background:${TOKENS.bg2}}
.segment.mode{grid-template-columns:repeat(4,1fr)}
.segment button{height:32px;border:0;border-radius:5px;background:transparent;color:${TOKENS.fg2};font-size:12px}
.segment button.active{background:${TOKENS.panel};color:${TOKENS.fg};box-shadow:0 1px 4px rgba(20,30,50,.10);font-weight:700}
.actions{display:flex;align-items:center;gap:8px;margin-top:18px;flex-wrap:wrap}
.button{height:36px;border:1px solid ${TOKENS.borderStrong};border-radius:7px;background:${TOKENS.panel};color:${TOKENS.fg};padding:0 13px;display:inline-flex;align-items:center;justify-content:center;gap:7px;font-weight:600}
.button:hover{background:${TOKENS.panelSoft}}.button:disabled{opacity:.5;cursor:not-allowed}
.button.primary{background:${TOKENS.accent};color:#fff;border-color:${TOKENS.accent};box-shadow:0 3px 9px rgba(224,65,27,.18)}
.button.danger{color:${TOKENS.accent};background:${TOKENS.accentSoft};border-color:transparent}.button.good{color:${TOKENS.good};background:${TOKENS.goodSoft};border-color:transparent}
.result-empty{min-height:330px;display:grid;place-items:center;padding:30px;text-align:center;color:${TOKENS.fg3}}
.empty-icon{width:42px;height:42px;border-radius:8px;background:${TOKENS.bg};display:grid;place-items:center;margin:0 auto 12px;color:${TOKENS.fg3}}
.result-summary{padding:16px 18px;border-bottom:1px solid ${TOKENS.border};display:flex;align-items:center;gap:10px;flex-wrap:wrap}.result-summary .mono{overflow-wrap:anywhere}
.result-content{padding:18px;word-break:break-word;line-height:1.72;font-size:13px}
.result-content>:first-child{margin-top:0}.result-content>:last-child{margin-bottom:0}.result-content h2{font-size:15px;margin:20px 0 8px}.result-content p{margin:8px 0}.result-content ul{padding-left:20px}.result-content code{font-family:${TOKENS.fontMono};font-size:11.5px}.result-content table{width:100%;border-collapse:collapse;table-layout:fixed;margin:12px 0}.result-content th,.result-content td{padding:7px 8px;border:1px solid ${TOKENS.borderStrong};text-align:left;vertical-align:top;overflow-wrap:anywhere}.result-content th{background:${TOKENS.panelSoft};font-size:11.5px}
.evidence{display:grid;grid-template-columns:2fr 1fr 1fr;gap:0;border-top:1px solid ${TOKENS.border};background:${TOKENS.panelSoft}}
.evidence-item{padding:13px 16px;border-right:1px solid ${TOKENS.border};min-width:0}.evidence-item:last-child{border-right:0}.evidence-label{color:${TOKENS.fg3};font-size:10.5px;margin-bottom:5px}.evidence-value{font-size:11.5px;overflow-wrap:anywhere}
.status{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:999px;font:600 11px ${TOKENS.fontMono};white-space:nowrap}
.status.succeeded,.status.completed,.status.accepted,.status.passed,.status.ready{color:${TOKENS.good};background:${TOKENS.goodSoft}}
.status.failed,.status.error,.status.rejected,.status.interrupted{color:${TOKENS.accent};background:${TOKENS.accentSoft}}
.status.running,.status.starting,.status.busy,.status.queued,.status.pending{color:${TOKENS.warn};background:${TOKENS.warnSoft}}
.status.stopped{color:${TOKENS.fg2};background:${TOKENS.bg2}}
.toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.toolbar h2{font-size:16px;margin:0}.toolbar-meta{font-size:11.5px;color:${TOKENS.fg3}}
.list{overflow:hidden}.row{display:grid;align-items:center;gap:12px;padding:13px 16px;border-bottom:1px solid ${TOKENS.border};min-height:64px}.row:last-child{border-bottom:0}.row:hover{background:${TOKENS.panelSoft}}
.task-row{grid-template-columns:minmax(0,1.2fr) 110px 90px 120px 18px;cursor:pointer}.run-row{grid-template-columns:minmax(0,1fr) 110px 150px 130px 18px}.audit-row{grid-template-columns:64px 160px minmax(160px,.8fr) minmax(170px,1fr) minmax(0,1.2fr)}
.row-main{min-width:0}.row-title{font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.row-sub{font-size:11px;color:${TOKENS.fg3};margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.row-cell{font-size:12px;color:${TOKENS.fg2};min-width:0}.row-end{color:${TOKENS.fg4}}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px}.kpi{padding:15px 16px;background:${TOKENS.panel};border:1px solid ${TOKENS.border};border-radius:8px;box-shadow:${TOKENS.shadowCard}}.kpi-label{font-size:10.5px;color:${TOKENS.fg3};text-transform:uppercase}.kpi-value{font:700 26px/1.25 ${TOKENS.fontMono};font-variant-numeric:tabular-nums;margin-top:7px}.kpi-sub{color:${TOKENS.fg3};font-size:11px;margin-top:5px}
.split{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:14px;align-items:start}.split>*{min-width:0}.detail{position:sticky;top:180px}.detail-section{padding:15px 17px;border-bottom:1px solid ${TOKENS.border}}.detail-section:last-child{border-bottom:0}.detail-label{font-size:10.5px;color:${TOKENS.fg3};margin-bottom:7px}.detail-value{line-height:1.6;word-break:break-word}.detail-pre{margin:0;white-space:pre-wrap;word-break:break-word;font:11.5px/1.65 ${TOKENS.fontMono};max-height:330px;overflow:auto}
.review{padding:15px 17px}.review-actions{display:flex;gap:8px;margin-top:10px}.review-actions .button{flex:1}
.assertions{display:flex;gap:4px;margin-top:6px;flex-wrap:wrap}.assertion{width:6px;height:6px;border-radius:50%;background:${TOKENS.fg4}}.assertion.pass{background:${TOKENS.good}}.assertion.fail{background:${TOKENS.accent}}
.audit-chain{display:flex;align-items:center;gap:7px;color:${TOKENS.good};font-size:12px}
.payload{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:11px ${TOKENS.fontMono};color:${TOKENS.fg3}}
.login{min-height:100vh;display:grid;place-items:center;padding:20px}.login-panel{width:min(420px,100%);background:${TOKENS.panel};border:1px solid ${TOKENS.border};border-radius:8px;box-shadow:${TOKENS.shadowCard};padding:24px}.login-head{display:flex;align-items:center;gap:12px;margin-bottom:20px}.login-head h1{font-size:18px;margin:0}.login-head p{font-size:12px;color:${TOKENS.fg3};margin:4px 0 0}.login-error{color:${TOKENS.accent};font-size:12px;margin-top:10px}.login-help{color:${TOKENS.fg3};font-size:11.5px;line-height:1.6;margin-top:14px}
.mobile-only{display:none}
@media(max-width:900px){.grid-query,.split{grid-template-columns:1fr}.detail{position:static}.task-row{grid-template-columns:minmax(0,1fr) 90px 18px}.task-row>.row-cell:nth-of-type(2),.task-row>.row-cell:nth-of-type(3){display:none}.run-row{grid-template-columns:minmax(0,1fr) 100px 18px}.run-row>.row-cell:nth-of-type(2),.run-row>.row-cell:nth-of-type(3){display:none}.audit-row{grid-template-columns:58px 130px minmax(0,1fr)}.audit-row>.row-cell:nth-of-type(3),.audit-row>.payload{display:none}}
@media(max-width:719px){.topbar-inner{padding:11px 14px 0}.brand-sub,.connection{display:none}.identity-row{align-items:flex-start;flex-direction:column;gap:10px;padding:13px 0 10px}.page-title{font-size:20px}.facts{justify-content:flex-start;gap:6px}.fact{font-size:10.5px;padding:0 8px}.main{padding:14px 14px 32px}.tab{padding:0 11px}.grid-query{display:block}.grid-query>.panel+ .panel{margin-top:12px}.field-grid{grid-template-columns:1fr}.field.full{grid-column:auto}.segment.mode{grid-template-columns:repeat(2,1fr);row-gap:3px}.panel-head,.panel-body{padding:14px}.result-content{padding:14px}.result-content th,.result-content td{padding:6px 4px;font-size:10.5px}.evidence{grid-template-columns:1fr 1fr}.evidence-item:first-child{grid-column:1/-1;border-bottom:1px solid ${TOKENS.border}}.kpis{grid-template-columns:repeat(2,1fr)}.kpi{padding:13px}.kpi-value{font-size:23px}.toolbar{align-items:flex-start}.row{padding:12px}.review-actions{flex-direction:column}.mobile-only{display:block}}
`

type Tab = 'query' | 'tasks' | 'benchmark' | 'audit'
type ApiErrorBody = { error?: { message?: string } }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function time(value?: string): string {
  if (value === undefined) return '-'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(parsed)
}

function duration(value?: number): string {
  if (value === undefined) return '-'
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`
  const seconds = Math.round(value / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function short(value?: string, size = 12): string {
  if (value === undefined || value.length === 0) return '-'
  return value.length <= size ? value : `${value.slice(0, size)}...`
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    stopped: '已停止', starting: '启动中', ready: '就绪', busy: '执行中', failed: '失败',
    queued: '排队中', running: '执行中', succeeded: '成功', interrupted: '已中断', canceled: '已取消',
    completed: '已完成', pending: '待复核', accepted: '已接受', rejected: '已驳回',
    passed: '通过', error: '异常',
  }
  return labels[status] ?? status
}

function executionModeLabel(mode?: string): string {
  if (mode === 'deterministic') return '确定性'
  if (mode === 'hybrid') return '混合'
  return 'Agent'
}

function Status({ value }: { value: string }): React.JSX.Element {
  return <span className={`status ${value}`}>{statusLabel(value)}</span>
}

async function readJson<T>(response: Response): Promise<T> {
  const value = await response.json() as T | ApiErrorBody
  if (!response.ok) {
    const body = value as ApiErrorBody
    throw new Error(body.error?.message ?? `请求失败（${response.status}）`)
  }
  return value as T
}

function sessionToken(): string | undefined {
  const raw = window.location.hash.replace(/^#/, '')
  if (raw.length === 0) return undefined
  const parsed = new URLSearchParams(raw)
  return parsed.get('token') ?? (raw.startsWith('token=') ? undefined : decodeURIComponent(raw))
}

function queryTitle(query?: LogQuery): string {
  if (query === undefined) return '业务任务'
  const modes: Record<LogQueryMode, string> = { latest: '最近日志', coverage: '覆盖情况', execution: '单次执行', node: '节点日志' }
  const target = query.executionId ?? query.nodeName ?? query.appId ?? '-'
  return `${modes[query.mode]} · ${target}`
}

function Login({ onAuthenticated }: { onAuthenticated: (csrf: string) => void }): React.JSX.Element {
  const [token, setToken] = useState(sessionToken() ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const login = useCallback(async (candidate: string) => {
    if (candidate.trim().length === 0) return
    setBusy(true)
    setError(undefined)
    try {
      const response = await fetch('/api/v1/session', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: candidate.trim() }),
      })
      const value = await readJson<{ csrf: string }>(response)
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
      onAuthenticated(value.csrf)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }, [onAuthenticated])

  useEffect(() => {
    const candidate = sessionToken()
    if (candidate !== undefined) void login(candidate)
  }, [login])

  return <div className="login">
    <div className="login-panel">
      <div className="login-head">
        <div className="logo"><FileText size={18} /></div>
        <div><h1>Aibaji 业务 Agent</h1><p>只读业务执行控制台</p></div>
      </div>
      <form onSubmit={event => { event.preventDefault(); void login(token) }}>
        <div className="field"><label htmlFor="console-token">控制台令牌</label><input id="console-token" className="input mono" type="password" autoComplete="current-password" value={token} onChange={event => setToken(event.target.value)} autoFocus /></div>
        <button className="button primary" style={{ width: '100%', marginTop: 14 }} disabled={busy || token.trim().length === 0}>
          {busy ? <LoaderCircle size={16} /> : <KeyRound size={16} />} {busy ? '正在验证' : '进入控制台'}
        </button>
      </form>
      {error !== undefined && <div className="login-error">{error}</div>}
      <div className="login-help">也可以通过地址片段 <span className="mono">#token=...</span> 登录。令牌验证后会从地址栏清除，服务端只保留 HttpOnly 会话。</div>
    </div>
  </div>
}

function QueryPanel({ agent, csrf, onCreated }: { agent: AgentSummary | undefined; csrf: string; onCreated: (task: PlatformTask) => void }): React.JSX.Element {
  const [environment, setEnvironment] = useState<LogQuery['environment']>('production')
  const [mode, setMode] = useState<LogQueryMode>('latest')
  const [appId, setAppId] = useState('')
  const [executionId, setExecutionId] = useState('')
  const [nodeName, setNodeName] = useState('')
  const [limit, setLimit] = useState(20)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const requiresApp = mode !== 'execution'
  const valid = agent !== undefined && agent.runtime !== 'stopped' && agent.runtime !== 'failed' &&
    (!requiresApp || appId.trim().length > 0) && (mode !== 'execution' || executionId.trim().length > 0) &&
    (mode !== 'node' || nodeName.trim().length > 0) && Number.isInteger(limit) && limit >= 1 && limit <= 100

  const submit = async (): Promise<void> => {
    if (!valid || agent === undefined) return
    setBusy(true)
    setError(undefined)
    const query: LogQuery = {
      environment,
      mode,
      limit,
      ...(requiresApp ? { appId: appId.trim() } : {}),
      ...(mode === 'execution' ? { executionId: executionId.trim() } : {}),
      ...(mode === 'node' ? { nodeName: nodeName.trim() } : {}),
    }
    try {
      const response = await fetch('/api/v1/console/log-queries', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ agentId: agent.id, query, requestId: crypto.randomUUID() }),
      })
      onCreated(await readJson<PlatformTask>(response))
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return <div className="panel">
    <div className="panel-head"><div className="panel-title"><Search size={16} />结构化查询</div><div className="panel-note">只读</div></div>
    <div className="panel-body">
      <div className="field-grid">
        <div className="field full"><label>环境</label><div className="segment">
          {(['production', 'test'] as const).map(value => <button key={value} type="button" className={environment === value ? 'active' : ''} onClick={() => setEnvironment(value)}>{value === 'production' ? '生产环境' : '测试环境'}</button>)}
        </div></div>
        <div className="field full"><label>查询模式</label><div className="segment mode">
          {([['latest', '最近'], ['coverage', '覆盖'], ['execution', '执行'], ['node', '节点']] as const).map(([value, label]) => <button key={value} type="button" className={mode === value ? 'active' : ''} onClick={() => setMode(value)}>{label}</button>)}
        </div></div>
        {requiresApp && <div className="field full"><label htmlFor="app-id">App ID</label><input id="app-id" className="input mono" value={appId} onChange={event => setAppId(event.target.value)} placeholder="例如 101" /></div>}
        {mode === 'execution' && <div className="field full"><label htmlFor="execution-id">Execution ID</label><input id="execution-id" className="input mono" value={executionId} onChange={event => setExecutionId(event.target.value)} placeholder="输入执行记录 ID" /></div>}
        {mode === 'node' && <div className="field"><label htmlFor="node-name">节点名称</label><input id="node-name" className="input mono" value={nodeName} onChange={event => setNodeName(event.target.value)} placeholder="输入节点名" /></div>}
        <div className={`field ${mode !== 'node' ? 'full' : ''}`}><label htmlFor="limit">返回条数</label><input id="limit" className="input num" type="number" min={1} max={100} value={limit} onChange={event => setLimit(Number(event.target.value))} /></div>
      </div>
      {error !== undefined && <div className="error-banner" style={{ marginTop: 14, marginBottom: 0 }}><CircleAlert size={16} /> <span>{error}</span></div>}
      <div className="actions"><button className="button primary" type="button" disabled={!valid || busy} onClick={() => void submit()}>{busy ? <LoaderCircle size={16} /> : <Send size={16} />} {busy ? '正在提交' : '提交查询'}</button>
        {agent?.runtime === 'stopped' && <span className="panel-note">请先启动 Agent</span>}
      </div>
    </div>
  </div>
}

function BusinessTaskPanel({ agent, csrf, onCreated }: { agent: AgentSummary; csrf: string; onCreated: (task: PlatformTask) => void }): React.JSX.Element {
  const [environment, setEnvironment] = useState<'production' | 'test'>('production')
  const [appId, setAppId] = useState('')
  const [primary, setPrimary] = useState('')
  const [secondary, setSecondary] = useState('')
  const [windowStart, setWindowStart] = useState('')
  const [windowEnd, setWindowEnd] = useState('')
  const [dimensions, setDimensions] = useState(['grounding', 'continuity', 'role-fit'])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const isIncident = agent.taskKind === 'incident-triage'
  const isCost = agent.taskKind === 'cost-audit'
  const isQuality = agent.taskKind === 'quality-review'
  const hasWindow = windowStart.length > 0 && windowEnd.length > 0
  const valid = agent.runtime !== 'stopped' && agent.runtime !== 'failed' && appId.trim().length > 0 && (
    isIncident ? primary.trim().length > 0 && (secondary.trim().length > 0 || hasWindow) :
      isCost ? hasWindow : primary.split(/[\s,]+/).filter(Boolean).length > 0 && dimensions.length > 0
  )
  const localIso = (value: string): string => new Date(value).toISOString()

  const submit = async (): Promise<void> => {
    if (!valid) return
    const data: Record<string, unknown> = { environment, appId: appId.trim() }
    if (isIncident) {
      data.symptom = primary.trim()
      if (secondary.trim().length > 0) data.executionId = secondary.trim()
      if (hasWindow) { data.windowStart = localIso(windowStart); data.windowEnd = localIso(windowEnd) }
    } else if (isCost) {
      data.windowStart = localIso(windowStart); data.windowEnd = localIso(windowEnd); data.timezone = 'Asia/Shanghai'
      if (primary.trim().length > 0) data.nodeName = primary.trim()
      if (secondary.trim().length > 0) data.scenario = secondary.trim()
    } else if (isQuality) {
      data.executionIds = primary.split(/[\s,]+/).map(value => value.trim()).filter(Boolean)
      data.dimensions = dimensions
    }
    setBusy(true); setError(undefined)
    try {
      const response = await fetch('/api/v1/console/tasks', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ agentId: agent.id, data, requestId: crypto.randomUUID() }),
      })
      onCreated(await readJson<PlatformTask>(response))
    } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  const dimensionOptions = [['grounding', '事实依据'], ['continuity', '连续性'], ['role-fit', '角色适配'], ['time-rhythm', '时间节奏'], ['repetition', '重复'], ['privacy', '隐私']] as const
  return <div className="panel">
    <div className="panel-head"><div className="panel-title"><Search size={16} />结构化任务</div><div className="panel-note">只读</div></div>
    <div className="panel-body"><div className="field-grid">
      <div className="field full"><label>环境</label><div className="segment">{(['production', 'test'] as const).map(value => <button key={value} type="button" className={environment === value ? 'active' : ''} onClick={() => setEnvironment(value)}>{value === 'production' ? '生产环境' : '测试环境'}</button>)}</div></div>
      <div className="field full"><label htmlFor="business-app-id">App ID</label><input id="business-app-id" className="input mono" value={appId} onChange={event => setAppId(event.target.value)} /></div>
      {isIncident && <><div className="field full"><label htmlFor="symptom">现象</label><textarea id="symptom" className="textarea" value={primary} onChange={event => setPrimary(event.target.value)} /></div><div className="field full"><label htmlFor="incident-execution">Execution ID（与时间窗二选一）</label><input id="incident-execution" className="input mono" value={secondary} onChange={event => setSecondary(event.target.value)} /></div></>}
      {isCost && <><div className="field"><label htmlFor="cost-node">节点名称（可选）</label><input id="cost-node" className="input" value={primary} onChange={event => setPrimary(event.target.value)} /></div><div className="field"><label htmlFor="cost-scenario">业务场景（可选）</label><input id="cost-scenario" className="input" value={secondary} onChange={event => setSecondary(event.target.value)} /></div></>}
      {isQuality && <><div className="field full"><label htmlFor="quality-executions">Execution IDs（最多 20 个）</label><textarea id="quality-executions" className="textarea mono" value={primary} onChange={event => setPrimary(event.target.value)} /></div><div className="field full"><label>评估维度</label><div className="segment mode">{dimensionOptions.map(([value, label]) => <button key={value} type="button" className={dimensions.includes(value) ? 'active' : ''} onClick={() => setDimensions(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value])}>{label}</button>)}</div></div></>}
      {(isIncident || isCost) && <><div className="field"><label htmlFor="window-start">开始时间{isCost ? '' : '（可选）'}</label><input id="window-start" className="input" type="datetime-local" value={windowStart} onChange={event => setWindowStart(event.target.value)} /></div><div className="field"><label htmlFor="window-end">结束时间{isCost ? '' : '（可选）'}</label><input id="window-end" className="input" type="datetime-local" value={windowEnd} onChange={event => setWindowEnd(event.target.value)} /></div></>}
    </div>
    {error !== undefined && <div className="error-banner" style={{ marginTop: 14, marginBottom: 0 }}><CircleAlert size={16} /><span>{error}</span></div>}
    <div className="actions"><button className="button primary" type="button" disabled={!valid || busy} onClick={() => void submit()}>{busy ? <LoaderCircle size={16} /> : <Send size={16} />}{busy ? '正在提交' : '提交任务'}</button></div>
    </div>
  </div>
}

function TaskResult({ task }: { task: PlatformTask | undefined }): React.JSX.Element {
  if (task === undefined) return <div className="panel"><div className="panel-head"><div className="panel-title"><FileText size={16} />任务结果</div></div><div className="result-empty"><div><div className="empty-icon"><Search size={20} /></div>提交任务后，结果和证据会显示在这里</div></div></div>
  return <div className="panel">
    <div className="panel-head"><div className="panel-title"><FileText size={16} />任务结果</div><Status value={task.status} /></div>
    <div className="result-summary"><span className="mono">{task.id}</span><span className="panel-note">{queryTitle(task.query)}</span><span className="panel-note num">{duration(task.durationMs)}</span></div>
    {task.error !== undefined ? <div className="error-banner" style={{ margin: 18 }}><CircleAlert size={17} /><span>{task.error}</span></div> :
      task.finalResponse !== undefined ? <div className="result-content"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: ({ alt }) => <span>{alt}</span> }}>{task.finalResponse}</ReactMarkdown></div> : <div className="result-empty"><div><div className="empty-icon">{task.status === 'running' ? <LoaderCircle size={20} /> : <Clock3 size={20} />}</div>{task.status === 'running' ? '正在读取业务日志' : '任务已进入队列'}</div></div>}
    {task.evidence !== undefined && <div className="evidence">
      <div className="evidence-item"><div className="evidence-label">结果 SHA-256</div><div className="evidence-value mono" title={task.evidence.sha256}>{task.evidence.sha256}</div></div>
      <div className="evidence-item"><div className="evidence-label">执行模式</div><div className="evidence-value">{executionModeLabel(task.evidence.executionMode)} · 模型{task.evidence.modelInvoked === false ? '未调用' : task.evidence.modelInvoked === true ? '已调用' : '未知'}</div></div>
      <div className="evidence-item"><div className="evidence-label">工具 / 证据包</div><div className="evidence-value num">{task.evidence.toolCallCount ?? '-'} · {short(task.evidence.bundleId, 12)}</div></div>
    </div>}
  </div>
}

function TasksView({ tasks, selectedId, onSelect }: { tasks: PlatformTask[]; selectedId: string | undefined; onSelect: (id: string) => void }): React.JSX.Element {
  const selected = tasks.find(task => task.id === selectedId) ?? tasks[0]
  const succeeded = tasks.filter(task => task.status === 'succeeded').length
  const failed = tasks.filter(task => task.status === 'failed' || task.status === 'interrupted').length
  const running = tasks.filter(task => task.status === 'running' || task.status === 'queued').length
  return <>
    <div className="kpis">
      <div className="kpi"><div className="kpi-label">全部任务</div><div className="kpi-value">{tasks.length}</div><div className="kpi-sub">当前保留窗口</div></div>
      <div className="kpi"><div className="kpi-label">执行中</div><div className="kpi-value" style={{ color: running > 0 ? TOKENS.warn : TOKENS.fg }}>{running}</div><div className="kpi-sub">排队与运行</div></div>
      <div className="kpi"><div className="kpi-label">成功</div><div className="kpi-value" style={{ color: TOKENS.good }}>{succeeded}</div><div className="kpi-sub">已生成结果</div></div>
      <div className="kpi"><div className="kpi-label">异常</div><div className="kpi-value" style={{ color: failed > 0 ? TOKENS.accent : TOKENS.fg }}>{failed}</div><div className="kpi-sub">失败与中断</div></div>
    </div>
    <div className="split">
      <div><div className="toolbar"><h2>最近任务</h2><span className="toolbar-meta num">{tasks.length} 条</span></div><div className="panel list">
        {tasks.length === 0 ? <div className="result-empty">还没有查询任务</div> : tasks.map(task => <div key={task.id} className="row task-row" onClick={() => onSelect(task.id)} style={task.id === selected?.id ? { background: TOKENS.panelSoft } : undefined}>
          <div className="row-main"><div className="row-title">{queryTitle(task.query)}</div><div className="row-sub mono">{short(task.id, 18)} · {task.source}</div></div>
          <div className="row-cell"><Status value={task.status} /></div><div className="row-cell num">{duration(task.durationMs)}</div><div className="row-cell num">{time(task.createdAt)}</div><ChevronRight className="row-end" size={16} />
        </div>)}
      </div></div>
      <div className="panel detail">{selected === undefined ? <div className="result-empty">选择一条任务查看详情</div> : <>
        <div className="panel-head"><div className="panel-title"><Braces size={16} />任务详情</div><Status value={selected.status} /></div>
        <div className="detail-section"><div className="detail-label">任务 ID</div><div className="detail-value mono">{selected.id}</div></div>
        <div className="detail-section"><div className="detail-label">创建 / 耗时</div><div className="detail-value num">{time(selected.createdAt)} · {duration(selected.durationMs)}</div></div>
        {(selected.input !== undefined || selected.query !== undefined) && <div className="detail-section"><div className="detail-label">结构化输入</div><pre className="detail-pre">{JSON.stringify(selected.input ?? selected.query, null, 2)}</pre></div>}
        {selected.finalResponse !== undefined && <div className="detail-section"><div className="detail-label">结果</div><pre className="detail-pre">{selected.finalResponse}</pre></div>}
        {selected.evidence !== undefined && <div className="detail-section"><div className="detail-label">执行与证据</div><div className="detail-value">{executionModeLabel(selected.evidence.executionMode)} · 模型{selected.evidence.modelInvoked === false ? '未调用' : selected.evidence.modelInvoked === true ? '已调用' : '未知'}</div><div className="row-sub num">工具 {selected.evidence.toolCallCount ?? '-'} · bundle {selected.evidence.bundleId ?? '-'} · hash {selected.evidence.bundleSha256 ?? selected.evidence.sha256}</div></div>}
        {selected.error !== undefined && <div className="detail-section"><div className="detail-label">错误</div><div className="detail-value" style={{ color: TOKENS.accent }}>{selected.error}</div></div>}
      </>}</div>
    </div>
  </>
}

function BenchmarkView({ runs, agent, csrf, onMutation }: { runs: BenchmarkRun[]; agent: AgentSummary | undefined; csrf: string; onMutation: (run: BenchmarkRun) => void }): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string>()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const selected = runs.find(run => run.id === selectedId) ?? runs[0]

  const post = async (path: string, payload: unknown, key: string): Promise<BenchmarkRun> => {
    setBusy(key); setError(undefined)
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(payload) })
      const run = await readJson<BenchmarkRun>(response)
      setSelectedId(run.id)
      onMutation(run)
      return run
    } catch (cause) {
      setError(errorMessage(cause)); throw cause
    } finally { setBusy(undefined) }
  }

  const runBenchmark = async (): Promise<void> => {
    if (agent === undefined) return
    try { await post('/api/v1/console/benchmarks', { agentId: agent.id }, 'run') } catch { /* error is shown inline */ }
  }
  const review = async (decision: 'accepted' | 'rejected'): Promise<void> => {
    if (selected === undefined) return
    try { await post(`/api/v1/console/benchmarks/${encodeURIComponent(selected.id)}/review`, { decision, note }, decision) } catch { /* error is shown inline */ }
  }

  return <>
    <div className="toolbar"><div><h2>业务基准评测</h2><div className="toolbar-meta" style={{ marginTop: 4 }}>自动断言和人工结论分开记录</div></div><button className="button primary" disabled={agent === undefined || busy !== undefined} onClick={() => void runBenchmark()}>{busy === 'run' ? <LoaderCircle size={16} /> : <Play size={16} />} 运行 Benchmark</button></div>
    {error !== undefined && <div className="error-banner"><CircleAlert size={16} /><span>{error}</span></div>}
    <div className="split">
      <div className="panel list">{runs.length === 0 ? <div className="result-empty"><div><div className="empty-icon"><FlaskConical size={20} /></div>还没有评测记录</div></div> : runs.map(run => <div key={run.id} className="row run-row" onClick={() => setSelectedId(run.id)} style={run.id === selected?.id ? { background: TOKENS.panelSoft } : undefined}>
        <div className="row-main"><div className="row-title">{run.suiteName}</div><div className="row-sub mono">{short(run.id, 18)} · {time(run.createdAt)}</div><div className="assertions">{run.cases.map(item => <span key={item.caseId} className={`assertion ${item.status === 'passed' ? 'pass' : item.status === 'failed' || item.status === 'error' ? 'fail' : ''}`} title={`${item.name}: ${statusLabel(item.status)}`} />)}</div></div>
        <div className="row-cell"><Status value={run.status} /></div><div className="row-cell num">{run.summary.passed}/{run.summary.total} 自动检查</div><div className="row-cell"><Status value={run.review.status} /></div><ChevronRight className="row-end" size={16} />
      </div>)}</div>
      <div className="panel detail">{selected === undefined ? <div className="result-empty">选择一轮评测查看结果</div> : <>
        <div className="panel-head"><div className="panel-title"><FlaskConical size={16} />评测结果</div><Status value={selected.status} /></div>
        <div className="detail-section"><div className="detail-label">评测 ID</div><div className="detail-value mono">{selected.id}</div></div>
        <div className="detail-section"><div className="detail-label">自动检查</div><div className="detail-value num">{selected.summary.passed} 通过 · {selected.summary.failed} 未通过 · {selected.summary.errors} 异常</div><div className="row-sub">自动检查只覆盖套件中的确定性断言，业务能力仍需人工复核。</div></div>
        <div className="detail-section"><div className="detail-label">执行身份</div><div className="detail-value mono">{selected.runnerKind ?? 'unknown'} · {selected.provider ?? 'unknown'} · {selected.model ?? 'unknown'}</div><div className="row-sub mono">suite {short(selected.suiteSha256, 16)} · config {short(selected.configHash, 16)} · profile {short(selected.harnessSha256, 16)}</div></div>
        <div className="detail-section"><div className="detail-label">用例</div>{selected.cases.map(item => <div key={item.caseId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '7px 0' }}><div><div>{item.name}</div>{item.error !== undefined && <div className="row-sub" style={{ color: TOKENS.accent }}>{item.error}</div>}</div><Status value={item.status} /></div>)}</div>
        <div className="review"><div className="detail-label">人工复核</div><textarea className="textarea" value={note} onChange={event => setNote(event.target.value)} placeholder="填写接受或驳回原因（可选）" maxLength={2000} disabled={selected.status !== 'completed'} />
          <div className="review-actions"><button className="button good" disabled={selected.status !== 'completed' || busy !== undefined} onClick={() => void review('accepted')}><CheckCircle2 size={16} />接受</button><button className="button danger" disabled={selected.status !== 'completed' || busy !== undefined} onClick={() => void review('rejected')}><XCircle size={16} />驳回</button></div>
          <div className="row-sub" style={{ marginTop: 9 }}>当前结论：{statusLabel(selected.review.status)}{selected.review.reviewedAt !== undefined ? ` · ${time(selected.review.reviewedAt)}` : ''}</div>
        </div>
      </>}</div>
    </div>
  </>
}

function AuditView({ events, valid }: { events: AuditEvent[]; valid: boolean }): React.JSX.Element {
  return <>
    <div className="toolbar"><div><h2>审计事件链</h2><div className="toolbar-meta" style={{ marginTop: 4 }}>按序列记录任务、评测和运行状态变化</div></div><div className="audit-chain" style={valid ? undefined : { color: TOKENS.accent }}>{valid ? <ShieldCheck size={16} /> : <CircleAlert size={16} />}{valid ? '哈希链完整' : '完整性校验失败'}</div></div>
    <div className="panel list">{events.length === 0 ? <div className="result-empty">还没有审计事件</div> : events.map(event => <div className="row audit-row" key={`${event.sequence}-${event.hash}`}>
      <div className="row-cell num">#{event.sequence}</div><div className="row-cell num">{time(event.at)}</div><div className="row-main"><div className="row-title">{event.type}</div><div className="row-sub">{event.actor}</div></div><div className="row-cell mono" title={event.subject}>{short(event.subject, 24)}</div><div className="payload" title={JSON.stringify(event.payload)}>{JSON.stringify(event.payload)}</div>
    </div>)}</div>
  </>
}

function ConsoleApp({ initialCsrf }: { initialCsrf: string }): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('query')
  const [snapshot, setSnapshot] = useState<PlatformSnapshot>()
  const [selectedAgentId, setSelectedAgentId] = useState<string>()
  const [selectedTaskId, setSelectedTaskId] = useState<string>()
  const [refreshing, setRefreshing] = useState(false)
  const [mutating, setMutating] = useState(false)
  const [error, setError] = useState<string>()
  const agent = snapshot?.agents.find(item => item.id === selectedAgentId) ?? snapshot?.agents[0]

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    try {
      const value = await readJson<PlatformSnapshot>(await fetch('/api/v1/console/snapshot'))
      setSnapshot(value); setSelectedAgentId(current => current ?? value.agents[0]?.id); setError(undefined)
    } catch (cause) { setError(errorMessage(cause)) } finally { setRefreshing(false) }
  }, [])

  useEffect(() => {
    void refresh()
    const stream = new EventSource('/api/v1/console/events')
    const receive = (event: MessageEvent<string>): void => {
      try { setSnapshot(JSON.parse(event.data) as PlatformSnapshot); setError(undefined) } catch { setError('实时事件包含无效数据') }
    }
    stream.addEventListener('snapshot', receive as EventListener)
    stream.onerror = () => setError('实时连接已断开，正在自动重连')
    return () => stream.close()
  }, [refresh])

  const mutateAgent = async (action: 'start' | 'stop'): Promise<void> => {
    if (agent === undefined) return
    setMutating(true); setError(undefined)
    try {
      const response = await fetch(`/api/v1/console/agents/${encodeURIComponent(agent.id)}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': initialCsrf }, body: '{}' })
      setSnapshot(await readJson<PlatformSnapshot>(response))
    } catch (cause) { setError(errorMessage(cause)) } finally { setMutating(false) }
  }

  const agentTasks = snapshot?.tasks.filter(task => task.agentId === agent?.id) ?? []
  const agentBenchmarks = snapshot?.benchmarkRuns.filter(run => run.agentId === agent?.id) ?? []
  const selectedTask = agentTasks.find(task => task.id === selectedTaskId) ?? agentTasks[0]
  const tabs: Array<{ key: Tab; label: string; icon: LucideIcon }> = [
    { key: 'query', label: '查询', icon: Search }, { key: 'tasks', label: '任务', icon: ClipboardList }, { key: 'benchmark', label: '评测', icon: FlaskConical }, { key: 'audit', label: '审计', icon: ShieldCheck },
  ]

  return <div className="app">
    <header className="topbar"><div className="topbar-inner">
      <div className="brand-row"><div className="logo"><FileText size={18} /></div><div className="brand"><div className="brand-title">Aibaji 业务 Agent</div><div className="brand-sub mono">READ-ONLY OPERATIONS</div></div><div className="grow" />
        <div className="connection"><span className={`dot ${snapshot === undefined ? 'off' : ''}`} />{snapshot === undefined ? '正在连接' : `已连接 · ${time(snapshot.generatedAt)}`}</div>
        <button className="icon-button" title="刷新" aria-label="刷新" disabled={refreshing} onClick={() => void refresh()}><RefreshCw size={17} /></button>
      </div>
      <div className="identity-row"><div><h1 className="page-title">业务 Agent 控制台</h1><div className="page-meta"><span>执行任务</span><span>·</span><span>查看证据</span><span>·</span><span>复核评测</span><span className="mobile-only">· 已连接 {snapshot === undefined ? '' : time(snapshot.generatedAt)}</span></div></div>
        <div className="facts"><span className="fact good"><WifiOff size={13} />外部联网：关闭</span><span className="fact info"><Database size={13} />数据源：Aibaji 业务日志</span><span className="fact"><Activity size={13} />模型：Kimi Code K3</span></div>
      </div>
      <nav className="tabs" aria-label="控制台页面">{tabs.map(item => { const Icon = item.icon; return <button key={item.key} className={`tab ${tab === item.key ? 'active' : ''}`} onClick={() => setTab(item.key)}><Icon size={15} />{item.label}</button> })}</nav>
    </div></header>
    <main className="main">
      {error !== undefined && <div className="error-banner"><CircleAlert size={17} /><span>{error}</span><button onClick={() => setError(undefined)}>关闭</button></div>}
      {snapshot?.configError !== undefined && <div className="error-banner"><CircleAlert size={17} /><span>{snapshot.configError}</span></div>}
      {agent !== undefined && <div className="panel" style={{ marginBottom: 14 }}><div className="panel-head">
        <div><div className="panel-title"><LockKeyhole size={16} />{agent.name}</div><div className="panel-note" style={{ marginTop: 5 }}>{agent.permissionMode === 'read-only' ? '只读权限' : agent.permissionMode} · {executionModeLabel(agent.executionMode)}执行 · {agent.queuedTasks} 排队 · {agent.runningTasks} 执行中</div></div>
        <div className="actions" style={{ marginTop: 0 }}><select className="input" aria-label="选择 Agent" value={agent.id} onChange={event => setSelectedAgentId(event.target.value)}>{snapshot?.agents.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><Status value={agent.runtime} />{agent.runtime === 'stopped' || agent.runtime === 'failed' ? <button className="button primary" disabled={mutating} onClick={() => void mutateAgent('start')}><Play size={15} />启动</button> : <button className="button" disabled={mutating || agent.runtime === 'busy'} onClick={() => void mutateAgent('stop')}><Square size={14} />停止</button>}</div>
      </div>{agent.lastError !== undefined && <div className="error-banner" style={{ margin: 14 }}><CircleAlert size={16} /><span>{agent.lastError}</span></div>}</div>}
      {snapshot === undefined ? <div className="panel"><div className="result-empty"><div><div className="empty-icon"><LoaderCircle size={20} /></div>正在载入控制台</div></div></div> : <>
        {tab === 'query' && <div className="grid-query">{agent?.taskKind === 'log-query' || agent === undefined ? <QueryPanel agent={agent} csrf={initialCsrf} onCreated={task => { setSelectedTaskId(task.id); setSnapshot(current => current === undefined ? current : { ...current, tasks: [task, ...current.tasks.filter(item => item.id !== task.id)] }) }} /> : <BusinessTaskPanel agent={agent} csrf={initialCsrf} onCreated={task => { setSelectedTaskId(task.id); setSnapshot(current => current === undefined ? current : { ...current, tasks: [task, ...current.tasks.filter(item => item.id !== task.id)] }) }} />}<TaskResult task={selectedTask} /></div>}
        {tab === 'tasks' && <TasksView tasks={agentTasks} selectedId={selectedTaskId} onSelect={setSelectedTaskId} />}
        {tab === 'benchmark' && <BenchmarkView runs={agentBenchmarks} agent={agent} csrf={initialCsrf} onMutation={run => setSnapshot(current => current === undefined ? current : { ...current, benchmarkRuns: [run, ...current.benchmarkRuns.filter(item => item.id !== run.id)] })} />}
        {tab === 'audit' && <AuditView events={snapshot.audit} valid={snapshot.auditValid} />}
      </>}
    </main>
  </div>
}

function Root(): React.JSX.Element {
  const [csrf, setCsrf] = useState<string>()
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    if (sessionToken() !== undefined) { setChecking(false); return }
    void fetch('/api/v1/session').then(response => readJson<{ csrf: string }>(response)).then(value => setCsrf(value.csrf)).catch(() => undefined).finally(() => setChecking(false))
  }, [])

  return <><style>{CSS}</style>{checking ? <div className="login"><div className="connection"><span className="dot off" />正在检查会话</div></div> : csrf === undefined ? <Login onAuthenticated={setCsrf} /> : <ConsoleApp initialCsrf={csrf} />}</>
}

const root = document.getElementById('root')
if (root === null) throw new Error('missing #root mount point')
createRoot(root).render(<Root />)
