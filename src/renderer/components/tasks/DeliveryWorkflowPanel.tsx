import { DeliveryContractPanel } from './DeliveryContractPanel'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { useAppStore } from '@/stores/use-app-store'
import type { ComplexDeliveryDetail, ComplexDeliverySummary, DeliveryCheckpoint } from '../../../shared/types/complex-delivery'
import { isDeliveryCheckpointActive } from '../../../shared/types/complex-delivery'
import { DeliveryCheckpointPanel, deliveryStatusLabels } from '../chat/DeliveryCheckpointPanel'
import { DeliveryDashboard } from './DeliveryDashboard'
import { DeliveryHistory } from './DeliveryHistory'
import { deliveryAcceptedLabel, deliveryMergedLabel } from '../chat/DeliveryAcceptancePanel'

const copy = {
  zh: { heading: '流程导航', choose: '本会话流程记录', empty: '本会话还没有流程记录', hint: '在对话中提出需求，由 Eva 启动流程后，阶段、文档和待处理事项会显示在这里。', loading: '正在读取流程…', retry: '重新读取', missing: '未找到这条流程记录。', failed: '流程读取失败。', source: '来源提交', stages: ['分析', '方案', '规划', '任务', '执行'] },
  en: { heading: 'Workflow', choose: 'Workflows in this chat', empty: 'No workflows in this chat', hint: 'Ask Eva to start a delivery in chat. Its stages, documents and pending actions will appear here.', loading: 'Loading workflow…', retry: 'Reload', missing: 'This workflow was not found.', failed: 'Could not load the workflow.', source: 'Source commit', stages: ['Analysis', 'Solution', 'Plan', 'Tasks', 'Execution'] },
  ja: { heading: 'フロー', choose: 'このチャットのフロー', empty: 'フローはまだありません', hint: 'チャットで Eva に依頼すると、開始したフローの段階、文書と確認事項がここに表示されます。', loading: 'フローを読み込み中…', retry: '再読み込み', missing: 'フローが見つかりません。', failed: 'フローを読み込めませんでした。', source: '参照コミット', stages: ['分析', '設計', '計画', 'タスク', '実行'] },
}

