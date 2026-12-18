import { useId, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/Button'
import type { AppLanguage } from '@/stores/use-app-store'
import { DELIVERY_CHECKPOINTS, deliveryCheckpointForStatus, isDeliveryCheckpointActive } from '../../../shared/types/complex-delivery'
import type { ComplexDeliveryDetail, ComplexDeliveryStatus, DeliveryVerificationRecipe, RunDeliveryAnalysisInput } from '../../../shared/types/complex-delivery'
import { DeliveryAcceptancePanel, DeliveryMergeReceiptPanel } from './DeliveryAcceptancePanel'
import { DeliverySourcePanel } from './DeliverySourcePanel'

export const deliveryStatusLabels: Record<AppLanguage, Record<ComplexDeliveryStatus, string>> = {
  zh: { 'awaiting-analysis': '等待需求分析', analyzing: '主流程 Agent 正在分析', 'checking-analysis': '检查 Agent 正在复核',
    'analysis-passed': '分析检查通过', 'analysis-needs-changes': '分析需要修订', 'analysis-needs-decision': '等待业务决定',
    'analysis-blocked': '分析受阻', 'analysis-failed': '分析失败', 'analysis-stopped': '分析已停止', 'analysis-interrupted': '分析已中断',
    'designing-solution': '主流程 Agent 正在制定方案', 'checking-solution': '检查 Agent 正在复核方案', 'solution-passed': '方案检查通过',
    'solution-needs-changes': '方案需要修订', 'solution-needs-decision': '方案等待业务决定', 'solution-blocked': '方案受阻',
    'solution-failed': '方案制定失败', 'solution-stopped': '方案制定已停止', 'solution-interrupted': '方案制定已中断',
    'creating-plan': '主流程 Agent 正在制定规划', 'checking-plan': '检查 Agent 正在复核规划', 'plan-passed': '规划检查通过',
    'plan-needs-changes': '规划需要修订', 'plan-needs-decision': '规划等待业务决定', 'plan-blocked': '规划受阻',
    'plan-failed': '规划制定失败', 'plan-stopped': '规划制定已停止', 'plan-interrupted': '规划制定已中断',
    'defining-tasks': '主流程 Agent 正在拆分任务', 'checking-tasks': '检查 Agent 正在复核任务', 'tasks-passed': '任务检查通过',
    'tasks-needs-changes': '任务需要修订', 'tasks-needs-decision': '任务等待业务决定', 'tasks-blocked': '任务拆分受阻',
    'tasks-failed': '任务拆分失败', 'tasks-stopped': '任务拆分已停止', 'tasks-interrupted': '任务拆分已中断',
    'executing-delivery': '主流程 Agent 正在隔离执行', 'checking-execution': '检查 Agent 正在复核实际补丁', 'execution-passed': '执行检查通过，待人工验收',
    'execution-needs-changes': '执行结果需要修订', 'execution-needs-decision': '执行等待业务决定', 'execution-blocked': '执行检查受阻',
    'execution-failed': '执行失败', 'execution-stopped': '执行已停止', 'execution-interrupted': '执行已中断' },
  en: { 'awaiting-analysis': 'Awaiting analysis', analyzing: 'Author Agent is analyzing', 'checking-analysis': 'Checker Agent is reviewing',
    'analysis-passed': 'Analysis passed review', 'analysis-needs-changes': 'Analysis needs changes', 'analysis-needs-decision': 'Awaiting business decision',
    'analysis-blocked': 'Analysis blocked', 'analysis-failed': 'Analysis failed', 'analysis-stopped': 'Analysis stopped', 'analysis-interrupted': 'Analysis interrupted',
    'designing-solution': 'Author Agent is designing the solution', 'checking-solution': 'Checker Agent is reviewing the solution', 'solution-passed': 'Solution passed review',
    'solution-needs-changes': 'Solution needs changes', 'solution-needs-decision': 'Solution awaiting business decision', 'solution-blocked': 'Solution blocked',
    'solution-failed': 'Solution design failed', 'solution-stopped': 'Solution design stopped', 'solution-interrupted': 'Solution design interrupted',
    'creating-plan': 'Author Agent is creating the plan', 'checking-plan': 'Checker Agent is reviewing the plan', 'plan-passed': 'Plan passed review',
    'plan-needs-changes': 'Plan needs changes', 'plan-needs-decision': 'Plan awaiting business decision', 'plan-blocked': 'Plan blocked',
    'plan-failed': 'Planning failed', 'plan-stopped': 'Planning stopped', 'plan-interrupted': 'Planning interrupted',
    'defining-tasks': 'Author Agent is defining tasks', 'checking-tasks': 'Checker Agent is reviewing tasks', 'tasks-passed': 'Tasks passed review',
    'tasks-needs-changes': 'Tasks need changes', 'tasks-needs-decision': 'Tasks awaiting business decision', 'tasks-blocked': 'Task definition blocked',
    'tasks-failed': 'Task definition failed', 'tasks-stopped': 'Task definition stopped', 'tasks-interrupted': 'Task definition interrupted',
    'executing-delivery': 'Author Agent is implementing in isolation', 'checking-execution': 'Checker Agent is reviewing the actual patch', 'execution-passed': 'Execution passed review, awaiting manual acceptance',
    'execution-needs-changes': 'Execution needs changes', 'execution-needs-decision': 'Execution awaiting business decision', 'execution-blocked': 'Execution review blocked',
    'execution-failed': 'Execution failed', 'execution-stopped': 'Execution stopped', 'execution-interrupted': 'Execution interrupted' },
  ja: { 'awaiting-analysis': '要件分析待ち', analyzing: '担当エージェントが分析中', 'checking-analysis': '確認エージェントが審査中',
    'analysis-passed': '分析の審査に合格', 'analysis-needs-changes': '分析の修正が必要', 'analysis-needs-decision': '業務判断待ち',
    'analysis-blocked': '分析保留', 'analysis-failed': '分析失敗', 'analysis-stopped': '分析停止', 'analysis-interrupted': '分析中断',
    'designing-solution': '担当エージェントが技術設計中', 'checking-solution': '確認エージェントが技術設計を審査中', 'solution-passed': '技術設計の審査に合格',
    'solution-needs-changes': '技術設計の修正が必要', 'solution-needs-decision': '技術設計は業務判断待ち', 'solution-blocked': '技術設計保留',
    'solution-failed': '技術設計失敗', 'solution-stopped': '技術設計停止', 'solution-interrupted': '技術設計中断',
    'creating-plan': '担当エージェントが計画を作成中', 'checking-plan': '確認エージェントが計画を審査中', 'plan-passed': '計画の審査に合格',
    'plan-needs-changes': '計画の修正が必要', 'plan-needs-decision': '計画は業務判断待ち', 'plan-blocked': '計画保留',
    'plan-failed': '計画作成失敗', 'plan-stopped': '計画作成停止', 'plan-interrupted': '計画作成中断',
    'defining-tasks': '担当エージェントがタスクを作成中', 'checking-tasks': '確認エージェントがタスクを審査中', 'tasks-passed': 'タスクの審査に合格',
    'tasks-needs-changes': 'タスクの修正が必要', 'tasks-needs-decision': 'タスクは業務判断待ち', 'tasks-blocked': 'タスク作成保留',
    'tasks-failed': 'タスク作成失敗', 'tasks-stopped': 'タスク作成停止', 'tasks-interrupted': 'タスク作成中断',
    'executing-delivery': '担当エージェントが隔離作業ツリーで実装中', 'checking-execution': '確認エージェントが実際のパッチを審査中', 'execution-passed': '実行の審査に合格、手動受け入れ待ち',
    'execution-needs-changes': '実行結果の修正が必要', 'execution-needs-decision': '実行は業務判断待ち', 'execution-blocked': '実行結果の審査保留',
    'execution-failed': '実行失敗', 'execution-stopped': '実行停止', 'execution-interrupted': '実行中断' },
}

const copy = {
  zh: { start: '开始需求分析', retry: '继续分析', stop: '停止分析', startSolution: '开始方案制定', retrySolution: '继续方案制定', stopSolution: '停止方案制定',
    decision: '你的业务决定', submit: '提交决定并复查', reanalyze: '提交决定并重新分析', check: '检查 Agent 结论', missing: '交付记录已不可用。', reload: '重新读取状态' },
  en: { start: 'Start analysis', retry: 'Resume analysis', stop: 'Stop analysis', startSolution: 'Start solution design', retrySolution: 'Resume solution design', stopSolution: 'Stop solution design',
    decision: 'Your business decision', submit: 'Submit decision and recheck', reanalyze: 'Submit decision and restart analysis', check: 'Checker Agent findings', missing: 'This delivery is no longer available.', reload: 'Reload status' },
  ja: { start: '要件分析を開始', retry: '分析を再開', stop: '分析を停止', startSolution: '技術設計を開始', retrySolution: '技術設計を再開', stopSolution: '技術設計を停止',
    decision: '業務判断', submit: '判断を送信して再確認', reanalyze: '判断を送信して再分析', check: '確認エージェントの所見', missing: 'このデリバリーは利用できません。', reload: '状態を再読み込み' },
}

const planCopy = {
  zh: { start: '开始规划制定', retry: '继续规划制定', stop: '停止规划制定' },
  en: { start: 'Start delivery planning', retry: 'Resume planning', stop: 'Stop planning' },
  ja: { start: '計画作成を開始', retry: '計画作成を再開', stop: '計画作成を停止' },
}

const taskCopy = {
  zh: { start: '开始任务拆分', retry: '继续任务拆分', stop: '停止任务拆分' },
  en: { start: 'Start defining tasks', retry: 'Resume defining tasks', stop: 'Stop defining tasks' },
  ja: { start: 'タスク作成を開始', retry: 'タスク作成を再開', stop: 'タスク作成を停止' },
}

const executionCopy = {
  zh: { start: '开始隔离执行', retry: '继续隔离执行', stop: '停止执行', verification: '项目验证', patchOnly: '先生成补丁', target: '项目内测试路径',
    isolated: '测试使用隔离的数据库、消息和外部服务', patch: '查看 Git 补丁', progress: '已完成任务',
    hint: '选定的测试会在基线和补丁各自的验证副本中运行。补丁须有通过的测试证据才能放行。' },
  en: { start: 'Start isolated execution', retry: 'Resume isolated execution', stop: 'Stop execution', verification: 'Project verification', patchOnly: 'Generate a patch first', target: 'Repository-relative test path',
    isolated: 'The test uses isolated databases, messaging and external services', patch: 'Inspect Git patch', progress: 'Tasks completed',
    hint: 'The selected test runs in separate copies of the baseline and patch. Release requires passing test evidence.' },
  ja: { start: '隔離実行を開始', retry: '隔離実行を再開', stop: '実行を停止', verification: 'プロジェクトの検証', patchOnly: '先にパッチを生成', target: 'テストのリポジトリ相対パス',
    isolated: 'テストは隔離されたデータベース、メッセージ、外部サービスを使用', patch: 'Git パッチを確認', progress: '完了タスク',
    hint: '選択したテストは基準とパッチの別々のコピーで実行されます。リリースには成功したテスト結果が必要です。' },
}

export function DeliveryCheckpointPanel({ run, conversationId, language, onUpdate }: {
  run: ComplexDeliveryDetail
  conversationId: string
  language: AppLanguage
  onUpdate: (run: ComplexDeliveryDetail) => void
}) {
  const labels = copy[language]
  const executionLabels = executionCopy[language]
  const savedRecipe = run.execution?.candidates.at(-1)?.executionResult?.recipe
  const [testKind, setTestKind] = useState<DeliveryVerificationRecipe['kind'] | ''>(savedRecipe?.kind ?? '')
  const [testTarget, setTestTarget] = useState(savedRecipe?.target ?? '')
  const [isolated, setIsolated] = useState(savedRecipe?.isolated ?? false)
  const [sending, setSending] = useState(false)
  const [decision, setDecision] = useState('')
  const [error, setError] = useState('')
  const [recovery, setRecovery] = useState<RunDeliveryAnalysisInput['recovery']>()
  const [repairTaskIds, setRepairTaskIds] = useState<string[]>(run.execution?.progress?.repair?.taskIds ?? [])
  const decisionField = useId()
  const verificationField = useId()
  const active = isDeliveryCheckpointActive(run.status)
  const stage = deliveryCheckpointForStatus(run.status)
  const checkpoint = run[stage]
  const checkpointError = language === 'zh' ? checkpoint?.error
    ?.replace('The model did not complete its checkpoint response.', '上次模型回复未完整返回。已保存的候选文档仍保留，可继续此阶段；若再次发生，请检查单次输出预算和模型连接。')
    .replace('A required text field is empty or too long.', '回复包含空字段或超长字段，未通过格式校验。可继续此阶段重新生成结果，已保存的文档仍保留。') : checkpoint?.error
  const candidate = checkpoint?.candidates.at(-1)
  const documents = { analysis: run.analysisDocument, solution: run.solutionDocument, plan: run.planDocument, tasks: run.tasksDocument, execution: run.executionDocument }
  const review = documents[stage] ? candidate?.review : undefined
  const waitingForDecision = run.status.endsWith('-needs-decision')
  const passed = run.status.endsWith('-passed')
  const nextStage = passed ? DELIVERY_CHECKPOINTS[DELIVERY_CHECKPOINTS.indexOf(stage) + 1] ?? stage : stage
  const firstAttempt = nextStage !== stage || run.status === 'awaiting-analysis'
  const actions = {
    analysis: { start: labels.start, retry: labels.retry, stop: labels.stop },
    solution: { start: labels.startSolution, retry: labels.retrySolution, stop: labels.stopSolution },
    plan: planCopy[language],
    tasks: taskCopy[language],
    execution: executionLabels,
  }
  const contractPending = Boolean(run.contract && (!run.contract.confirmedRequirement || (['solution-passed', 'plan-passed', 'tasks-passed'].includes(run.status) && run.contract.dsl?.review.verdict !== 'pass')))
  const showVerification = nextStage === 'execution' && !active && !waitingForDecision && run.status !== 'execution-passed'
  const progress = stage === 'execution' ? run.execution?.progress : undefined
  const rejection = run.acceptanceDecisions?.at(-1)?.verdict
  const returned = (rejection?.outcome === 'implementation' && run.status === 'execution-needs-changes')
    || (rejection?.outcome === 'business' && run.status === 'analysis-needs-changes')
  const pendingSource = Boolean(run.source.preflight?.files.length && !run.source.confirmed)
  const recovering = showVerification && stage === 'execution' && Boolean(run.executionDocument && candidate?.executionResult)
  const needsRepair = recovering && (review?.verdict === 'revise' || returned)
  const recoveryMode = needsRepair ? 'revise' : recovery
  const recoveryLabels = {
    zh: { auto: '按保存结果继续', review: '仅重新复核', verify: '仅重新运行验证并复核', revise: '修订选定任务', hint: '保留已有补丁；选中任务的后续依赖任务也会重新执行。', select: '选择需要修订的任务', action: '恢复方式' },
    en: { auto: 'Continue from saved results', review: 'Retry review only', verify: 'Rerun verification and review', revise: 'Repair selected tasks', hint: 'Keep the existing patch. Tasks depending on your selection will also run again.', select: 'Select tasks to repair', action: 'Recovery action' },
    ja: { auto: '保存結果から再開', review: '審査のみ再実行', verify: '検証と審査を再実行', revise: '選択タスクを修正', hint: '既存パッチを保持し、選択したタスクの後続依存タスクも再実行します。', select: '修正するタスクを選択', action: '再開方法' },
  }[language]

  async function send(action: () => Promise<void>) {
    setSending(true)
    setError('')
    try {
      await action()
      const updated = await window.eva.complexDelivery.get(conversationId, run.id)
      if (!updated) throw new Error(labels.missing)
      setDecision('')
      onUpdate(updated)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      const updated = await window.eva.complexDelivery.get(conversationId, run.id).catch(() => null)
      if (updated) onUpdate(updated)
    } finally {
      setSending(false)
    }
  }

  function start(input?: RunDeliveryAnalysisInput['decision']) {
    const api = window.eva.complexDelivery
    const verification = nextStage === 'execution' && testKind && !input
      ? { kind: testKind, target: testTarget.trim(), isolated } : undefined
    const payload = { runId: run.id, language, decision: input, verification,
      recovery: recovering && !input ? recoveryMode : undefined, repairTaskIds: recovering && recoveryMode === 'revise' && !input ? repairTaskIds : undefined }
    const startCheckpoint = nextStage === 'execution' && !input ? api.executeDelivery : api.advance
    return send(() => startCheckpoint(conversationId, payload))
  }

  function stop() {
    const api = window.eva.complexDelivery
    const stopCheckpoint = { analysis: api.stopAnalysis, solution: api.stopSolution, plan: api.stopPlan, tasks: api.stopTasks, execution: api.stopDeliveryExecution }
    return send(() => stopCheckpoint[stage](conversationId, run.id))
  }

  function submitDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (candidate && decision.trim() && !sending) void start({ candidateId: candidate.id, text: decision })
  }

  return <div className="space-y-3">
    <DeliverySourcePanel run={run} language={language} sending={sending} choose={sourceChoice => void send(() => window.eva.complexDelivery.advance(conversationId, { runId: run.id, language, sourceChoice }))} />
    {run.mergeReceipt && <DeliveryMergeReceiptPanel receipt={run.mergeReceipt} language={language} />}
    {(error || checkpointError) && <p role="alert" className="break-words text-sm text-red-600 dark:text-red-300">{error || checkpointError}</p>}
    {returned && rejection && 'reason' in rejection && <p className="whitespace-pre-wrap break-words text-sm text-[var(--text-secondary)]">{rejection.reason}</p>}
    {progress && <p className="text-xs text-[var(--text-secondary)]">
      {executionLabels.progress} {progress.tasks.length}/{run.tasks?.candidates.at(-1)?.taskOutline?.tasks.length ?? progress.tasks.length}
      {progress.currentTaskId ? ` · ${progress.currentTaskId}` : ''}
    </p>}
    {showVerification && !run.merged && <div className="space-y-2 text-sm text-[var(--text-primary)]">
      {recovering && <>
        <label className="flex flex-wrap items-center gap-2">{recoveryLabels.action}
          <select aria-label={recoveryLabels.action} value={recoveryMode ?? ''} onChange={event => setRecovery((event.target.value || undefined) as typeof recovery)}
            className="rounded-md border border-[var(--ui-border-strong)] bg-[var(--bg-input)] px-2 py-1">
            {!needsRepair && <><option value="">{recoveryLabels.auto}</option><option value="review">{recoveryLabels.review}</option><option value="verify">{recoveryLabels.verify}</option></>}
            <option value="revise">{recoveryLabels.revise}</option>
          </select>
        </label>
        {recoveryMode === 'revise' && <fieldset className="space-y-1"><legend>{recoveryLabels.select}</legend>
          {run.tasks?.candidates.at(-1)?.taskOutline?.tasks.map(task => <label key={task.id} className="flex items-start gap-2">
            <input type="checkbox" value={task.id} checked={repairTaskIds.includes(task.id)} onChange={event => setRepairTaskIds(ids => event.target.checked ? [...ids, task.id] : ids.filter(id => id !== task.id))} />
            <span>{task.id} · {task.title}</span>
          </label>)}<p className="text-xs text-[var(--text-secondary)]">{recoveryLabels.hint}</p>
        </fieldset>}
      </>}
      <label className="flex flex-wrap items-center gap-2" htmlFor={verificationField}>
        {executionLabels.verification}
        <select className="rounded-md border border-[var(--ui-border-strong)] bg-[var(--bg-input)] px-2 py-1" id={verificationField} value={testKind}
          onChange={event => { setTestKind(event.target.value as typeof testKind); setTestTarget(event.target.value === 'maven-test' ? 'pom.xml' : '') }}>
          <option value="">{executionLabels.patchOnly}</option><option value="node-test">Node.js test</option><option value="maven-test">Maven test</option>
        </select>
      </label>
      {testKind && <>
        <label className="block" htmlFor={`${verificationField}-target`}>{executionLabels.target}</label>
        <input id={`${verificationField}-target`} value={testTarget} maxLength={500} onChange={event => setTestTarget(event.target.value)}
          placeholder={testKind === 'node-test' ? 'tests/refund.test.mjs' : 'pom.xml'}
          className="w-full rounded-md border border-[var(--ui-border-strong)] bg-[var(--bg-input)] px-3 py-2" />
        <label className="flex items-center gap-2"><input type="checkbox" checked={isolated} onChange={event => setIsolated(event.target.checked)} />{executionLabels.isolated}</label>
      </>}
      <p className="text-xs text-[var(--text-secondary)]">{executionLabels.hint}</p>
    </div>}
    {active && <Button size="sm" variant="outline" disabled={sending} onClick={() => void stop()}>{actions[stage].stop}</Button>}
    {!contractPending && !run.finalizing && !pendingSource && !run.merged && !run.advancing && !active && !waitingForDecision && !(passed && nextStage === stage) && <Button size="sm" disabled={sending || Boolean(showVerification && testKind && !testTarget.trim()) || Boolean(recovering && recoveryMode === 'revise' && !repairTaskIds.length)} onClick={() => void start()}>
      {recovering ? recoveryLabels[recoveryMode ?? 'auto'] : firstAttempt ? actions[nextStage].start : actions[nextStage].retry}
    </Button>}
    {review && !returned && <div className="rounded-md border border-[var(--ui-border-strong)] px-3 py-2 text-sm text-[var(--text-primary)]">
      <h4 className="font-medium">{labels.check}</h4>
      {review.summary && <p className="mt-1 break-words">{review.summary}</p>}
      {review.findings.length > 0 && <ol className="mt-2 list-decimal space-y-2 pl-5">
        {review.findings.map((finding, index) => <li key={index} className="break-words">
          <p>{finding.detail}</p><p className="text-[var(--text-secondary)]">{finding.resolution}</p>
        </li>)}
      </ol>}
    </div>}
    {waitingForDecision && <form onSubmit={submitDecision} className="space-y-2">
      <label htmlFor={decisionField} className="block text-sm font-medium text-[var(--text-primary)]">{labels.decision}</label>
      <textarea id={decisionField} value={decision} onChange={event => setDecision(event.target.value)} required disabled={sending} maxLength={12_000} rows={3}
        className="w-full rounded-md border border-[var(--ui-border-strong)] bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-200" />
      <Button type="submit" size="sm" disabled={!decision.trim() || sending}>{stage === 'analysis' ? labels.submit : labels.reanalyze}</Button>
    </form>}
    {Object.entries(documents).map(([name, document]) =>
      document && <details key={name} data-delivery-document={name} className="rounded-md border border-[var(--ui-border-strong)] text-[var(--text-primary)]">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{name}.md</summary>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-[var(--ui-border-strong)] px-3 py-2 text-sm leading-relaxed">{document}</pre>
      </details>)}
    {run.patchPath && <details className="rounded-md border border-[var(--ui-border-strong)] text-[var(--text-primary)]">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{executionLabels.patch}</summary>
      <p className="select-all break-all px-3 pb-2 text-xs text-[var(--text-secondary)]">{run.patchPath}</p>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-[var(--ui-border-strong)] px-3 py-2 text-xs">{run.patchPreview}</pre>
    </details>}
    {run.manualAcceptance && <DeliveryAcceptancePanel key={`${run.manualAcceptance.basis.id}-${run.manualAcceptance.basis.formalSha256 ?? ''}`} run={run} language={language} sending={sending}
      accept={verdict => void send(() => window.eva.complexDelivery.submitAcceptance(conversationId, { runId: run.id, basis: run.manualAcceptance!.basis, verdict }))}
      check={acceptanceId => void send(() => window.eva.complexDelivery.checkIntegration(conversationId, run.id, acceptanceId))}
      merge={input => void send(async () => { await window.eva.complexDelivery.merge(conversationId, input) })} />}
  </div>
}
