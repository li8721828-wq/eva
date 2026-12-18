import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import type { AppLanguage } from '@/stores/use-app-store'
import type { ComplexDeliveryDetail } from '../../../shared/types/complex-delivery'
import { isDeliveryCheckpointActive } from '../../../shared/types/complex-delivery'
import type { DeliveryContractAction } from '../../../shared/types/delivery-contract'
import { REQUIREMENT_CHAPTERS } from '../../../shared/types/delivery-contract'

const copy = {
  zh: { title: '需求与实现契约', input: '原始需求', normalize: '需求标准化', specification: '实现规格 Spec', dsl: '业务 DSL', formal: '形式化验证',
    'acceptance-tests': '独立验收用例', changes: '本轮需求变更', reviewed: '已核对这项变更', policy: '验证策略（随需求确认）', suite: '冻结的独立验收用例',
    answer: '提交本轮回答', publish: '确认需求并继续', retry: '继续当前阶段', engine: '使用 Eva 内置 Lean 验证，无需额外安装。', verify: '运行 Lean 与源码对应检查',
    proof: '保证范围：声明输入域内的模型证明与真实纯函数对应；不代表整个应用已证明正确。', draft: '查看标准需求文档',
    proposed: '建议，尚未确认', origin: '来源', expected: '预期', questions: '本轮待确认事项（最多三项）', supplied: '原始输入和附件快照保留，标准文档单独发布。',
    states: { pending: '待开始', running: '正在执行', 'awaiting-answers': '等待回答', 'awaiting-confirmation': '等待确认发布', completed: '已完成', blocked: '受阻', failed: '失败', stopped: '已停止', interrupted: '已中断' } },
  en: { title: 'Requirements and implementation contracts', input: 'Original request', normalize: 'Normalize requirements', specification: 'Implementation Spec', dsl: 'Business DSL', formal: 'Formal verification',
    'acceptance-tests': 'Independent acceptance tests', changes: 'Requirement changes', reviewed: 'Reviewed this change', policy: 'Published verification policy', suite: 'Frozen acceptance tests',
    answer: 'Submit answers', publish: 'Confirm requirement and continue', retry: 'Continue checkpoint', engine: 'Verified with Lean bundled in Eva. No extra installation.', verify: 'Run Lean and source correspondence',
    proof: 'Scope: model proofs and real pure-function correspondence in the declared input domain; this does not prove the entire application correct.', draft: 'Inspect standard requirement',
    proposed: 'Proposed, not confirmed', origin: 'Origin', expected: 'Expected', questions: 'Current questions (up to three)', supplied: 'The original input and attachment snapshots are retained separately.',
    states: { pending: 'Pending', running: 'Running', 'awaiting-answers': 'Awaiting answers', 'awaiting-confirmation': 'Awaiting confirmation', completed: 'Completed', blocked: 'Blocked', failed: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' } },
  ja: { title: '要件と実装契約', input: '元の依頼', normalize: '要件の標準化', specification: '実装仕様 Spec', dsl: '業務 DSL', formal: '形式検証',
    'acceptance-tests': '独立受け入れテスト', changes: '今回の要件変更', reviewed: '変更内容を確認済み', policy: '公開済み検証方針', suite: '固定された受け入れテスト',
    answer: '回答を送信', publish: '要件を確認して続行', retry: '現在の段階を再開', engine: 'Eva 同梱の Lean を使用します。追加インストールは不要です。', verify: 'Lean と実装の対応を検証',
    proof: '保証範囲は指定入力域のモデル証明と実際の純関数との対応です。アプリ全体の正しさを証明するものではありません。', draft: '標準要件を表示',
    proposed: '提案・未確認', origin: '出典', expected: '期待値', questions: '今回の確認事項（最大3件）', supplied: '元の入力と添付資料は別々に保持されます。',
    states: { pending: '待機', running: '実行中', 'awaiting-answers': '回答待ち', 'awaiting-confirmation': '確認待ち', completed: '完了', blocked: '保留', failed: '失敗', stopped: '停止', interrupted: '中断' } },
}

export function DeliveryContractPanel({ run, conversationId, language, onUpdate }: {
  run: ComplexDeliveryDetail; conversationId: string; language: AppLanguage; onUpdate: (run: ComplexDeliveryDetail) => void
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [revision, setRevision] = useState('')
  const [reviewedChanges, setReviewedChanges] = useState<string[]>([])
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const contract = run.contract
  if (!contract) return null
  const c = copy[language], requirement = contract.requirement
  const policyLabels = { zh: { required: '必须证明', optional: '可选证明', 'not-applicable': '不适用' }, en: { required: 'Required', optional: 'Optional', 'not-applicable': 'Not applicable' }, ja: { required: '証明必須', optional: '任意の証明', 'not-applicable': '適用外' } }[language]
  const pending = requirement?.data.questions.slice().sort((a, b) => Number(b.blocking) - Number(a.blocking)).slice(0, 3) ?? []
  const working = Boolean(run.finalizing || run.advancing || busy || isDeliveryCheckpointActive(run.status))
  async function submit(action?: DeliveryContractAction) {
    setBusy(true); setError('')
    try {
      await window.eva.complexDelivery.advance(conversationId, { runId: run.id, language, contractAction: action })
      const updated = await window.eva.complexDelivery.get(conversationId, run.id)
      if (updated) onUpdate(updated)
      if (action?.kind === 'answer') setAnswers({})
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      const updated = await window.eva.complexDelivery.get(conversationId, run.id).catch(() => null)
      if (updated) onUpdate(updated)
    }
    finally { setBusy(false) }
  }
  return <section className="delivery-history space-y-3 p-3" aria-label={c.title} data-delivery-contract>
    <h3 className="text-sm font-semibold">{c.title}</h3>
    <p role="status" className="text-xs text-[var(--text-secondary)]">{c[contract.phase === 'normalization' ? 'normalize' : contract.phase]} · {c.states[contract.state]}</p>
    <p className="text-xs text-[var(--text-secondary)]">{c.supplied}</p>
    <details><summary className="cursor-pointer text-sm">{c.input}</summary><p className="whitespace-pre-wrap break-words text-sm">{run.requirement}</p></details>
    {requirement && <details data-delivery-document="normalization"><summary className="cursor-pointer text-sm">{c.draft}</summary>
      <article className="space-y-3 py-3 text-sm">
        {requirement.data.chapters.map(chapter => <section key={chapter.number}><h4 className="font-medium">{chapter.number}. {REQUIREMENT_CHAPTERS[chapter.number - 1]}</h4><p className="whitespace-pre-wrap break-words">{chapter.text}</p></section>)}
        {requirement.data.rules.map(rule => <p key={rule.id}><strong>{rule.id}</strong> {rule.text} <span className="text-xs">[{rule.origin === 'proposed' ? c.proposed : rule.origin}]</span><span className="block break-all text-xs">{c.origin}: {rule.citations.map(cite => cite.imageSha256 ? `${cite.materialId}:SHA-256 ${cite.imageSha256}` : `${cite.materialId}:${cite.start}–${cite.end}`).join(', ')} {rule.answerId}</span></p>)}
        {requirement.data.acceptance.map(item => <p key={item.id}><strong>{item.id} {item.scenario}</strong><br />Given {item.preconditions}<br />When {item.input}<br />Then {item.expected}</p>)}
      </article>
    </details>}
    {requirement?.data.verificationPolicy && <details><summary className="text-sm">{c.policy}</summary>{requirement.data.verificationPolicy.map(item => <p key={item.acceptanceId} className="my-2 text-xs">{item.acceptanceId} · {policyLabels[item.formal]}<br />{item.rationale}</p>)}</details>}
    {!contract.confirmedRequirement && Boolean(requirement?.changes?.length) && <section aria-label={c.changes} className="space-y-2"><h4 className="text-sm font-medium">{c.changes}</h4>{requirement!.changes!.map(change => <details key={change.key} className="rounded border border-[var(--ui-border)] p-2 text-xs"><summary>{change.kind} · {change.id} · {change.operation}</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words">{change.before ?? '∅'}{'\n→\n'}{change.after ?? '∅'}</pre>{change.answerIds.map(id => <p key={id}>{contract.answers.find(answer => answer.id === id)?.text}</p>)}<label className="flex items-center gap-2"><input type="checkbox" checked={reviewedChanges.includes(change.key)} disabled={working} onChange={event => setReviewedChanges(previous => event.target.checked ? [...previous, change.key] : previous.filter(key => key !== change.key))} />{c.reviewed}</label></details>)}</section>}
    {!contract.confirmedRequirement && requirement && pending.length > 0 && <form className="space-y-3" onSubmit={event => {
      event.preventDefault(); void submit({ kind: 'answer', basis: { id: requirement.id, sha256: requirement.sha256 },
        answers: pending.filter(question => answers[question.id]?.trim()).map(question => ({ questionId: question.id, text: answers[question.id] })) })
    }}><p className="text-sm">{c.questions}</p>{pending.map(question => <fieldset key={question.id} className="space-y-2 rounded border border-[var(--ui-border)] p-2">
      <legend className="text-sm font-medium">{question.id} {question.title}{question.blocking ? ' *' : ''}</legend>
      <p className="text-xs text-[var(--text-secondary)]">{question.impact}</p>
      {question.options.map(option => <label key={option.id} className="flex items-start gap-2 text-sm"><input type="radio" name={question.id} checked={answers[question.id] === option.text} onChange={() => setAnswers(value => ({ ...value, [question.id]: option.text }))} />{option.id}. {option.text}</label>)}
      <textarea aria-label={`${question.id} ${question.title}`} className="w-full rounded border border-[var(--ui-border)] bg-[var(--bg-input)] p-2 text-sm" rows={2}
        maxLength={12000} value={answers[question.id] ?? ''} onChange={event => setAnswers(value => ({ ...value, [question.id]: event.target.value }))} />
    </fieldset>)}<Button size="sm" disabled={working || !pending.some(question => answers[question.id]?.trim())}>{c.answer}</Button></form>}
    {!contract.confirmedRequirement && contract.state === 'awaiting-confirmation' && requirement && !pending.length && requirement.review.verdict === 'pass'
      && <Button size="sm" disabled={working || requirement.data.rules.some(rule => rule.origin === 'proposed') || (contract.version === 2 && (requirement.changes ?? []).some(change => !reviewedChanges.includes(change.key)))} onClick={() => void submit({ kind: 'publish', basis: { id: requirement.id, sha256: requirement.sha256 }, ...(contract.version === 2 ? { reviewedChangeKeys: reviewedChanges } : {}) })}>{c.publish}</Button>}
    {contract.specification && <details data-delivery-document="specification"><summary>{c.specification} · {contract.specification.review.verdict}</summary><p className="whitespace-pre-wrap text-sm">{contract.specification.data.overview}</p>{contract.specification.data.items.map(item => <div key={item.id} className="my-2 text-sm"><strong>{item.id}</strong><p>{item.requirement}</p><p>{item.implementation}</p><p>{item.verification}</p></div>)}</details>}
    {contract.dsl && <details data-delivery-document="dsl"><summary>{c.dsl} · {contract.dsl.review.verdict}</summary><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(contract.dsl.data, null, 2)}</pre></details>}
    {contract.acceptanceSuite && <details data-delivery-document="acceptance-tests"><summary>{c.suite} · {contract.acceptanceSuite.review.verdict}</summary>{contract.acceptanceSuite.data.bindings.map(binding => <p key={binding.acceptanceId} className="my-2 break-all text-xs">{binding.acceptanceId} → {binding.path} · {binding.testName}{binding.entrypoint ? ` → ${binding.entrypoint.path}#${binding.entrypoint.exportName}` : ''}</p>)}{contract.acceptanceSuite.data.files.map(file => <details key={file.path}><summary className="break-all text-xs">{file.path}</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{file.source}</pre></details>)}</details>}
    {run.status === 'execution-passed' && <div className="space-y-2" data-delivery-document="formal"><h4 className="text-sm font-medium">{c.formal}</h4><p className="text-xs">{c.proof}</p>
      {contract.formal && <><p className="text-sm font-medium">{({ zh: { satisfied: '全部声明性质已证明', partial: '部分完成：仍有可选性质未证明', blocked: '受阻', 'not-required': '不适用（未声明证明通过）' }, en: { satisfied: 'All declared properties proved', partial: 'Partial: optional properties remain unproved', blocked: 'Blocked', 'not-required': 'Not applicable; no proof claimed' }, ja: { satisfied: '宣言済み性質を証明済み', partial: '一部完了：任意の性質が未証明', blocked: '保留', 'not-required': '適用外・証明結果ではありません' } })[language][contract.formal.status]}</p>{contract.formal.obligations?.map(item => <p className="text-xs" key={item.acceptanceId}>{item.acceptanceId} · {item.policy} · {item.status}</p>)}{contract.formal.properties.map(property => <p key={property.id} className="text-xs">{property.id} · {property.status} · {property.detail}</p>)}</>}
      <p className="text-xs text-[var(--text-secondary)]">{c.engine}</p>
      <Button size="sm" disabled={working} onClick={() => void submit({ kind: 'formal' })}>{c.verify}</Button>
      {contract.formal && ['blocked', 'partial'].includes(contract.formal.status) && <Button variant="outline" size="sm" disabled={working} onClick={() => void submit({ kind: 'repair-formal', basis: { id: contract.formal!.id, sha256: contract.formal!.sha256 } })}>{language === 'zh' ? '返回执行修复' : language === 'ja' ? '実装の修正へ戻る' : 'Return to implementation repair'}</Button>}
    </div>}
    {contract.confirmedRequirement && !run.merged && <details><summary className="cursor-pointer text-sm">{language === 'zh' ? '补充或修订需求（会重新核对后续阶段）' : language === 'ja' ? '要件を補足・修正' : 'Supplement or revise the requirement'}</summary><textarea aria-label="Requirement revision" className="my-2 w-full rounded border border-[var(--ui-border)] bg-[var(--bg-input)] p-2 text-sm" value={revision} maxLength={12000} onChange={event => setRevision(event.target.value)} /><Button size="sm" disabled={working || !revision.trim()} onClick={() => void submit({ kind: 'revise', basis: contract.confirmedRequirement!, text: revision.trim() })}>{language === 'zh' ? '保存补充并重新标准化' : language === 'ja' ? '保存して再確認' : 'Save and normalize again'}</Button></details>}
    {(error || contract.error) && <p role="alert" className="whitespace-pre-wrap break-words text-xs text-amber-700 dark:text-amber-300">{error || contract.error}</p>}
    {!working && contract.phase !== 'acceptance-tests' && ['pending', 'failed', 'stopped', 'interrupted', 'blocked'].includes(contract.state) && run.status !== 'execution-passed'
      && <Button variant="outline" size="sm" onClick={() => void submit({ kind: 'retry' })}>{c.retry}</Button>}
  </section>
}
