import { useId, useState } from 'react'
import { DeliveryLiveActivity } from './DeliveryLiveActivity'
import { Activity, AlertCircle, Check, ChevronDown, FileText, Focus, Pause, Maximize2, Minimize2 } from 'lucide-react'
import { useAppStore, type AppLanguage } from '@/stores/use-app-store'
import type { ComplexDeliveryDetail, DeliveryCheckpoint } from '../../../shared/types/complex-delivery'
import { deliveryDashboard, type DeliveryNodeId, type DeliveryNodeState } from '../../lib/delivery-dashboard'

const copy = {
  zh: {
    title: '过程仪表盘', current: '当前节点', done: '已完成节点', map: '过程节点', follow: '跟随当前', inspect: '节点详情', actions: '查看处理入口', document: '查看产物',
    nodes: { 'acceptance-tests': '独立验收用例', normalization: '需求标准化', specification: '实现规格 Spec', dsl: '业务 DSL', formal: '形式化验证', source: '代码基线', analysis: '需求分析', solution: '技术方案', plan: '交付规划', tasks: '任务拆分', execution: '隔离执行', acceptance: '人工验收', integration: '集成检查', merge: '本地合并' },
    states: { pending: '待开始', running: '进行中', completed: '已完成', waiting: '待处理', blocked: '受阻 / 待修订', failed: '失败', stopped: '已停止 / 中断', ready: '待执行', draft: '待复核' },
    hints: { 'acceptance-tests': '实现前冻结用例，逐项记录真实测试结果', normalization: '原始输入 → 标准文档 → 澄清与发布', specification: 'Spec 与独立验收契约', dsl: '约束 AI 实现，保留未覆盖要求', formal: 'Lean 模型证明与真实代码对应证据', source: '确认本次流程读取的代码版本。', analysis: '分析目标、业务边界和可观察的验收条件。', solution: '为已确认的验收条件制定实现方案。', plan: '安排里程碑、测试环境和回退条件。', tasks: '拆分改动范围明确、带依赖的执行任务。', execution: '在隔离副本中修改、测试并复核补丁。', acceptance: '按验收场景逐项确认交付结果。', integration: '在目标分支副本中试应用补丁并复跑测试。', merge: '确认后将已验收的补丁合入本地分支。' },
    activity: { preparing: '准备隔离副本', baseline: '运行基线测试', tasks: '执行代码任务', verification: '验证冻结补丁', review: '独立复核补丁' },
    queue: '任务队列', all: '全部任务', upcoming: '后续任务', completed: '已执行', empty: '任务拆分后，这里会显示具体任务、先后依赖和当前执行位置。', noUpcoming: '本轮代码任务已执行，后续请查看验证与验收节点。',
    milestones: '后续里程碑', draft: '以下内容尚待复核', dependencies: '依赖', waits: '等待', none: '无前置任务', goal: '目标', completion: '完成条件', verification: '验证', expected: '预期结果', scope: '改动范围', result: '本轮记录', repair: '修订',
    versions: '候选版本', evidence: '源码引用', next: '后续节点', refreshed: '最近刷新', noDocument: '产物尚未生成',
  },
  en: {
    title: 'Delivery dashboard', current: 'Current node', done: 'Nodes completed', map: 'Process nodes', follow: 'Follow current', inspect: 'Node details', actions: 'Open actions', document: 'Open artifact',
    nodes: { 'acceptance-tests': 'Independent acceptance tests', normalization: 'Standard requirement', specification: 'Implementation Spec', dsl: 'Business DSL', formal: 'Formal verification', source: 'Source baseline', analysis: 'Analysis', solution: 'Solution', plan: 'Delivery plan', tasks: 'Task definition', execution: 'Isolated execution', acceptance: 'Manual acceptance', integration: 'Integration check', merge: 'Local merge' },
    states: { pending: 'Not started', running: 'Running', completed: 'Completed', waiting: 'Action needed', blocked: 'Blocked / revise', failed: 'Failed', stopped: 'Stopped / interrupted', ready: 'Ready', draft: 'Unreviewed' },
    hints: { 'acceptance-tests': 'Freeze independent tests and bind each actual result.', normalization: 'Original input, standard document, clarification and publication.', specification: 'Spec and independent acceptance contract.', dsl: 'Constrain AI implementation and retain uncovered requirements.', formal: 'Lean model proofs and real-code correspondence.', source: 'Confirm the code version used by this delivery.', analysis: 'Define scope and observable acceptance outcomes.', solution: 'Design implementation for approved acceptance criteria.', plan: 'Arrange milestones, test environments and rollback.', tasks: 'Define scoped implementation tasks and dependencies.', execution: 'Edit, test and review the patch in isolated copies.', acceptance: 'Confirm each acceptance scenario.', integration: 'Apply the patch to a target-branch copy and rerun tests.', merge: 'Confirm publishing the accepted patch to the local branch.' },
    activity: { preparing: 'Preparing isolated copy', baseline: 'Running baseline tests', tasks: 'Implementing tasks', verification: 'Verifying frozen patch', review: 'Independent patch review' },
    queue: 'Task queue', all: 'All tasks', upcoming: 'Upcoming tasks', completed: 'Executed', empty: 'After task definition, scoped tasks, dependencies and the current execution position appear here.', noUpcoming: 'Code tasks in this attempt have run. See verification and acceptance nodes next.',
    milestones: 'Upcoming milestones', draft: 'This content awaits review', dependencies: 'Depends on', waits: 'Waiting for', none: 'No prerequisites', goal: 'Goal', completion: 'Completion', verification: 'Verification', expected: 'Expected outcome', scope: 'Change scope', result: 'Attempt record', repair: 'Repair',
    versions: 'Candidate versions', evidence: 'Source citations', next: 'Upcoming node', refreshed: 'Last refreshed', noDocument: 'Artifact not generated yet',
  },
  ja: {
    title: 'プロセスダッシュボード', current: '現在のノード', done: '完了ノード', map: 'プロセスノード', follow: '現在位置を追跡', inspect: 'ノード詳細', actions: '操作を開く', document: '成果物を開く',
    nodes: { 'acceptance-tests': '独立受け入れテスト', normalization: '標準要件', specification: '実装仕様', dsl: '業務 DSL', formal: '形式検証', source: 'コード基準', analysis: '要件分析', solution: '技術設計', plan: '納品計画', tasks: 'タスク分解', execution: '隔離実行', acceptance: '手動受け入れ', integration: '統合確認', merge: 'ローカルマージ' },
    states: { pending: '未開始', running: '実行中', completed: '完了', waiting: '対応待ち', blocked: '保留 / 要修正', failed: '失敗', stopped: '停止 / 中断', ready: '実行待ち', draft: '未審査' },
    hints: { 'acceptance-tests': '実装前に独立テストを固定します', normalization: '元の入力、標準文書、確認と公開。', specification: '実装仕様と独立した受け入れ契約。', dsl: 'AI実装を制約し、未対応の要件も保持。', formal: 'Leanモデル証明と実装の対応。', source: 'フローが使用するコードの版を確認します。', analysis: '範囲と観察可能な受け入れ条件を定義します。', solution: '承認済み条件の実装方式を設計します。', plan: '段階、検証環境とロールバック条件を計画します。', tasks: '変更範囲と依存関係を持つタスクを定義します。', execution: '隔離コピーで変更、テスト、審査を行います。', acceptance: '各受け入れ条件を確認します。', integration: '対象ブランチのコピーで適用とテストを行います。', merge: '確認後に受け入れ済みパッチをローカルへ反映します。' },
    activity: { preparing: '隔離コピーを準備中', baseline: '基準テストを実行中', tasks: 'コードタスクを実行中', verification: '固定パッチを検証中', review: 'パッチを独立審査中' },
    queue: 'タスクキュー', all: '全タスク', upcoming: '後続タスク', completed: '実行済み', empty: 'タスク分解後に内容、依存関係と現在位置を表示します。', noUpcoming: '今回のコードタスクは実行済みです。検証と受け入れノードを確認してください。',
    milestones: '後続マイルストーン', draft: '以下は審査待ちです', dependencies: '依存', waits: '待機先', none: '前提タスクなし', goal: '目標', completion: '完了条件', verification: '検証', expected: '期待結果', scope: '変更範囲', result: '実行記録', repair: '修正',
    versions: '候補の版数', evidence: 'ソース参照', next: '後続ノード', refreshed: '最終更新', noDocument: '成果物は未生成です',
  },
}

