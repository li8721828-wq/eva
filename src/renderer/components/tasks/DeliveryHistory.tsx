import { useEffect, useRef, useState } from 'react'
import type { AppLanguage } from '@/stores/use-app-store'
import type { ComplexDeliveryStatus, DeliveryHistoryPage } from '../../../shared/types/complex-delivery'

const copy = {
  zh: { title: '执行历史', latest: '最新尝试', refresh: '刷新', older: '读取更早活动', empty: '还没有执行记录。旧版本未记录的活动无法回补。', previous: '继续前的旧错误', failed: '历史读取失败', partial: '最后一条活动写入未完成，已保留此前完整记录。', states: { running: '运行中', completed: '已结束', failed: '失败', stopped: '已停止', interrupted: '已中断' }, kinds: { model: '发起模型请求', tool: '调用工具', 'tool-result': '收到工具结果', validating: '校验结果', retry: '调整输出重试', connection: '选用模型', queued: '进入队列', running: '开始执行', candidate: '复核候选', review: '复核结论' }, roles: { author: '主流程', checker: '复核' }, stages: { contract: '需求/规格/形式化', analysis: '需求分析', solution: '技术方案', plan: '交付规划', tasks: '任务拆分', execution: '隔离执行', acceptance: '人工验收', integration: '合并前检查', merge: '本地合并' } },
  en: { title: 'Execution history', latest: 'Latest attempt', refresh: 'Refresh', older: 'Load older activity', empty: 'No attempts recorded. Activity from older versions cannot be reconstructed.', previous: 'Error retained before retry', failed: 'Could not load history', partial: 'The final event was incomplete. Earlier complete events are retained.', states: { running: 'Running', completed: 'Finished', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' }, kinds: { model: 'Model request', tool: 'Calling tool', 'tool-result': 'Tool result received', validating: 'Validating result', retry: 'Retrying adjusted output', connection: 'Selected model', queued: 'Queued', running: 'Execution started', candidate: 'Review candidate', review: 'Review verdict' }, roles: { author: 'Author', checker: 'Checker' }, stages: { contract: 'Requirements/specification/formal', analysis: 'Analysis', solution: 'Solution', plan: 'Plan', tasks: 'Tasks', execution: 'Execution', acceptance: 'Acceptance', integration: 'Integration', merge: 'Local merge' } },
  ja: { title: '実行履歴', latest: '最新の試行', refresh: '更新', older: '以前の活動を読む', empty: '記録はまだありません。旧バージョンの活動は復元できません。', previous: '再開前に保存したエラー', failed: '履歴を取得できません', partial: '最後の記録は未完了です。以前の完全な記録は保持されています。', states: { running: '実行中', completed: '終了', failed: '失敗', stopped: '停止', interrupted: '中断' }, kinds: { model: 'モデル要求', tool: 'ツール呼び出し', 'tool-result': 'ツール結果を受信', validating: '結果を検証', retry: '出力を調整して再試行', connection: '選択モデル', queued: '待機列へ登録', running: '実行開始', candidate: '確認対象', review: '確認結果' }, roles: { author: '担当', checker: '確認' }, stages: { contract: '要件・仕様・形式検証', analysis: '分析', solution: '設計', plan: '計画', tasks: 'タスク', execution: '実行', acceptance: '受け入れ', integration: '統合確認', merge: 'マージ' } },
}

export function DeliveryHistory({ conversationId, runId, status, language }: { conversationId: string; runId: string; status: ComplexDeliveryStatus; language: AppLanguage }) {
  const c = copy[language]
  const [open, setOpen] = useState(false), [selection, setSelection] = useState(''), [refresh, setRefresh] = useState(0)
  const [page, setPage] = useState<DeliveryHistoryPage>(), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const paused = useRef(false)
  useEffect(() => {
    const request = ++generation.current
    if (!open) return
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      setBusy(true); setError('')
      try {
        const result = await window.eva.complexDelivery.history(conversationId, runId, selection || undefined)
        if (request !== generation.current) return
        setPage(result)
        if (!paused.current && result.attempts.some(attempt => attempt.id === result.selectedId && attempt.status === 'running')) timer = setTimeout(() => { if (!paused.current) void load() }, 1500)
      } catch (reason) {
        if (request === generation.current) {
          setError(reason instanceof Error ? reason.message : c.failed)
          if (!paused.current) timer = setTimeout(() => { if (!paused.current) void load() }, 3000)
        }
      } finally { if (request === generation.current) setBusy(false) }
    }
    void load()
    return () => { generation.current++; clearTimeout(timer) }
  }, [conversationId, runId, status, open, selection, refresh, c.failed])
  const time = (at: number) => new Date(at).toLocaleString({ zh: 'zh-CN', en: 'en', ja: 'ja' }[language], { hour12: false })
  const selected = page?.attempts.find(attempt => attempt.id === page.selectedId)
  async function older() {
    if (!page?.selectedId || page.before === undefined || busy) return
    paused.current = true
    const request = generation.current
    setBusy(true)
    try {
      const result = await window.eva.complexDelivery.history(conversationId, runId, page.selectedId, page.before)
      if (request === generation.current) setPage({ ...result, events: [...result.events, ...page.events] })
    } catch (reason) { if (request === generation.current) setError(reason instanceof Error ? reason.message : c.failed) }
    finally { if (request === generation.current) setBusy(false) }
  }
  return <details className="delivery-history" onToggle={event => { if (event.currentTarget.open) paused.current = false; setOpen(event.currentTarget.open) }}>
    <summary>{c.title}</summary>
    {open && <div className="delivery-history__body">
      <div className="delivery-history__controls"><select aria-label={c.title} value={selection} onChange={event => { paused.current = false; setSelection(event.target.value); setPage(undefined) }}>
        <option value="">{c.latest}</option>{page?.attempts.map(attempt => <option key={attempt.id} value={attempt.id}>{time(attempt.startedAt)} · {c.stages[attempt.checkpoint]} · {c.states[attempt.status]}</option>)}
      </select><button type="button" disabled={busy} onClick={() => { paused.current = false; setRefresh(value => value + 1) }}>{c.refresh}</button></div>
      {error && <p role="alert">{error}</p>}
      {page && !page.attempts.length && <p>{c.empty}</p>}
      {selected && <><p>{c.stages[selected.checkpoint]} · {c.states[selected.status]} · {time(selected.startedAt)}{selected.finishedAt && ` → ${time(selected.finishedAt)}`}</p>
        {selected.previousError && <p className="delivery-history__error">{c.previous}：{selected.previousError}</p>}
        {selected.error && <p className="delivery-history__error">{selected.error}</p>}
        {selected.summary && <p>{selected.summary}</p>}
      </>}
      {page?.incompleteTail && <p role="status">{c.partial}</p>}
      {page?.before !== undefined && <button type="button" disabled={busy} onClick={() => void older()}>{c.older}</button>}
      <ol>{page?.events.map((event, index) => <li key={index}><time dateTime={new Date(event.at).toISOString()}>{time(event.at)}</time><span>{event.role && `${c.roles[event.role]} · `}{c.kinds[event.kind]}{event.tool && ` · ${event.tool}`}{event.model && ` · ${event.providerId} / ${event.model}`}{event.request !== undefined && ` · #${event.request}`}{event.candidateId && ` · ${event.candidateId.slice(0, 8)}`}{event.verdict && ` · ${event.verdict}`}</span>{event.summary && <p>{event.summary}</p>}</li>)}</ol>
    </div>}
  </details>
}