// Keyed by the source conversation at the workspace boundary. Selection and
// reading state belong to the renderer; delivery records stay in the main process.
export function DeliveryWorkflowPanel({ conversationId }: { conversationId: string }) {
  const language = useAppStore(state => state.language)
  const navigation = useAppStore(state => state.deliveryNavigation)
  const labels = copy[language]
  const [runs, setRuns] = useState<ComplexDeliverySummary[]>([])
  const [selected, setSelected] = useState('')
  const [run, setRun] = useState<ComplexDeliveryDetail | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [liveError, setLiveError] = useState('')
  const [updatedAt, setUpdatedAt] = useState<number>()
  const [stopping, setStopping] = useState('')
  const actionsRef = useRef<HTMLDivElement>(null)
  const selectedId = selected || runs[0]?.id
  const update = useCallback((next: ComplexDeliveryDetail) => {
    setRun(current => current?.id === next.id ? next : current)
    setUpdatedAt(Date.now())
    setLiveError('')
  }, [])

  useEffect(() => {
    if (navigation?.conversationId !== conversationId) return
    if (navigation.runId) setSelected(navigation.runId)
    setRefresh(value => value + 1)
  }, [navigation, conversationId])

  useEffect(() => window.eva.chat.onStream((_event, event) => {
    if (event.conversationId === conversationId && (event.type === 'done'
      || (event.type === 'tool_result' && event.protocol?.data?.tool === 'complex_delivery'))) setRefresh(value => value + 1)
  }), [conversationId])

  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    void window.eva.complexDelivery.list(conversationId).then(items => {
      if (!current) return
      setRuns(items)
      setSelected(value => value && items.some(item => item.id === value) ? value : '')
      if (!items.length) { setRun(null); setLoading(false) }
    }).catch(reason => {
      if (current) { setError(reason instanceof Error ? reason.message : labels.failed); setLoading(false) }
    })
    return () => { current = false }
  }, [conversationId, refresh, labels.failed])

  useEffect(() => {
    if (!selectedId) return
    let current = true
    setLoading(true)
    setError('')
    void window.eva.complexDelivery.get(conversationId, selectedId).then(detail => {
      if (!current) return
      setRun(detail)
      setUpdatedAt(Date.now())
      setLiveError('')
      if (!detail) setError(labels.missing)
      setLoading(false)
    }).catch(reason => {
      if (current) { setError(reason instanceof Error ? reason.message : labels.failed); setLoading(false) }
    })
    return () => { current = false }
  }, [conversationId, selectedId, refresh, labels.missing, labels.failed])

  const status = run && (run.merged ? deliveryMergedLabel(language)
    : run.manualAcceptance?.decision?.verdict.outcome === 'accepted' ? deliveryAcceptedLabel(language)
      : deliveryStatusLabels[language][run.status])
  // Keep observing waiting states too: work can be started from another host
  // entry point, and an automatic handoff can briefly have no active checkpoint.
  const polling = !loading && !error && run?.id === selectedId

  useEffect(() => {
    if (!polling || !selectedId) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await window.eva.complexDelivery.get(conversationId, selectedId!)
        if (!current) return
        if (!result) throw new Error(labels.missing)
        update(result)
        const active = isDeliveryCheckpointActive(result.status) || result.advancing || result.finalizing || result.integrationCheck?.status === 'checking'
        timer = setTimeout(() => void poll(), active ? 900 : 3000)
      } catch (reason) {
        if (!current) return
        setLiveError(reason instanceof Error ? reason.message : String(reason))
        timer = setTimeout(() => void poll(), 3000)
      }
    }
    timer = setTimeout(() => void poll(), 900)
    return () => { current = false; clearTimeout(timer) }
  }, [polling, conversationId, selectedId, update, labels.missing, refresh])

  function openDocument(stage: DeliveryCheckpoint) {
    const document = actionsRef.current?.querySelector<HTMLDetailsElement>(`details[data-delivery-document=${stage}]`)
    if (document) { document.open = true; document.scrollIntoView({ block: 'nearest' }); document.querySelector('summary')?.focus() }
  }

  async function stop(id: string) {
    setStopping(id)
    try {
      await window.eva.complexDelivery.cancel(conversationId, id)
      const detail = await window.eva.complexDelivery.get(conversationId, id)
      if (detail) update(detail)
    } catch (reason) { setLiveError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setStopping(current => current === id ? '' : current) }
  }

  return <section aria-label={labels.heading} className="task-workspace-note__content min-h-0 flex-1 overflow-y-auto px-4 py-4">
    {runs.length > 1 && <select aria-label={labels.choose} className="mb-3 w-full min-w-0 rounded-md border border-[var(--ui-border-strong)] bg-[var(--bg-input)] px-2 py-2 text-sm text-[var(--text-primary)]"
      value={selectedId} onChange={event => setSelected(event.target.value)}>
      {runs.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select>}
    {error && <div className="mb-3 space-y-2"><p role="alert" className="break-words text-sm text-red-600 dark:text-red-300">{error}</p><Button size="sm" variant="outline" onClick={() => setRefresh(value => value + 1)}>{labels.retry}</Button></div>}
    {loading && <p className="text-sm text-[var(--text-secondary)]">{labels.loading}</p>}
    {!loading && !error && !runs.length && <div className="py-4 text-sm leading-6 text-[var(--text-secondary)]"><p className="font-medium text-[var(--text-primary)]">{labels.empty}</p><p className="mt-2">{labels.hint}</p></div>}
    {!loading && !error && run && run.id === selectedId && <>
      <h2 className="break-words text-sm font-semibold text-[var(--text-primary)]">{run.title}</h2>
      <p role="status" className="mt-1 text-xs text-[var(--text-secondary)]">{run.queued ? language === 'zh' ? '正在排队' : language === 'ja' ? '実行待ち' : 'Queued' : run.finalizing ? ({ zh: { contract: '正在处理需求/规格/验证', acceptance: '正在记录验收', integration: '正在执行合并前检查', merge: '正在本地合并' }, en: { contract: 'Processing requirement/specification/verification', acceptance: 'Recording acceptance', integration: 'Checking integration', merge: 'Merging locally' }, ja: { contract: '要件・仕様・検証を処理中', acceptance: '受け入れを保存中', integration: '統合確認中', merge: 'ローカルマージ中' } }[language][run.finalizing]) : status}</p>
      {(isDeliveryCheckpointActive(run.status) || run.advancing || run.finalizing) && <Button size="sm" variant="outline" disabled={stopping === run.id} onClick={() => void stop(run.id)}>{language === 'zh' ? '停止此流程' : language === 'ja' ? 'このフローを停止' : 'Stop this workflow'}</Button>}
      {liveError && <p role="alert" className="mt-3 text-xs text-amber-700 dark:text-amber-300">{language === 'zh' ? '刷新失败，正在重试；当前显示上次读取的状态。' : language === 'ja' ? '更新を再試行中です。前回の状態を表示しています。' : 'Refresh failed; retrying. Showing the last received state.'} {liveError}</p>}
      <DeliveryDashboard key={run.id} run={run} language={language} updatedAt={updatedAt} openActions={() => actionsRef.current?.scrollIntoView({ block: 'start' })} openDocument={openDocument} />
      {run.queued && <p className="mb-3 text-xs text-[var(--text-secondary)]">{language === 'zh' ? '正在等待同项目任务或执行名额，尚未开始本次执行。' : language === 'ja' ? '同じプロジェクトのタスクまたは実行枠を待機中です。' : 'Waiting for the project resource or an execution slot. Execution has not started.'}</p>}
      {run.materials?.length ? <details className="delivery-history"><summary>{language === 'zh' ? '需求材料快照' : language === 'ja' ? '要件資料の保存版' : 'Requirement material snapshots'} · {run.materials.length}</summary><ul className="delivery-history__body">{run.materials.map(material => <li key={material.id}>{material.name} · {material.characters ?? material.size} {material.characters !== undefined ? 'chars' : 'bytes'} · <code>{material.sha256.slice(0, 8)}</code></li>)}</ul></details> : null}
      <DeliveryHistory key={`${run.id}-history`} conversationId={conversationId} runId={run.id} status={run.status} language={language} />
      <p className="mb-4 break-all text-xs text-[var(--text-secondary)]" title={run.source.commit}>{labels.source} · {run.source.branch} · {run.source.commit.slice(0, 8)}</p>
      <div ref={actionsRef} data-delivery-actions><DeliveryContractPanel key={`${run.id}-${run.contract?.requirement?.id ?? "intake"}`} run={run} conversationId={conversationId} language={language} onUpdate={update} /><DeliveryCheckpointPanel key={run.id} run={run} conversationId={conversationId} language={language} onUpdate={update} /></div>
    </>}
  </section>
}