const waitingCopy = {
  zh: { contract: '请在下方查看当前契约、澄清问题或真实验证结果。', baseline: '项目存在未提交改动，正在等待你选择代码基线。选择后才会开始分析。', analysis: '流程已创建，等待启动需求分析。', handoff: '当前阶段已通过，正在衔接下一阶段。', decision: '等待你回答业务待确认项，答复后继续。', execution: '任务拆分已通过，等待你填写并确认隔离测试配置后开始执行。', acceptance: '代码执行与复核已通过，等待你逐项人工验收。', integration: '人工验收已通过，等待发起合并前检查。', merge: '合并前检查已通过，等待你确认本地合并。', failed: '本阶段执行失败。查看错误并继续处理。', stopped: '流程已停止或中断，需要继续后才会推进。', blocked: '本阶段需要修订或补充材料，处理后才能继续。', action: '处理待办', source: '选择代码基线', files: '处未提交改动' },
  en: { contract: 'Inspect the current contract, questions or actual verification results below.', baseline: 'Uncommitted changes detected. Choose a source baseline to start analysis.', analysis: 'Workflow created. Start requirements analysis to continue.', handoff: 'Checkpoint passed. Advancing to the next checkpoint.', decision: 'Answer the pending business questions to continue.', execution: 'Task review passed. Confirm an isolated test configuration to start execution.', acceptance: 'Execution and review passed. Manual acceptance is required.', integration: 'Acceptance passed. Start the pre-merge check.', merge: 'Pre-merge check passed. Confirm the local merge.', failed: 'This checkpoint failed. Review the error to continue.', stopped: 'The workflow stopped or was interrupted. Resume to continue.', blocked: 'Revision or additional evidence is required to continue.', action: 'Handle pending action', source: 'Choose source baseline', files: 'uncommitted changes' },
  ja: { contract: '下の契約、確認事項または実際の検証結果を確認してください。', baseline: '未コミットの変更があります。コード基準を選ぶと分析を開始します。', analysis: 'フローを作成しました。要件分析の開始待ちです。', handoff: '審査を通過し、次の段階へ移行中です。', decision: '業務の確認事項に回答すると再開します。', execution: 'タスク審査を通過しました。隔離テスト設定を確認すると実行します。', acceptance: '実行と審査を通過しました。手動受け入れ待ちです。', integration: '受け入れ済みです。マージ前の確認を開始してください。', merge: 'マージ前の確認を通過しました。ローカルマージを確認してください。', failed: 'この段階は失敗しました。エラーを確認してください。', stopped: 'フローが停止または中断しました。再開が必要です。', blocked: '修正または追加の根拠が必要です。', action: '確認事項を開く', source: 'コード基準を選択', files: '件の未コミット変更' },
}

