import { useState } from 'react'
import { ClipboardCheck, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import type { AppLanguage } from '@/stores/use-app-store'
import type { ComplexDeliveryDetail, DeliveryAcceptanceVerdict, DeliveryIntegrationCheck, DeliveryMergeInput, DeliveryMergeReceipt } from '../../../shared/types/complex-delivery'

const copy = {
  zh: {
    title: '人工验收', accepted: '已人工验收', evidence: '执行测试证据', accept: '确认验收',
    reject: '退回修改', reason: '退回原因', implementation: '退回执行', business: '退回需求分析', cancel: '取消',
    integration: '合并前检查', run: '运行合并前检查', rerun: '重新运行检查', detached: '合并前检查需要登记本地目标分支。',
    trial: '试应用补丁', verification: '复跑验证记录',
    merge: '合并到本地分支', confirmMerge: '确认本地合并', merging: '正在合并…', merged: '已合并到本地分支',
    receipt: '交付回执', before: '合并前提交', after: '合并后提交', acceptedPatch: '已验收补丁',
    statuses: { checking: '正在试应用并复跑验证…', passed: '试应用及验证通过', conflict: '补丁与目标提交冲突',
      failed: '复跑验证失败', blocked: '检查受阻', stale: '目标分支已变化，请重新检查', interrupted: '检查已中断，请重新运行' },
  },
  en: {
    title: 'Manual acceptance', accepted: 'Manually accepted', evidence: 'Execution test evidence', accept: 'Accept patch',
    reject: 'Request changes', reason: 'Reason for returning', implementation: 'Return to execution', business: 'Return to analysis', cancel: 'Cancel',
    integration: 'Pre-merge check', run: 'Run pre-merge check', rerun: 'Rerun check', detached: 'A registered local target branch is required.',
    trial: 'Trial patch', verification: 'Verification rerun',
    merge: 'Merge into local branch', confirmMerge: 'Confirm local merge', merging: 'Merging…', merged: 'Merged into local branch',
    receipt: 'Delivery receipt', before: 'Previous commit', after: 'Merged commit', acceptedPatch: 'Accepted patch',
    statuses: { checking: 'Applying the patch and rerunning verification…', passed: 'Trial application and verification passed',
      conflict: 'The patch conflicts with the target commit', failed: 'Verification rerun failed', blocked: 'Check blocked',
      stale: 'The target branch changed. Rerun the check.', interrupted: 'Check interrupted. Rerun the check.' },
  },
  ja: {
    title: '手動受け入れ', accepted: '手動受け入れ済み', evidence: '実行テストの根拠', accept: 'パッチを承認',
    reject: '修正を依頼', reason: '差し戻し理由', implementation: '実行へ差し戻す', business: '要件分析へ差し戻す', cancel: 'キャンセル',
    integration: 'マージ前確認', run: 'マージ前確認を実行', rerun: '確認を再実行', detached: '登録済みのローカル対象ブランチが必要です。',
    trial: '試行パッチ', verification: '再検証の記録',
    merge: 'ローカルブランチにマージ', confirmMerge: 'ローカルマージを確認', merging: 'マージ中…', merged: 'ローカルブランチにマージ済み',
    receipt: 'デリバリー記録', before: 'マージ前コミット', after: 'マージ後コミット', acceptedPatch: '承認済みパッチ',
    statuses: { checking: 'パッチの試行適用と再検証中…', passed: '試行適用と検証に合格', conflict: 'パッチが対象コミットと競合しています',
      failed: '再検証に失敗しました', blocked: '確認を続行できません', stale: '対象ブランチが変更されました。確認を再実行してください。',
      interrupted: '確認が中断されました。確認を再実行してください。' },
  },
} satisfies Record<AppLanguage, { statuses: Record<DeliveryIntegrationCheck['status'], string> } & Record<string, unknown>>

export function deliveryAcceptedLabel(language: AppLanguage) {
  return copy[language].accepted
}

export function deliveryMergedLabel(language: AppLanguage) {
  return copy[language].merged
}

export function DeliveryMergeReceiptPanel({ receipt, language }: { receipt: DeliveryMergeReceipt; language: AppLanguage }) {
  const labels = copy[language]
  return <section className="space-y-2 rounded-md border border-[var(--ui-border-strong)] p-3 text-sm text-[var(--text-primary)]">
    <h4 className="flex items-center gap-2 font-semibold"><GitBranch className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />{labels.receipt}</h4>
    <p className="break-all"><code>{receipt.branch}</code></p>
    <dl className="space-y-1 break-all text-xs text-[var(--text-secondary)]">
      <div><dt className="inline">{labels.before} </dt><dd className="inline"><code>{receipt.targetCommit}</code></dd></div>
      <div><dt className="inline">{labels.after} </dt><dd className="inline"><code>{receipt.mergeCommit}</code></dd></div>
      <div><dt className="inline">{labels.acceptedPatch} </dt><dd className="inline"><code>{receipt.basis.patchSha256}</code></dd></div>
    </dl>
    <VerificationDetails label={labels.verification} command={receipt.verification.command} output={receipt.verification.output} />
  </section>
}

export function DeliveryAcceptancePanel({ run, language, sending, accept, check, merge }: {
  run: ComplexDeliveryDetail
  language: AppLanguage
  sending: boolean
  accept: (verdict: DeliveryAcceptanceVerdict) => void
  check: (acceptanceId: string) => void
  merge: (input: DeliveryMergeInput) => void
}) {
  const labels = copy[language]
  const [confirmed, setConfirmed] = useState<string[]>([])
  const [acknowledged, setAcknowledged] = useState<string[]>([])
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [integrationRequested, setIntegrationRequested] = useState(false)
  const [mergeConfirmation, setMergeConfirmation] = useState<DeliveryMergeInput>()
  const acceptance = run.manualAcceptance
  if (!acceptance) return null
  const { basis, scenarios, decision, verification } = acceptance
  const verdict = decision?.verdict
  const accepted = verdict?.outcome === 'accepted' ? verdict : undefined
  const unproved = run.contract?.formal?.obligations?.filter(item => item.policy === 'optional' && item.status === 'unproved').map(item => item.acceptanceId) ?? []
  const integration = run.integrationCheck
  const checking = integration?.status === 'checking' || (sending && integrationRequested && !mergeConfirmation)
  const mergeInput = decision && integration?.status === 'passed' && integration.targetCommit && integration.appliedPatchSha256
    ? { runId: run.id, acceptanceId: decision.id, targetCommit: integration.targetCommit, appliedPatchSha256: integration.appliedPatchSha256 } : undefined
  const confirming = mergeInput && mergeConfirmation?.targetCommit === mergeInput.targetCommit
    && mergeConfirmation.appliedPatchSha256 === mergeInput.appliedPatchSha256

  return <div className="space-y-3">
    <section className="space-y-3 rounded-md border border-[var(--ui-border-strong)] p-3 text-sm text-[var(--text-primary)]">
      <h4 className="flex items-center gap-2 font-semibold"><ClipboardCheck className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />{labels.title}</h4>
      <p className="break-all text-xs text-[var(--text-secondary)]"><code>SHA-256 {basis.patchSha256}</code></p>
      <ul className="divide-y divide-[var(--ui-border-strong)]">
        {scenarios.map(scenario => <li key={scenario.id} className="space-y-1 pb-2 pt-2">
          <label className="flex items-start gap-2 break-words font-medium">
            <input type="checkbox" className="mt-1 shrink-0" disabled={Boolean(accepted) || sending || rejecting}
              checked={(accepted?.confirmedIds ?? confirmed).includes(scenario.id)}
              onChange={event => {
                const selected = event.target.checked
                setConfirmed(previous => selected ? [...previous, scenario.id] : previous.filter(id => id !== scenario.id))
              }} />
            <span className="min-w-0"><code>{scenario.id}</code> {scenario.title}</span>
          </label>
          <p className="whitespace-pre-wrap break-words pl-5 text-xs leading-relaxed text-[var(--text-secondary)]">{scenario.details.replace(/^- \*\*([^*]+)\*\*/gm, '$1')}</p>
        </li>)}
      </ul>
      <VerificationDetails label={labels.evidence} command={verification.command} output={verification.output} />
      {verification.acceptance && <div className="space-y-1 text-xs" aria-label={language === 'zh' ? '逐项验收测试证据' : 'Acceptance test evidence'}>{verification.acceptance.cases.map(item => <p key={item.acceptanceId} className="break-all">{item.acceptanceId} · {item.status} · {item.path}#{item.testName}</p>)}</div>}
      {unproved.map(id => <label key={id} className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300"><input type="checkbox" disabled={Boolean(accepted) || sending} checked={(accepted?.acknowledgedUnprovedIds ?? acknowledged).includes(id)} onChange={event => setAcknowledged(previous => event.target.checked ? [...previous, id] : previous.filter(value => value !== id))} />{language === 'zh' ? `${id}：我已知晓这项可选性质尚未证明，不能视为证明通过。` : language === 'ja' ? `${id}：任意の性質が未証明であることを確認しました。` : `${id}: I acknowledge this optional property remains unproved.`}</label>)}
      {!accepted && !rejecting && <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={sending || confirmed.length !== scenarios.length || unproved.some(id => !acknowledged.includes(id))} onClick={() => accept({ outcome: 'accepted', confirmedIds: confirmed, ...(unproved.length ? { acknowledgedUnprovedIds: acknowledged } : {}) })}>{labels.accept}</Button>
        <Button size="sm" variant="outline" disabled={sending} onClick={() => setRejecting(true)}>{labels.reject}</Button>
      </div>}
      {!accepted && rejecting && <div className="space-y-2">
        <label className="block space-y-1">
          <span>{labels.reason}</span>
          <textarea className="w-full rounded-md border border-[var(--ui-border-strong)] bg-[var(--bg-input)] px-3 py-2"
            rows={3} value={reason} maxLength={12_000} disabled={sending} onChange={event => setReason(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={sending || !reason.trim()} onClick={() => accept({ outcome: 'implementation', reason })}>{labels.implementation}</Button>
          <Button size="sm" variant="outline" disabled={sending || !reason.trim()} onClick={() => accept({ outcome: 'business', reason })}>{labels.business}</Button>
          <Button size="sm" variant="ghost" disabled={sending} onClick={() => setRejecting(false)}>{labels.cancel}</Button>
        </div>
      </div>}
    </section>
    {accepted && decision && !run.merged && <section className="space-y-2 rounded-md border border-[var(--ui-border-strong)] p-3 text-sm text-[var(--text-primary)]">
      <h4 className="flex items-center gap-2 font-semibold"><GitBranch className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />{labels.integration}</h4>
      <p className="break-all text-xs text-[var(--text-secondary)]">
        {run.source.branch ?? labels.detached}{integration?.targetCommit && <> · <code>{integration.targetCommit}</code></>}
      </p>
      {(checking || integration) && <p role="status">{labels.statuses[checking ? 'checking' : integration!.status]}</p>}
      {integration?.appliedPatchSha256 && <p className="break-all text-xs text-[var(--text-secondary)]">{labels.trial} <code>{integration.appliedPatchSha256}</code></p>}
      {integration?.error && <p role="alert" className="whitespace-pre-wrap break-words text-xs text-red-600 dark:text-red-300">{integration.error}</p>}
      {integration?.verification && <VerificationDetails label={labels.verification} command={integration.verification.command} output={integration.verification.output} />}
      <div className="flex flex-wrap gap-2">
        {mergeInput && !confirming && <Button size="sm" disabled={sending || checking} onClick={() => setMergeConfirmation(mergeInput)}>{labels.merge}</Button>}
        {confirming && <Button size="sm" disabled={sending || checking} onClick={() => merge(mergeInput)}>{sending ? labels.merging : labels.confirmMerge}</Button>}
        {confirming && <Button size="sm" variant="outline" disabled={sending} onClick={() => setMergeConfirmation(undefined)}>{labels.cancel}</Button>}
        {run.source.branch && !confirming && <Button size="sm" variant="outline" disabled={sending || checking} onClick={() => {
          setMergeConfirmation(undefined)
          setIntegrationRequested(true)
          check(decision.id)
        }}>{integration ? labels.rerun : labels.run}</Button>}
      </div>
    </section>}
  </div>
}

function VerificationDetails({ label, command, output }: { label: string; command: string; output: string }) {
  return <details className="rounded-md border border-[var(--ui-border-strong)]">
    <summary className="cursor-pointer px-2 py-1 font-medium">{label}</summary>
    <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words border-t border-[var(--ui-border-strong)] p-2 text-xs">{command}{'\n'}{output}</pre>
  </details>
}
