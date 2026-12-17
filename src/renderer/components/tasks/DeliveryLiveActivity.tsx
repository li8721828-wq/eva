import { useEffect, useState } from 'react'
import type { AppLanguage } from '@/stores/use-app-store'
import type { DeliveryAgentActivity } from '../../../shared/types/complex-delivery'

const copy = {
  zh: { title: '实时活动', author: '主流程 Agent', checker: '复核 Agent', request: '模型请求', citations: '源码引用', sections: '已保存分块',
    model: '等待模型返回', tool: '调用工具', 'tool-result': '收到工具结果', validating: '校验结构化结果', retry: '调整输出后重试', elapsed: '已等待', seconds: '秒',
    tools: ['查找项目文件', '搜索源码', '读取源码', '保存产物分块', '读取产物分块', '删除产物分块'] },
  en: { title: 'Live activity', author: 'Author Agent', checker: 'Checker Agent', request: 'Model requests', citations: 'Source citations', sections: 'Saved sections',
    model: 'Waiting for model response', tool: 'Calling tool', 'tool-result': 'Tool result received', validating: 'Validating structured result', retry: 'Retrying adjusted output', elapsed: 'Waiting', seconds: 's',
    tools: ['Find project files', 'Search source', 'Read source', 'Save artifact section', 'Read artifact section', 'Delete artifact section'] },
  ja: { title: '実際の処理状況', author: '担当 Agent', checker: '確認 Agent', request: 'モデル要求', citations: 'ソース参照', sections: '保存済み分割データ',
    model: 'モデルの応答待ち', tool: 'ツール呼び出し', 'tool-result': 'ツール結果を受信', validating: '構造化結果を検証中', retry: '出力を調整して再試行', elapsed: '待機', seconds: '秒',
    tools: ['ファイルを検索', 'ソースを検索', 'ソースを読み込み', '分割データを保存', '分割データを読み込み', '分割データを削除'] },
}
const tools = ['find_project_files', 'search_project_source', 'read_project_source', 'save_checkpoint_section', 'read_checkpoint_section', 'delete_checkpoint_section']

export function DeliveryLiveActivity({ activity, language }: { activity: DeliveryAgentActivity; language: AppLanguage }) {
  const labels = copy[language]
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const last = activity.events.at(-1)
  const describe = (event: DeliveryAgentActivity['events'][number]) => `${labels[event.kind]}${event.tool ? ` · ${labels.tools[tools.indexOf(event.tool)] ?? event.tool}` : ''}`
  const time = (at: number) => new Date(at).toLocaleTimeString({ zh: 'zh-CN', en: 'en', ja: 'ja' }[language], { hour12: false })
  return <div className="delivery-dashboard__live" aria-label={labels.title}>
    <p className="delivery-dashboard__live-title">{labels[activity.role]} · {labels.title}</p>
    {last && <p className="delivery-dashboard__live-current" aria-live="polite">{describe(last)}{last.kind === 'model' && <span aria-live="off"> · {labels.elapsed} {Math.max(0, Math.floor((now - last.at) / 1000))} {labels.seconds}</span>}</p>}
    <p className="delivery-dashboard__meta">{labels.request} {activity.request} · {labels.citations} {activity.sourceCitations} · {labels.sections} {activity.savedSections}</p>
    <ol>{activity.events.filter(event => event.kind !== 'tool').slice(-5).map((event, index) => <li key={`${event.at}-${index}`}><time dateTime={new Date(event.at).toISOString()}>{time(event.at)}</time><span>{describe(event)}</span></li>)}</ol>
  </div>
}