function StateIcon({ state }: { state: DeliveryNodeState }) {
  if (state === 'completed') return <Check size={13} aria-hidden="true" />
  if (state === 'running') return <Activity size={13} aria-hidden="true" />
  if (state === 'stopped') return <Pause size={12} aria-hidden="true" />
  if (state === 'blocked' || state === 'failed') return <AlertCircle size={13} aria-hidden="true" />
  return null
}

export function DeliveryDashboard({ run, language, updatedAt, openActions, openDocument }: {
  run: ComplexDeliveryDetail; language: AppLanguage; updatedAt?: number
  openActions: () => void; openDocument: (stage: DeliveryCheckpoint) => void
}) {
  const labels = copy[language]
  const workspaceExpanded = useAppStore(state => state.workspaceExpanded)
  const setWorkspaceExpanded = useAppStore(state => state.setWorkspaceExpanded)
  const expandLabel = language === 'zh' ? workspaceExpanded ? '收起仪表盘' : '展开仪表盘'
    : language === 'ja' ? workspaceExpanded ? '表示を縮小' : '表示を拡大' : workspaceExpanded ? 'Collapse dashboard' : 'Expand dashboard'
  const dashboard = deliveryDashboard(run)
  const waiting = waitingCopy[language]
  const [selection, setSelection] = useState<DeliveryNodeId>()
  const [expanded, setExpanded] = useState(true)
  const [filter, setFilter] = useState<'all' | 'upcoming'>('all')
  const detailId = useId()
  const mapId = useId()
  const selected = dashboard.nodes.find(node => node.id === selection) ?? dashboard.current
  const next = dashboard.nodes.find(node => node.state !== 'completed' && !node.current)
  const tasks = dashboard.tasks.filter(task => filter === 'all' || task.state !== 'completed')
  const currentTask = dashboard.currentTask
  const nextTask = dashboard.tasks.find(task => task.state !== 'completed' && task.task.id !== currentTask?.task.id)
  const activity = dashboard.current.id === 'execution' && dashboard.executionActivity
    ? labels.activity[dashboard.executionActivity] : undefined
  return <section className="delivery-dashboard" aria-label={labels.title}>
    <div className="delivery-dashboard__heading"><h3>{labels.title}</h3><button type="button" onClick={() => setWorkspaceExpanded(!workspaceExpanded)}>
      {workspaceExpanded ? <Minimize2 size={12} aria-hidden="true" /> : <Maximize2 size={12} aria-hidden="true" />}{expandLabel}
    </button></div>
    <div className="delivery-dashboard__now">
      <div className="delivery-dashboard__eyebrow"><Activity size={13} aria-hidden="true" />{labels.current}<span className={`delivery-dashboard__state delivery-dashboard__state--${dashboard.current.state}`}>{labels.states[dashboard.current.state]}</span></div>
      <p className="delivery-dashboard__current" aria-live="polite">{labels.nodes[dashboard.current.id]}{activity && <span> · {activity}</span>}</p>
      {dashboard.waitReason && <div className="delivery-dashboard__waiting" role="note">
        <p>{waiting[dashboard.waitReason]}</p>
        {dashboard.waitReason === 'baseline' && <p>{run.source.preflight?.files.length} {waiting.files}</p>}
        {dashboard.current.detail && <p className="delivery-dashboard__issue">{dashboard.current.detail}</p>}
        {dashboard.waitReason !== 'handoff' && <button type="button" onClick={openActions}>{dashboard.waitReason === 'baseline' ? waiting.source : waiting.action}</button>}
      </div>}
      {dashboard.liveActivity && <DeliveryLiveActivity activity={dashboard.liveActivity} language={language} />}
      {currentTask && <p className="delivery-dashboard__current-task"><code>{currentTask.task.id}</code> {currentTask.task.title}</p>}
      {nextTask && <p className="delivery-dashboard__current-next">{labels.upcoming} · <code>{nextTask.task.id}</code> {nextTask.task.title}</p>}
      <div className="delivery-dashboard__meter" role="progressbar" aria-label={labels.done} aria-valuemin={0} aria-valuemax={dashboard.nodes.length} aria-valuenow={dashboard.completedNodes}>
        {dashboard.nodes.map(node => <i key={node.id} data-state={node.state} />)}
      </div>
      <div className="delivery-dashboard__meta"><span>{labels.done} {dashboard.completedNodes}/{dashboard.nodes.length}</span>{updatedAt && <time dateTime={new Date(updatedAt).toISOString()}>{labels.refreshed} {new Date(updatedAt).toLocaleTimeString({ zh: 'zh-CN', en: 'en', ja: 'ja' }[language], { hour12: false })}</time>}</div>
    </div>
    <div className="delivery-dashboard__body"><div className="delivery-dashboard__process"><div className="delivery-dashboard__map-heading">
      <button type="button" aria-expanded={expanded} aria-controls={mapId} onClick={() => setExpanded(value => !value)}><ChevronDown size={14} className={expanded ? '' : '-rotate-90'} aria-hidden="true" />{labels.map}</button>
      {selection && <button type="button" onClick={() => setSelection(undefined)}><Focus size={13} aria-hidden="true" />{labels.follow}</button>}
    </div>
    <div id={mapId} hidden={!expanded}>
      <ol className="delivery-dashboard__rail" aria-label={labels.map}>
        {dashboard.nodes.map((node, index) => <li key={node.id} data-state={node.state}>
          <button type="button" className="delivery-dashboard__node" data-selected={selected.id === node.id || undefined}
            data-node={node.id} data-state={node.state} aria-current={node.current ? 'step' : undefined} aria-pressed={selected.id === node.id} aria-controls={detailId}
            onClick={() => setSelection(node.id)}>
            <span className="delivery-dashboard__node-dot"><StateIcon state={node.state} /><span>{String(index + 1).padStart(2, '0')}</span></span>
            <span className="delivery-dashboard__node-name">{labels.nodes[node.id]}</span>
            <span className={`delivery-dashboard__state delivery-dashboard__state--${node.state}`}>{labels.states[node.state]}</span>
          </button>
        </li>)}
      </ol>
      <div id={detailId} className="delivery-dashboard__inspect" aria-label={labels.inspect}>
        <h3>{labels.nodes[selected.id]}</h3>
        <p>{labels.hints[selected.id]}</p>
        {selected.detail && <p className="delivery-dashboard__issue">{selected.detail}</p>}
        {selected.versions ? <p className="delivery-dashboard__meta">{labels.versions} {selected.versions} · {labels.evidence} {selected.evidence ?? 0}</p> : null}
        <div className="delivery-dashboard__links">
          {selected.document && <button type="button" onClick={() => openDocument(selected.id as DeliveryCheckpoint)}><FileText size={13} aria-hidden="true" />{labels.document} · {selected.id}.md</button>}
          {selected.current && selected.state !== 'completed' && <button type="button" onClick={openActions}>{labels.actions}</button>}
          {selected.state === 'pending' && !selected.document && <span>{labels.noDocument}</span>}
        </div>
      </div>
    </div>
    </div>
    <section className="delivery-dashboard__queue" aria-label={labels.queue}>
      <div className="delivery-dashboard__queue-heading"><h3>{labels.queue}</h3>{dashboard.tasks.length > 0 && <span>{labels.completed} {dashboard.completedTasks}/{dashboard.tasks.length}</span>}</div>
      {dashboard.tasks.length > 0 ? <>
        <div className="delivery-dashboard__filters" role="group" aria-label={labels.queue}>
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{labels.all}</button>
          <button type="button" aria-pressed={filter === 'upcoming'} onClick={() => setFilter('upcoming')}>{labels.upcoming} · {dashboard.tasks.length - dashboard.completedTasks}</button>
        </div>
        {dashboard.taskSource === 'draft' && <p className="delivery-dashboard__muted">{labels.draft}</p>}
        {!tasks.length && <p className="delivery-dashboard__muted">{labels.noUpcoming}</p>}
        <ol className="delivery-dashboard__tasks">
          {tasks.map(({ task, state, waitingFor, summary, files, repairing }) => <li key={task.id} data-task={task.id} data-state={state}>
            <details>
              <summary><code>{task.id}</code><span>{task.title}{repairing && <small> · {labels.repair}</small>}</span><span className={`delivery-dashboard__state delivery-dashboard__state--${state}`}>{labels.states[state]}</span></summary>
              <dl>
                <dt>{labels.goal}</dt><dd>{task.goal}</dd><dt>{labels.dependencies}</dt><dd>{task.dependsOn.join(' · ') || labels.none}</dd>
                <dt>{labels.completion}</dt><dd>{task.completion}</dd><dt>{labels.verification}</dt><dd>{task.verification.method}</dd>
                <dt>{labels.expected}</dt><dd>{task.verification.expected}</dd>
                {task.changeScope.length > 0 && <><dt>{labels.scope}</dt><dd>{task.changeScope.map(entry => entry.path).join('\n')}</dd></>}
                {summary && <><dt>{labels.result}</dt><dd>{summary}{files.length > 0 && <pre>{files.join('\n')}</pre>}</dd></>}
              </dl>
            </details>
            <p className="delivery-dashboard__task-deps">{waitingFor.length ? `${labels.waits} ${waitingFor.join(' · ')}` : task.dependsOn.length ? `${labels.dependencies} ${task.dependsOn.join(' · ')}` : labels.none}</p>
          </li>)}
        </ol>
      </> : <>
        <p className="delivery-dashboard__muted">{labels.empty}</p>
        {dashboard.milestones.length > 0 && <div className="delivery-dashboard__milestones"><h4>{labels.milestones}{!dashboard.planApproved && ` · ${labels.draft}`}</h4>
          {dashboard.milestones.map(milestone => <p key={milestone.id}><code>{milestone.id}</code> {milestone.title}<small>{milestone.deliverable}</small></p>)}
        </div>}
      </>}
      {next && <p className="delivery-dashboard__next">{labels.next} · {labels.nodes[next.id]}</p>}
    </section>
    </div>
  </section>
}
