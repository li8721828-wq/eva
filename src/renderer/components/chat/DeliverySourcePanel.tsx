import { Button } from '@/components/ui/Button'
import type { AppLanguage } from '@/stores/use-app-store'
import type { ComplexDeliveryDetail, RunDeliveryAnalysisInput } from '../../../shared/types/complex-delivery'

const copy = {
  zh: { title: '代码基线', commit: '使用已提交代码', snapshot: '使用当前代码的隔离快照', refresh: '刷新改动', pending: '检测到未提交改动。选择基线后开始分析。', excluded: '下列改动不包含在此提交中。', included: '已将下列改动保存到隔离快照。交付补丁只包含快照之后的修改；合并前需先将这些已有改动纳入目标分支。', empty: '启动时工作区没有未提交改动。', legacy: '此历史流程使用登记提交，启动时的未提交改动未记录。', immutable: '后续代码变动不会自动进入此流程。' },
  en: { title: 'Source baseline', commit: 'Use committed code', snapshot: 'Snapshot current code in isolation', refresh: 'Refresh changes', pending: 'Uncommitted changes detected. Choose a baseline to start analysis.', excluded: 'These changes are excluded from the commit.', included: 'These changes were saved in the isolated snapshot. The delivery patch contains later edits only; include the baseline changes in the target branch before merging.', empty: 'The workspace was clean at startup.', legacy: 'This historical delivery uses the recorded commit. Uncommitted changes at startup were not recorded.', immutable: 'Later edits do not enter this delivery automatically.' },
  ja: { title: 'コード基準', commit: 'コミット済みコードを使用', snapshot: '現在のコードを隔離して保存', refresh: '変更を更新', pending: '未コミットの変更があります。基準を選ぶと分析を開始します。', excluded: '次の変更はコミットに含まれていません。', included: '次の変更を隔離スナップショットに保存しました。成果パッチは以後の編集のみを含みます。マージ前に基準の変更を対象ブランチに含めてください。', empty: '開始時に未コミットの変更はありませんでした。', legacy: '過去のフローは記録済みコミットを使用します。開始時の未コミット変更は未記録です。', immutable: '後続の編集は自動でこのフローに入りません。' },
}

export function DeliverySourcePanel({ run, language, sending, choose }: {
  run: ComplexDeliveryDetail; language: AppLanguage; sending: boolean
  choose: (choice: NonNullable<RunDeliveryAnalysisInput['sourceChoice']>) => void
}) {
  const labels = copy[language]
  const preview = run.source.preflight
  const pending = Boolean(preview?.files.length && !run.source.confirmed)
  return <details open={pending || undefined} className="rounded-md border border-[var(--ui-border-strong)] p-3 text-sm text-[var(--text-primary)]">
    <summary className="cursor-pointer font-medium">{labels.title} · {run.source.commit.slice(0, 8)}</summary>
    <p className="mt-2 break-all font-mono text-xs">{run.source.commit}</p>
    <p className="mt-2 text-[var(--text-secondary)]">{pending ? labels.pending : !preview ? labels.legacy : !preview.files.length ? labels.empty : run.source.confirmed === 'worktree' ? labels.included : labels.excluded} {labels.immutable}</p>
    {preview?.files.length ? <ul className="mt-2 max-h-40 overflow-auto font-mono text-xs">
      {preview.files.map((file, i) => <li key={i} className="whitespace-pre-wrap break-all">{file.status} {file.path}</li>)}
    </ul> : null}
    {pending && preview && <div className="mt-3 flex flex-wrap gap-2">
      <Button size="sm" disabled={sending} onClick={() => choose({ mode: 'commit', fingerprint: preview.fingerprint })}>{labels.commit}</Button>
      <Button size="sm" variant="outline" disabled={sending || Boolean(preview.snapshotError)} onClick={() => choose({ mode: 'worktree', fingerprint: preview.fingerprint })}>{labels.snapshot}</Button>
      <Button size="sm" variant="outline" disabled={sending} onClick={() => choose({ mode: 'refresh', fingerprint: preview.fingerprint })}>{labels.refresh}</Button>
      {preview.snapshotError && <p role="alert" className="w-full break-words text-xs">{preview.snapshotError}</p>}
    </div>}
  </details>
}
