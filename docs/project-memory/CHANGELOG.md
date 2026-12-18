# 工程记忆变更记录

## 2026-10-29：确定性代码生成改为生成器插件（1 个 → 4 个目标）

- 影响文件：新增 `src/main/services/codegen/{types,index,java-reference,java-maven,json-schema,sql-ddl}.ts`、`docs/确定性代码生成流程说明.md`；重写 `src/main/services/deterministic-coding-service.ts`（改为委托注册表，保留 `parseDomainDsl` / `writeSemanticDslPackage` / `writeGenerationIr` / `writeImmutableFile`）；修改 `src/main/services/requirement-engineering-service.ts`（`/coding` 读 target model → 解析生成器 → 按目标生成 → 报告随生成器变化；新增私有 `readOptionalJson`）；测试 `tests/unit/deterministic-coding-service.test.ts`（4 → 36 项）。
- 动因：`/coding` 原来只有一个写死的 `builtin-java-reference`，用户要用别的目标必须改流水线；且 DSL 写了未知字段类型会被**静默**当成 `String`，验证器只 `stat` 文件是否存在。
- 变化：`CodeGenerator` 契约（`id`/`label`/`target`/`outputKind`/`capabilities`/`options`/`generate`）是纯函数，注册表提供 `getCodeGenerator` / `resolveCodeGenerator` / `validateGeneratorOptions`。已注册 4 个：`java-reference`（字节输出与重构前完全一致，磁盘上已有的 content-addressed 包仍验证通过）、`java-maven`（Maven 目录树 + `pom.xml` + 每实体单测，选项 `useRecords` / `nativeTypes`）、`json-schema`（draft 2020-12，`production`）、`sql-ddl`（PostgreSQL DDL，标 `migration-approval`）。`/coding` 从 `<intermediate>/02-generation-ir/target-model.yaml` 读批准声明：文件缺失才写入默认（默认值显式写死为 `java-reference`，不是「取第一个注册的」）；文件存在但不是 JSON、`generator` 不存在、`options` 有未声明键或非法值、`production_output: true` 但生成器是 `reference`、`output_kind` 与生成器不一致——五种情况全部整轮失败，不回落到默认。产物含 `generation-result.yaml`（`adapter` / `generated` / `preserved` / `requires_target_adapter` / `details`），验证检查 adapter 一致、`generated` 非空、包内除 result 外还有文件。写入一律 `writeGeneratedFile`（内容不同即抛 `Existing deterministic artifact differs`），越界路径（`../x`）在 `writeGeneratedPackage` 被拒。
- 类型严格化：`parseFieldType` 归一化 `String/Str/Varchar`→`string`、`Money/Decimal/Double`→`decimal`、`GUID`→`uuid` 等；未知类型报错并列出可用集合，**不再退化为 `String`**。`decimal` 的 Java 落点由 `double` 改为 `java.math.BigDecimal`（精度语义，属有意变更）。
- 验证：`npm run typecheck` 通过（node + web）；全量 `npm test` **122 文件 / 1006 项通过**（32 项为本次新增）。`deterministic-coding-service.test.ts` 覆盖：同一 DSL 两次输出字节相同、四个生成器各自通过 verification、选项拼写/取值被拒、target model 五种拒绝路径、`java-reference` 字节兼容（固定文本断言）、越界写入被拒、空包（只有 result）不通过验证、SQL 主键/保留字引用/无 id 表不加键、JSON Schema 的 `required` 列表与 `requireAllFields` 开关。
- 剩余风险：①验证是结构性的，不编译不跑测试；要确认 Java 可编译需接 `mvn`/`javac`，涉及 sandbox 与耗时。②`sql-ddl` 是 PostgreSQL 方言（`timestamptz`、双引号标识符），MySQL 需另写生成器，不要把方言差异塞进 option。③`generated` 存的是 DSL 构件名（`Invoice`、`sales_orders`）而非文件名，前端若展示文件列表应读目录。④XCERP/MyBatis/Maven overlay/交付审批仍只在外部 Python 流水线（`docs/code-production-pipeline架构说明.md`）里，未移植。⑤`/coding` 复用检查仍比对 `codegen-manifest.json` 的 `status` + `sourceDslSha256`，**不比对 generator**：在同一个 DSL 上把 target model 换成另一个生成器会命中复用分支。确需换目标时应同时变更 DSL 或清理 `coding/output/runs/<hash>`。

## 2026-10-29：程序化 Skill——声明式入口 + 受控执行通道

- 影响文件：新增 `src/main/tools/skill-command.ts`（声明解析与参数校验，纯函数）、`tests/unit/skill-command.test.ts`（33 项）、`tests/unit/skill-run.test.ts`（19 项）、`docs/程序化Skill说明.md`；修改 `src/main/tools/skill-frontmatter.ts`（重复键收集为数组、双引号 `\"`/`\\` 反转义）、`src/main/services/skill-service.ts`（发现期校验入口、`SkillEntryPointError`、`loadSkill` 输出声明命令、`runSkillCommand` 执行通道）、`src/main/tools/skill-tools.ts`（新增 `run_skill_command`，更新 `write_skill_file` 描述）、`src/main/services/tool-approval-policy.ts`（`terminal-command` 分类 + 卡片摘要）、`src/shared/types/skill.ts`（`SkillRecord.commands`、`SkillCommandSummary`）、`src/shared/tool-catalog.ts`（新条目，版本 34→35）、`src/shared/constants.ts`（Coding Assistant 加入工具）、`src/main/agent-engine/context.ts`（按工具可用性追加一行说明）；测试补充 `skill-catalog-prompt`（+2）、`skill-write`（+3）、`tool-approval-policy`（+1）、`tool-catalog`（+1）。
- 动因：Skill 此前只有文本形态，`load_skill` / `write_skill_file` 的描述明确写着「never executes anything」，与「Skill 有程序化控制」的定位不符，也没有可信的执行边界。
- 变化：`SKILL.md` frontmatter 可声明 `run_command`（JSON 对象或数组，也可重复写），字段为 `name` / `interpreter` / `entry` / `args` / `approval` / `timeout_ms` / `description`。命令、解释器、入口全部来自该文件——工具参数里没有 command 字符串，模型只能选「跑哪一条」并填声明过的 `{placeholder}`。执行前完成：Skill 存在且启用 → 命令已声明 → 参数只允许声明过的槽位且拒绝 shell 元字符/前导 `-`/`..`/盘符/超长 → 目录与入口重新 `realpath` 且必须在 Skill 目录内、非目录、非二进制 → 当前 Agent 的沙箱判定（`evaluateSkillCommandSandbox`，Skill 目录仅在该次判定加入允许集）→ `spawn(argv, { shell: false })`。每次运行把入口复制到临时目录再执行（运行中的脚本改不了下次要跑的代码），结束即删；`cwd` 为 Skill 目录；超时/取消 `SIGKILL` 并有 2 秒兜底 resolve；stdout/stderr 各截断 10000 字符。发现期就会拒绝入口缺失/越界/二进制的 Skill（记为诊断，不进目录），避免模型被提供一个「批了也跑不起来」的命令。`run_skill_command` 归入 `terminal-command` 审批类别，`approval: none` 不绕过全局策略。
- 创作顺序：先写声明为合法的 `SKILL.md`，再写入口脚本。前者会以「已保存但未列出：入口缺失」返回并暂不进目录；已存在的入口再次写入必须 `overwrite: true`，防止悄悄替换一个已被批准过的声明所运行的代码。
- 验证：`npm run typecheck` 通过（node + web）；全量 `npm test` **122 文件 / 974 项通过**。`skill-run.test.ts`（23 项）用真实 `node` 进程验证了成功执行、失败退出码、300ms 超时终止、「运行中改写入口不影响磁盘副本」，以及沙箱边界（strict 下全局 Skill 可跑、被拒规则在 spawn 前返回、模型参数不能借 Skill 目录越界）。链接越界测试在无法创建符号链接的环境会跳过。
- 剩余风险：①沙箱判定只覆盖 `evaluateCommand`（危险命令黑名单 + 平台路径启发），没有包一层 OS 级隔离（`wrap` 未参与），因为 `spawn` 不经过终端服务；真要 AppContainer/bwrap 级别需要把运行改走包装后的 argv。②沙箱后端在 `initializeSandbox()` 探测前是放行 noop，单元测试需显式探测才能测到拒绝分支。③解释器按 `py/python/python3`（Windows）或 `python3/python` 顺序探测，只把 `ENOENT` 当作继续下一个；找到的解释器版本由机器决定。④`approval: none` 目前只影响声明意图与展示，不改审批结果，尚未提供让用户按 Skill 免询问的入口。⑤Skill 尚未提供图形化的「运行」按钮，只能经模型调用 `run_skill_command`。⑥`bash` 在本机通过 WSL 解析，路径会被转换，跨平台脚本兼容性取决于用户环境。

## 2026-10-22：普通聊天改为模型驱动的执行轮次——删掉 4 轮截断

- 影响文件：`src/main/agent-engine/agent-runner.ts`（删 `MAX_NORMAL_TOOL_CYCLES = 4`，普通聊天 `toolCycleLimit` 直接用 `maxIterations`；并行只读批次补 `pendingWriteVerifications` 清除；写入未验证提示触发时重置 `completedResponse`，避免同段文字被拼接两次）、`tests/unit/agent-runner-adaptive-budget.test.ts`（+2 项）、`docs/project-memory/REGRESSION-GUARDS.md`（新守卫）。
- 动因（他的原话「长时间的运行好像支持不了……执行一点就结束了然后再问客户下一步怎么办」）：普通聊天把 4 轮当成执行预算（9-11 发布 0.1.206 时从 12 降到 4），到顶后强制进入无工具汇总，而汇总提示词要求「证据不完整就给出最小下一步」；Coding Assistant 配的 `maxIterations: 100` 被 `Math.min(…, 4)` 吃掉，调大配置无效。他要的是模型驱动：需要更多轮就给，不需要就停。
- 变化：普通聊天轮数上限只剩 `agentConfig.maxIterations`（Coding Assistant 100）作防失控安全阀；早停仅保留「相同工具批次原样重复」「用户中止」「到达绝对上限」。Goal 的检查点预算（16/20/36 后问 FINAL/CONTINUE）不变；`detailed` 逐步模式仍每轮只执行一个工具。
- 验证：定向 `agent-runner-adaptive-budget.test.ts` 41 项通过；`npm run typecheck` exit 0；全量 **120 文件 / 911 项通过**（12:27 起跑，34.23s）。新增两项：模型连续 6 轮请求工具时全部执行后才收尾；模型给出答案即结束、不追加强制回合。删上限同时暴露并修复一个被它掩盖的缺陷：并行只读批次不清 `pendingWriteVerifications`，写入后并行回读仍被判未验证（两个既有测试由红转绿）。
- 剩余风险：①模型若持续发起**不同**的工具调用，会一直跑到 100 轮才停，成本上限即此，靠用户中止兜底；②尚未用真实模型真机验证一次 >4 轮的长任务；③Goal 的检查点节奏未改。

## 2026-10-21：补充当日功能说明与技术交接文档

- 新增 `docs/2026-10-21-Eva-功能成果说明.md`、`docs/2026-10-21-Eva-技术实现与验证记录.md`，分别面向使用者与开发维护人员，整理主线/交接、AI 起草、界面统一、验证与剩余边界；区分当天工作和此前积累的稳定性整改。
- 代码已提交为 `ffcaec1` 并推送 `origin/develop`，版本仍为 0.1.206，未生成安装包；下方各工作阶段的“未提交/推送”描述保留为当时状态。本次两份文档为该提交后的补充。
- 验证：核对既有工程记录、提交范围、版本与最终 120 文件/909 项测试日志；检查 Markdown 本地链接和差异格式。仅修改文档，未重新运行应用测试，也未新增运行协议或回归约束。真实账号与在线多人协作仍未验收。

## 2026-10-21：统一工作台、设置导航与状态表达

- 影响文件：`renderer/App.tsx`、`stores/use-app-store.ts`、`components/{chat,sidebar,tasks,settings,agents,ui}` 下相应组件与 `index.css`；新增 `ui/Switch.tsx`、`lib/{agent-presentation,cost-presentation,settings-detail-copy,workspace-copy}.ts`，扩展 `floating-layer` 的非模态工作区支持。更新 `docs/PURPOSES.md`、架构与回归防护；新增成本/智能体显示测试及真实 App 浏览器夹具，扩充已有设置/主线验证。
- 工作台：聊天标题增加项目上下文，项目行和聊天标题提供主线入口。主线复用右栏组件树展开至主工作区，保留草稿与用户尺寸偏好；展开时侧栏可导航，Escape 先收回，页面切换与交接继续恢复目标页面/会话输入框。项目与当前会话不一致时不展示原会话的执行、需求和用量，明确引导选择该项目会话。空任务便签收短，空态说明下一步；执行记录读取中/失败/空态分开，失败可重试，序号阻止旧会话/项目的迟到读取覆盖当前记录。没有改变运行计划、工具证据或主线验收协议。
- 设置：分为偏好与模型、扩展与连接、用量与诊断，保留本次视图中的组内位置。技能/插件/MCP 分区查看；内部调用链按需展开。智能体页与其他页面统一页头和边距，内置名称/默认说明只作本地化显示；用户修改的说明、自定义名称和持久化消息不改写。任务、模型编辑器、模型池、插件和 MCP 的主要界面文案补充本地化。
- 共享外观：输入与按钮改用现有主题变量，布尔设置复用保留原生键盘/label/disabled 语义的 Switch；多选与验收确认继续使用 checkbox。主线表单复用输入组件，宽屏范围/验收分列，窄屏回落单列。设置标题、状态卡与侧栏选中态适配三主题；未加回窗口/项目标题下沿两条装饰线，也未重新给通用/模型/QQ 包整页白卡。
- 状态与失败：模型连接突出当前项，标签靠近连接名称，显示开关保持固定含义。QQ 连接前校验项目/智能体可用性，失效选择保留，提示可定位字段；模型池保存失败显示错误并保留修改，服务状态读取失败提供重试。成本全未计价显示“尚未估算”，不画零费用曲线；真实零费用仍显示零，部分计价注明覆盖范围/已知下限，供应商分布按当前筛选。运行概览区分配置数量、当前执行与历史异常，不把启用数量宣称为健康检查。
- 验证：定向组件/状态/价格/智能体测试通过，node/web 类型检查通过，全量 **120 文件 / 909 项**通过。首次与界面检查并发的全量运行有一项真实 Git 指纹测试超时；单独定向及随后独立全量均通过，未放宽超时或改变该测试。生产构建、trusted IPC 边界、115 项打包文件模式与 `git diff --check` 通过；构建保留已有 streamdown 指令提示。
- 界面验证：隔离 Electron 用户目录、模拟 IPC 数据。覆盖三主题，设置 620/1200px、主线表单 360/620px、实际 App 工作台 620/1400px；验证展开/收回/缩放/Escape 保留草稿与尺寸、页面切换可见性、交接继续返回会话输入框、跨项目记录作用域、会话迟到读取隔离、失败重试、QQ 失效项目阻止连接并定位、开关键盘操作、模型池失败保留、未计价/真实零费用；截图位于忽略目录 `tmp/ui-check/`，已目检主要宽窄布局和深色状态。
- 边界：未调用用户模型或 QQ 账号，界面验证不代表真实服务连通性或多人协作端到端验收。原始错误/工具名称/第三方插件内容仍可能含英文；未重写全部历史页面与第三方内容。项目原有未提交修改保留，本轮未提交、推送或生成安装包。

## 2026-10-21：主线 AI 分析并填入新建草稿

- 新增 `services/purpose-draft-service.ts`、`renderer/components/tasks/PurposeDraftAssistant.tsx`、`tests/unit/purpose-draft-service.test.ts`；修改主线共享类型/IPC 契约/preload、`ipc/{purpose,index}.ts`、`storage/purpose-store.ts`、`memory-sanitizer.ts`、`PurposePanel.tsx`、局部样式、浏览器夹具与使用说明。
- 新建主线支持一句需求自动生成名称、目标、范围、验收标准与里程碑；同项目当前会话来源默认不勾选。生成使用当前选择的模型，仅取有限公开会话文本和已有缓存索引元数据，不运行工具、不修改项目或既有主线。其他工作树索引不冒充当前代码；常见凭据模式在输入/输出脱敏，输出严格校验字段/长度，截断、工具调用或无效 JSON 拒绝应用。
- 草稿保持可编辑，支持撤回；AI 假设/待确认项作为可编辑规划备注，用户保存后进入主线 notes，原始需求、会话片段、模型响应和临时生成状态不进入共享文件。planningNotes 只用于创建输入，不增加持久化文档顶层字段。模型生成不能写完成状态或验证依据。
- 同 renderer 限一项生成，取消按 owner/requestId 隔离，窗口关闭取消所属请求；60 秒超时同时通过 AbortSignal 和 Promise.race 处理忽略取消的 provider。来源变更、取消后的迟到响应失效；失败保留原表单，生成期间锁定保存字段。
- 验证：新增辅助模型分析 10 项、规划备注持久化 1 项；定向 20 项、node/web 类型检查、全量 **118 文件 / 902 项**、IPC 边界与 115 项打包规则通过。界面夹具验证自动填五字段、未保存前无创建、同项目会话 opt-in、撤回、生成失败保留字段、取消后迟到结果不覆盖、规划备注随保存保留；三主题 × 360/620px 无横向溢出，`tmp/ui-check/purpose-draft-*.png` 已目检。生产构建通过，保留既有 streamdown 指令提示。
- 边界：模型测试使用受控模拟 provider，未调用用户账号或真实模型；生成计划质量仍需用户核实。本轮仅新建表单自动起草，不自动改写已有主线、历史验收或执行记录，索引元数据不等于已阅读源码/执行测试。未提交或推送。

## 2026-10-21：项目任务主线、公开进度与跨会话交接第一版

- 新增 `shared/types/purpose.ts`、`storage/purpose-store.ts`、`services/purpose-{service,code-state}.ts`、`ipc/purpose.ts`、`tools/purpose-tools.ts`、`renderer/components/tasks/PurposePanel.tsx`；接入 storage/IPC/preload/shared contract、聊天/Goal/团队/App Server/QQ 上下文与实际执行记录，任务工作区增加「主线」。新增 `docs/PURPOSES.md`；`.gitignore` 仅放行根项目 `.eva/purposes/*.json`，其余运行产物、锁和临时文件继续忽略。
- 主线用稳定 UUID 和项目内 JSON 保存目标、范围、验收标准、里程碑、决策/发现、公开进度、工具元数据、交接及变更历史。原子写入、文件大小/schema/路径检查、写锁和期望 revision 防止损坏与旧草稿覆盖；普通会话更新不能修改 purposeId，关联需校验同项目和执行状态。
- 人工里程碑完成需验证依据，整条主线验收需全部里程碑完成和说明；基线与里程碑计划变化保留旧记录。`record_purpose_progress` 属于受审批的 workspace-write，Coding Assistant 默认增加该能力（工具目录 34）；只允许公开报告、进行中/受阻状态，不授予验收、目标修改或跨项目权限。AI 报告与步骤状态均视为待核实结论。
- 接手检查记录 Git 分支/提交及暂存、未暂存、未跟踪内容的指纹，排除主线自身。不能核实则显示 unknown，不能冒充一致。继续时复检代码/revision，创建使用本地模型配置、workspace 权限和空目录授权的新会话，下一步放入草稿，由用户发送。不会自动切分支、执行命令、提交、推送或重放工具。
- 子会话沿父关系解析主线，Goal 的显式 `purposeContext` 在步骤边界刷新，不继承父聊天全文。交接检查拦截活动/可恢复任务及实际子运行；已停止父任务的历史子会话 running 元数据不永久阻塞交接。执行记录保存失败通知/记录活动，不触发已成功操作的重试。
- 验证：新增主线存储 8 项、服务 12 项、真实 Git 指纹 3 项、Goal 交接引用 1 项；定向测试、node/web 类型检查、全量 **117 文件 / 891 项**、生产构建、IPC 边界与 115 项打包文件模式检查通过。真实 Git 测试涉及多次 Windows 子进程调用，单项显式允许 15 秒，避免与全量/构建并发时误触默认 5 秒超时。`git check-ignore` 确认主线 JSON 可追踪、锁/临时/其他运行产物仍忽略。
- 界面验证：隔离 Electron 夹具检查创建、关联、人工交接、代码变化复核、继续新会话、保存失败保留草稿，三主题 × 360/620px 无横向溢出；截图 `tmp/ui-check/purpose-*.png` 已目检。真实存储测试把主线复制到另一个目录并使用全新的本地项目 ID/会话目录接手，不依赖原聊天。未调用真实模型或使用用户凭据；夹具不是多人网络协作端到端验证。
- 剩余边界：第一版通过项目文件/Git 移交，未实现在线同步、跨机器任务租约、补丁打包、自动环境安装或 CI 验收。记录时点代码快照不证明每个检查对应同一版本。每份主线 2 MB，单条执行最多 100 工具/50 步骤，模型参考最多 24,000 字符；原始聊天、命令参数/输出和个人记忆不自动共享。意外退出遗留写锁时需确认无写入进程后移除锁；细节见使用说明。未提交或推送。

## 2026-10-20：去除顶部两条装饰分隔线

- 影响文件：`renderer/index.css`、`renderer/components/sidebar/Sidebar.tsx`。
- 移除窗口标题栏的底边框、左侧“项目”页头的底边框工具类；保留既有高度、标题栏拖拽区、窗口操作与侧栏收起操作。
- 验证：核对对应样式与 JSX，`git diff --check`、`npm run typecheck`、全量 **114 文件 / 867 项**通过。纯装饰改动，未新增测试或变更交互逻辑；未额外做真机截图验证。

## 2026-10-20：再次调整通用与 QQ 页的表单布局

- 影响文件：`renderer/components/settings/SettingsDialog.tsx`、`renderer/index.css`、`renderer/lib/settings-page-copy.ts`、`tests/browser/{settings-fixture.tsx,runner.cjs}`。仅改通用/QQ 对应 JSX 与专用样式；模型页、成本中心、长期记忆保持前一轮状态。
- 通用：列宽收至 60rem，标签统一置于控件上方；语言与主题同组，目录随后，网络独立成组，去掉逐行宽屏左右推开的布局。主题改为三枚带配色缩略图和选中状态的按钮，仍调用原 `setTheme` 保存。代理方式/检测地址并排，手动代理字段按选择显示，窄内容宽度自动改为单列。
- QQ：列宽收至 68rem，主表单与连接状态侧区分栏，窄内容宽度把状态移至表单前方；状态小区包含真实状态、诊断和测试环境开关，表单本身无白卡。启用/环境改成有原生 checkbox 语义的开关，保存期间锁定字段；轨道补显式宽度，修复浏览器检查发现的 620px 下开关文字溢出。
- 显示修复：已选项目/智能体不在当前列表时，增加禁用的“已不可用，请重新选择”选项，保留原 ID，不自动改配置，也不再把 ID 显示成名称。后端已有 `QQ did not return an access token.` 错误改为本地语言诊断和核对提示，其他诊断保留原消息；这不代表 QQ 鉴权问题已修复。
- 验证：模型编辑器/弹窗定向 9 项通过；node/web 类型检查、全量 **114 文件 / 867 项**、生产构建通过。`npm run verify:ui` 使用真实 SettingsDialog + 隔离 IPC 演示数据，检查三页三主题 × 1200/620px 无横向溢出、主题按钮持久化、手动代理值提交、QQ 密钥留空不传明文/环境开关保存、异常状态与失效项目标签。18 个常规设置截图及三主题 QQ 异常截图写入 `tmp/ui-check/`，已目检通用/QQ 宽窄浅色及深色异常状态。
- 边界：未连接真实 QQ 账号、未读取或修改用户凭据；界面测试使用演示数据。未提交或推送。

## 2026-10-20：按截图反馈移除通用、模型与 QQ 页的多余外框

- 影响文件：`renderer/components/settings/SettingsDialog.tsx`、`renderer/index.css`，新增 `renderer/lib/settings-page-copy.ts`；扩展 `tests/browser/{ui-fixture,settings-fixture}.tsx` 和 `tests/browser/runner.cjs`。成本中心、长期记忆组件未改动，新增 CSS 仅作用于这三页的专用类。
- 通用页：语言、主题、工作目录改为画布上的设置行，移除单字段白卡及 hover lift；宽布局标签/说明与控件分列，窄内容宽度下改为上下排列，保留输入控件边界。网络设置继续作为独立页面分区，限制长字段的阅读宽度。
- 模型页：移除包住全部连接、模型池的白色外框；页面标题、添加按钮直接位于画布，每条连接保留自身边界，模型池以留白及细线分隔。编辑弹窗及模型获取/保存行为未改动。
- QQ 页：移除整页白框与页级浮起效果；凭据、访问与路由通过标题/留白/细线分组，AppID/AppSecret 和项目/智能体按可用宽度分列。增加 label 与控件的关联，保留启用、密钥留空保留、OpenID、项目权限、保存/连接语义。三页新增文案使用三语字典。
- 验证：已有模型编辑器/弹窗定向 9 项通过；`npm run typecheck`、全量 **114 文件 / 867 项通过**、`npm run build`、`npm run verify:ui` 均通过。浏览器改为额外挂载真实 SettingsDialog，使用隔离演示数据检查三页 × 三主题 × 1200/620px 共 18 个截图状态、无页级/单字段白卡、内容不横向溢出；模型编辑器仍可打开，QQ 修改后的 AppID 与项目 ID 正确传入保存接口。截图位于忽略目录 `tmp/ui-check/settings-*.png`，已目检宽/窄浅色及深色 QQ 页。
- 边界：未接入真实 QQ 账号或修改用户模型连接；浏览器保存检查是模拟 IPC 的界面验证。原有模型池业务区及其历史文案不在本轮去框改动内。未提交或推送。

## 2026-10-20：前端布局、浮层交互、主题与保存反馈整改

- 影响文件：`renderer/App.tsx`、`renderer/stores/use-app-store.ts`、`renderer/components/{ui,chat,settings,sidebar,tasks,terminal}` 下对应组件、`renderer/index.css`；新增 `renderer/lib/{workspace-layout,floating-layer,terminal-theme,shell-copy}.ts`。模型选择同时调整 `storage/config-store.ts`、`ipc/system.ts`、preload 与共享 IPC 契约。新增 `tests/unit/{workspace-layout,workspace-ui-store}.test.ts`、扩充 config-store / dialog portal 回归，以及 `tests/browser/`、`scripts/verify-ui.mjs`、`npm run verify:ui`。
- 布局：统一为对话主列预留 480px，侧栏/终端/便签按同一宽度预算夹取；初次加载窄窗口收起右栏，显式打开时使用抽屉并支持 Escape 和焦点约束，不改持久化的宽度偏好。终端可直接切回任务工作区；便签与终端高度限制在可见窗口内。分隔条支持方向键，拖拽取消/窗口失焦会收尾；工作区标签可横向滚动并通过方向键切换。
- 浮层：Dialog 与 Select 共用按深度排序的层栈，Escape 或外部按下一次只关闭最上层；嵌套标题使用独立 ID。菜单支持方向键/Home/End/Enter/空格、跳过禁用选项、Tab 回到自然顺序，菜单位置按实际高度和窗口边界限制。焦点在布局提交后同步设置，避免隐藏或繁忙窗口中依赖下一帧导致的焦点竞态。Dialog 继续 portal 到 body。
- 主题与排版：共享主要按钮、菜单、焦点框读取主题 token，移除焦点阴影的无限移动动画，保留已认可的设置组 hover 手感。终端订阅三套主题并在切换时保留 IME 隐藏光标状态。xs/sm 调整为实际 12/13px；命令叠层与 textarea 共用字体度量并同步滚动，修正深色主题强制文字颜色导致的双重显示。图片说明改为本条消息的参考资料；主导航、模式、任务标签和主题名称补齐三语。
- 保存与效率：模型连接/模型通过 `config:select-model` 单次 electron-store 写入；保存完成后才更新 UI，失败可重试。自动化/审批/沙箱加载期间或读取失败时禁用编辑，保存期间防止重复操作；保存失败保留原配置并提示重试，沙箱刷新失败与保存失败分开提示。QQ 只在当前设置页可见时轮询，避免请求重叠与离页回写；ChatPanel、TerminalPanel、Settings、任务工作区收窄 store 订阅。
- 验证：定向回归、node/web 类型检查、全量 **114 文件 / 867 项通过**；生产构建、IPC 边界、115 项打包文件模式检查通过。隔离的 Electron 离屏浏览器运行真实共享组件：嵌套 Escape、外部按下只关一层、键盘选项/焦点恢复/Tab 约束、900/1100/1440px 菜单边界、叠层字体度量与三主题透明文字检查均通过，三主题截图已目检，输出到忽略目录 `tmp/ui-check/`。浏览器检查使用临时用户目录，不读取用户模型连接或调用模型。
- 验证边界：浏览器夹具覆盖共享控件与 xterm，不等于真实模型驱动的全应用端到端；完整业务页仍有历史工具类配色和未迁移文案，本轮未重写全部页面。未提交或推送。

## 2026-10-20：运行取消、终端队列、多行脚本与审批异常收尾

- 影响文件：`services/{terminal-service,tool-dispatcher,tool-approval-policy}.ts`、`tools/{index,terminal-tools}.ts`，以及 `tests/unit/{terminal-service,terminal-fallback,terminal-tool-policy,tool-approval-policy,execution-policy}.test.ts`。
- 运行取消：AbortSignal 从 runner 经 dispatcher/ToolContext 传给命令服务。取消运行中的 PTY 命令时先中断、关闭原 shell；fallback 同时结束会话及其正在执行的单次命令进程。排队调用立即返回取消，并在出队时再次检查，不能在前一条命令结束后偷偷执行。用户取消不再写入“重复失败命令”阻止表。
- 队列/时限：调用绑定入队时的具体终端实例，原终端关闭或重建后旧队列拒绝执行；旧进程的迟到输出不再投递到新实例。启动、显式 cwd 切换、正文共享一个超时预算。fallback 输出同步到会话缓冲与界面订阅。
- 多行脚本：Windows 实测直接发送 LF 会被 PSReadLine 当作编辑操作，三行脚本可出现输出行序颠倒。改为 UTF-8/Base64 单行传输、在当前 shell dot-source 原脚本，并在脚本内部采集退出状态；通过随机开始标记从工具结果剥离传输回显。脚本内变量和 cwd 变更继续保留，非零 native 退出码不被 dot-source 重置后的 `$?` 覆盖。
- 审批异常：观察回调、IPC 或 relay 发送抛错时按拒绝收尾；统一清理计时器/挂起登记/展示槽位。回调中若已同步作出决定或取消，不再发送失效卡片。
- 验证：新增 13 项回归（先复现 5 项失败后修复），`npm run typecheck`、全量测试 **112 文件 / 839 项通过**、`npm run build`、IPC 边界与 115 项打包文件模式检查均通过。额外覆盖真实 runner.abort 到 execute_command 的整条信号链、启动/排队/执行/沙箱准备期间取消、旧队列和迟到输出、统一时限、多行传输及审批异常后的下一张卡。
- Windows 实测：实际 node-pty + PowerShell 验证多行按 FIRST/LAST 顺序输出、末行 native 失败返回 7、变量及临时目录变更保留；10 秒命令取消约 168ms 返回，真实 fallback 同类取消约 162ms 返回。
- 剩余边界：Node 24 直接运行原生探针时，node-pty 的独立退出 helper 出现 `AttachConsole failed` 日志，探针断言通过；未修改依赖，也未确认 Electron 内是否出现同款日志。macOS/Linux 原生终端和真实模型审批 UI 仍未实测。Windows 保持既有 policy-only 沙箱，PTY 的 stdout/stderr 仍合流。未提交或推送。

## 2026-10-19：执行策略、终端结果、计划状态与保存可靠性整改

- 范围：修复本轮审查列出的 8 项问题。影响 `agent-engine/{agent-runner,goal-planner,team-orchestrator}.ts`、`ipc/{conversation,task}.ts`、`services/{execution-policy,tool-dispatcher,tool-approval-policy,remote-tool-policy,remote-conversation-executor,symposium-execution-service,terminal-service}.ts`、`services/app-server/server.ts`、`tools/{index,terminal-tools}.ts`、`storage/{active-plan-store,agent-store,atomic-file}.ts`、`renderer/stores/use-app-store.ts`、`package.json` 及相关测试。
- 执行策略：新增 `execution-policy.ts` 统一合并 automation 默认值并组合沙箱/审批策略；聊天、内部任务、Goal、团队、Symposium、App-Server、QQ 均显式传递。Goal/团队子执行器继承父任务审批通道；启用策略但缺审批通道时拒绝需要审批的调用；plan 模式拒绝注册工具中的非只读操作。QQ 保留原有命令白名单及强制写操作审批，并覆盖 spreadsheet/技能等其余受策略约束工具。
- 审批取消：AbortSignal 贯通 runner/dispatcher/审批等待队列；已显示与排队的审批均可独立取消，取消后迟到的允许结果不能执行工具，也不占用下一张卡的槽位。
- 终端：PowerShell prompt 在任何格式化命令之前采集成功状态、native exit code 与新 ErrorRecord；POSIX 完成标记携带真实 `$?`。等待初始 prompt，同会话命令串行，显式 cwd 在原 shell 中先切换且切换失败不执行正文。超时关闭 shell，避免迟到的完成标记污染下一条命令；沙箱作用域变化时重建 shell，界面输出订阅保留。fallback 使用独立的非交互 PowerShell 参数并同样经过沙箱包装，修复 `-Command … -c …` 混用。
- 状态/保存：只有更新为 active 的计划才能暂停同作用域其他 active 计划，旧任务收尾不再暂停新任务；active-plans 改用原子写入。AgentStore 改用异步原子 JSON 写入，对 EPERM/EBUSY/EACCES 最多尝试 5 次，最终失败保留旧文件并清理临时文件。
- 类型：右栏 setter 参数复用状态字段类型，覆盖 project-knowledge；`npm run typecheck` 现在同时检查 node/web 两份配置，避免前端错误被日常检查遗漏。
- 验证：先运行定向回归，再运行 `npm run typecheck`、`npm test -- --reporter=dot`（**112 文件 / 826 项全过，新增 32 项**）、`npm run build`、`npm run verify:ipc-boundary`、`npm run verify:package-files`（115 patterns），全部通过。新增测试覆盖真实 Goal/团队子 runner 的批准/拒绝和沙箱作用域、所有生产构造入口的策略接线、审批取消、终端退出码/分片/排队/cwd/超时/重建订阅、fallback 参数、QQ 审批和文件锁重试。
- Windows 实测：使用实际 node-pty + PowerShell 执行 `cmd /c exit 7`→7、成功命令→0、非终止 Write-Error→1；显式切换到临时目录成功，非法 cwd 阻止后续命令。真实 fallback 成功/原生命令失败/PowerShell 错误分别返回 0/7/1。探针只新建独立终端，未调用模型或修改用户应用配置。
- 边界：Windows 后端仍是既有 policy-only 实现，本次接通策略不等于新增 AppContainer/操作系统级强隔离。PTY 输出仍包含终端格式且 stdout/stderr 合流；没有把它宣称为独立的原始 stdout。macOS/Linux 原生终端与真实模型驱动的整套审批 UI 尚未实测；现有 streamdown 构建提示仍在，但构建成功。未提交或推送。

## 2026-10-16（第一条）：`write_skill_file`——技能落盘不再撞沙箱，计划不再「执行一步就不走」

- 影响文件：`src/main/storage/atomic-file.ts`（新导出 `writeTextAtomic` `:18`，`writeJsonAtomic` 改为在它上面拼 JSON，字节输出与改前相同）、`src/main/services/skill-service.ts`（把 `readSkill` 的校验抽成共用的 `checkSkillMarkdown` `:174`；新 `SkillFileWriteRequest` 与 `writeSkillFile` `:275`；新私有 `splitSkillRelativePath` `:346`、`exists`）、`src/main/tools/skill-tools.ts`（`createSkillTools()` 从返回一个改为返回 `[load_skill, write_skill_file]`）、`src/shared/tool-catalog.ts`（`write_skill_file` 条目，category `Files`、risk `write`；`TOOL_CATALOG_VERSION` 32→33）、`src/main/services/tool-approval-policy.ts`（`write_skill_file` 入 `WORKSPACE_WRITE_TOOLS` `:45`，并在 `buildSummary` `:104` 给出「Write skill file <name>/<file>」+ 目标文件夹一行）、`src/shared/constants.ts`（只给 Coding Assistant 补这个名字，它本来就带 `write_file`/`edit_file`；Code Reviewer / Research Analyst / Team Leader 保持只读，要用就在设置里授权）、`src/renderer/stores/use-chat-store.ts`（`tool_approval_request` 分支 `:770` 去掉 `isStreaming` 守卫）、新 `tests/unit/skill-write.test.ts`（14 项）、`tests/unit/skill-tool.test.ts`（+3 项）、`tests/unit/chat-stream-store.test.ts`（+2 项）、仓库外的 `%APPDATA%\eva\skills\skill-creator\SKILL.md`（写入通道与落盘步骤重写）。
- 动因（他的原话「现在eva的列出计划有点问题，他列出来计划了，但是，执行一步，就不走了」）：直接复现路径是「让 Eva 用 skill-creator 新建一个技能」。两层根因：**①全局技能根 `%APPDATA%\eva\skills` 在 `FileService` 沙箱之外**（`services/file-service.ts:47-77` 只认 workspace + 显式授权目录），任何 `write_file`/`edit_file`/`list_directory` 到那里都是 `Access denied: … is not within an authorized folder`；**②`skill-creator` 正文的落盘步骤恰恰就是叫模型用这两个工具**，于是每条新建技能的请求都在第一步失败，模型把它当成自己的配置问题反复重试或停下来等用户，计划便停在第 1 步。
- 变化：①**没有放宽沙箱**。他选定的修法是「加一个 `write_skill_file` 工具」而不是给 `fileAccessGrants` 合成 `userData/skills`——后者会让 `read_file` 顺着 `..` 摸到 `config.json` 与全部会话文件。新工具走 `skill-service` 自己的 realpath + `isWithinRoot`，作用域**逐字复用扫描器那一套**（同一份根枚举、同一个 `SKILL_NAME_PATTERN`、同一套 frontmatter 校验）。②**写得出的一定扫得到**：`SKILL.md` 在落盘前过 `checkSkillMarkdown`，失败时错误原样带上扫描器的固定文案并前缀 `SKILL.md was not written:`，且一个字节都不写——这条把「写完发现不合法」变成「写之前就知道不合法」。③`file` 参数只能是该技能目录内的相对路径（绝对路径/`~`/盘符/`..` 一律拒），非 `SKILL.md` 的附带文件按 2MB 与「首 8KB 无 NUL」判文本；目录不存在时可创建嵌套 `references/…`，但返回文本会明说「该目录还没有 `SKILL.md`，因此尚未进目录」。④幂等与防误覆盖：同内容直接回 `Skill file unchanged: <绝对路径>`；不同内容且未带 `overwrite` 时报错要求显式确认；`overwrite: true` 才替换。⑤写完 `invalidateSkillCache()`，所以模型紧接着 `load_skill` 回读立刻命中，不必等 60 秒。⑥落盘走 `writeTextAtomic`（临时文件 + uuid + Windows 上 EPERM/EBUSY/EACCES 重试重命名），半份 `SKILL.md` 会被读成一个非法技能。⑦**技能正文改口径**：`skill-creator` 现在写「只能用 `write_skill_file`」，并把 `Access denied` 明确标注成「不是配置问题，别重试」，读目录改用系统提示里的 `--- Available Skills ---` 而非 `list_directory`（后者到全局根必然被拒）。⑧审批归属：`write_skill_file` 归 `workspace-write` 类别，`safe`/`strict` 档会弹卡，且卡片摘要点名到 `probe-skill-write/SKILL.md` 这一级而不是笼统「写文件」。
- 真机抓到的第二个缺陷（**与本轮功能无关但挡住本轮验证，单测全绿也照样错**）：`use-chat-store.ts:770` 的 `tool_approval_request` 分支带着 `if (existingStream && !existingStream.isStreaming) return s`，而带工具的轮次会先把中间那一轮的流收尾（`isStreaming` 已 false）才去 await 点击，于是**审批事件到了渲染层却不出卡**，调用只能等 60 秒自动拒绝——和 10-15 在 `ask_user_request` 上修掉的是同一条守卫、同一个原因。守卫删除，改为无条件收卡；补了会红的复现测「accepts a card that arrives after the calling round settled」。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；全量 `npx vitest run` → **108 文件 / 794 项通过**（上一条 107/775，+1 文件 / +19 项）。`skill-write.test.ts` 在临时根上真造真读（不是桩）：先预置 60 秒缓存证明失效生效、`load_skill` 回读闭环、name 与目录不符时**断言文件不存在**、缺围栏/缺描述/缺正文/描述超 180 各自被拒、大写名与 `nested/dir` 名被拒、`../` 与绝对路径 `file` 被拒且预先埋下的 `secrets.txt` 未被改动、二进制被拒、覆盖需显式 `overwrite`、同内容回 unchanged、写完后 `fs.readdirSync` 严格等于 `['SKILL.md']`（不留 `.tmp`）。
- 真机端到端（**部分完成，最后一环被他的网关限流卡住**）：`npm run dev:debug`（9222 + 5173）起实例、CDP 驱动真实 composer，只新建探针会话不碰他既有会话。跑通的四环：①模型自己改口调 `write_skill_file`，两轮都没退回 `execute_command`；②计划四步里第一步变成「比对 Available Skills 目录，确认无同名冲突」并汇报 `step`（不再是撞墙的第一步）；③`tool_call_start {tool:"write_skill_file"}` 之后紧跟 `tool_approval_request`，事件里 `approval` 字段实测为 `Write skill file probe-skill-write/SKILL.md`（新摘要真的送达渲染层）；④不点则 60 秒后落盘 `tool` 行为 `Error: Approval timed out after 60s. The tool call was denied.`，模型据此汇报「技能文件没有写入」。**未证的一环：点「允许（本次）」→ 文件真出现在 `%APPDATA%\eva\skills\probe-skill-write\SKILL.md`**——需要一条能跑的模型路由，而他批准的那条（同连接换 `claude-sonnet-4-6`）实测也 429：`provider=gemini代出 (provider id 见本机 config.json); type=openai; model=claude-sonnet-4-6; baseUrl=http://<自建网关>:8317/v1; code=rate_limited; status=429; retryable=true`，dev 日志给出 `Individual quota reached … Resets in 143h5m3s`（`retryAfterMs: 515008000`），即整条连接都在冷却，换该连接上的模型无效。按选项里「验完我改回来」的承诺，composer 选择已复原为 `gemini代出 / claude-opus-4-6-thinking`。
- 清理：本轮 4 个探针会话（`1f4025dd…`、`f8755802…`、`ecebf763…`、`f5165433…`）与 10-15 遗留的「探针：ask_user 卡片 2」（`21181cef…`）已从应用内 `conversation.delete` 删除（剩余 286 个会话，逐个复核 id 不在列表）；`%APPDATA%\eva\skills` 下只有 `skill-creator`，未留下探针技能。`tmp/plan-stall/`（CDP 驱动与日志）暂留，等最后一环补验后删。
- 剩余风险：①**「批准 → 落盘」这唯一一环仍是推断**（代码路径 + 单测 + 已证的前四环），必须有能用的模型路由才能补；本轮已随 10-15 两批一并提交为 `3c1d701` 并推送 `origin/develop`，提交信息里写明了这一环未证。②`active-plans.json` 仍用裸 `writeFileSync`（与本轮无关，未顺手改）。③审批卡与 `ask_user` 卡的同一条守卫是**同一类缺陷的两次发现**，其余 live 事件分支未逐个审计是否还残留同款闸门。④`MaxListenersExceededWarning: 11 abort listeners added to [AbortSignal]` 在 dev 日志里复现，属独立泄漏议题。⑤他的网关对 429 的 `retryAfterMs` 是约 6 天，Eva 现在原样遵守，因此「限流后自动重试」在这类供应商上等于不可用；重试/退避策略未动，属独立议题。⑥Wave 2 的「计划形态」（顶部清单一行化 + 右侧便签勾选 + 计划写进可追溯 `.md`）与 #18「`execute_command` 要回真 stdout 而不是终端画面」都还没动手。

## 2026-10-15（第三条）：`ask_user` 工具——把「模型列编号让用户打字」换成转录里点一下即答的选择卡片

- 影响文件：`src/shared/types/conversation.ts`（新 `AskUserOption`/`AskUserRequest`、`ChatStreamEvent.type` 加 `'ask_user_request'`、新 `askUser` 字段）、`src/shared/ipc-channels.ts`（`CHAT_ASK_USER_DECIDE: 'chat:ask-user:decide'`）、`src/shared/ipc-contract.ts`（该通道进可信契约）、`src/shared/tool-catalog.ts`（`ask_user` 条目，category `Integrations`、risk `read`）、新 `src/main/services/ask-user-policy.ts`（挂起注册表 + 每会话单卡队列 + 5 分钟超时 + `resolvePendingAskUser(askId, optionId, conversationId)` + `cancelAllPendingAskUsersForConversation`）、新 `src/main/tools/ask-user-tools.ts`、`src/main/tools/index.ts`（`ToolContext.requestUserChoice`、注册工具）、`src/main/agent-engine/agent-runner.ts`（config 字段、三处 `toolContext` 透传、工具定义按通道存在与否暴露）、`src/main/services/tool-approval-policy.ts`（`ask_user` 归入 `READ_ONLY_TOOLS`，否则 `tool-catalog.test.ts` 的「每个目录 id 都要被分类」护栏会红）、`src/main/services/tool-dispatcher.ts`（`isToolAllowed` 隐式放行组加 `ask_user`）、`src/main/ipc/conversation.ts`（两处 runner 注入、decide handler、新发送与 abort 处一并作废）、`src/preload/index.ts`（`chat.decideAskUser`）、`src/renderer/stores/use-chat-store.ts`（`stream.askUser`、事件分支、`decideAskUser`、abort 清卡）、新 `src/renderer/components/chat/AskUserCard.tsx`、`src/renderer/components/chat/MessageList.tsx`（在审批卡下方挂载）、`tests/unit/ask-user-policy.test.ts`（新 7 项）、`tests/unit/ask-user-tool.test.ts`（新 12 项）、`tests/unit/chat-stream-store.test.ts`（+4 项，13→33 项中新增一组）。
- 动因（他的原话「我想让eva在询问用户的意向或者出选项的时候，可以出一个可以选择选项的卡片式的东西，这样用户去点击就行了，不然这样用户还得一个个输入选项很麻烦」(附截图：Eva 正文里列 1/2/3 加子选项)）：Eva 此前只能用正文模拟选择控件，用户要手打「选第二个」。三个档位由他选定：点完**原地续跑**（不另起一轮）、**一卡一问**（不要确认按钮这多出来的一层）、**桌面 + 专家团 + app-server 三个表面都要**。
- 变化：①**没有新造机制**，整条通道照抄工具审批那一套（主进程挂 Promise → `chat:stream` 推事件 → 渲染层出卡 → `chat:*:decide` invoke 回来 → 唤醒同一个 Promise），因为 `ToolDispatcher.dispatch()` 本来就在 `tool.execute()` 之前 await 过用户点击才落地的 Promise（`tool-dispatcher.ts:136-148`）。②**判定权在模型、不在关键词**：只加工具描述（何时该用/不该用），不做任何「正文里有问号就出卡」的解析。③**能力不是授权**：`ask_user` 不进智能体工具勾选清单也能用（对齐 `manage_personal_preferences` 的既有隐式暴露写法），但**只在有 `requestUserChoice` 通道的运行里暴露**——没人在另一头的运行根本看不到这个工具，看到也点不了。④**无通道即报错**：`execute()` 在无回调时直接抛「请改用正文文字提问」，绝不挂到超时（专家团 worker 未接线前走的就是这条）。⑤卡片零 chrome：问题就是标题，选项就是控件，`detail` 只进 `title`（hover），没有「请选择：」这类可见标签、没有弹层中间层、没有确认按钮——一次点击即答案。因此本卡**没有任何需要进 `ui-copy` 的自造文案**。⑥参数校验在工具内前置并给可执行错误（2-6 项、label ≤40 字、question ≤200 字、label 去重、detail 截到 160 字），不合规时模型自己重试，不出半张卡。⑦跨会话防串：decide 必须带 `conversationId` 且与挂起记录相符；渲染层对**已结束回合**的卡片直接丢弃；`accepted=false`（超时/已被取代）也清卡，不留一张点不动的死卡。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；全量 `npx vitest run` → **107 文件 / 775 项通过**（基线 105/752，+2 文件 / +23 项）。新增覆盖：投递事件形状、跨会话答案被拒、无窗口立即作废（含窗口已关）、单卡队列（第二张必须等第一张释放）、新发送作废两张、5 分钟超时自动作废、工具在无通道时抛错且不调用回调、七类参数不合规、选中/未选中两条回填文案、渲染层四种卡状态。
- 真机端到端（**已做，且只有真机才抓到两个缺陷**）：他原实例已不在运行，用 `npm run dev:debug`（9222 + 5173）起一份新实例，经 CDP 驱动真实模型轮次（新建探针会话，不碰他既有会话）跑通全链路：composer 发送 → 5 秒后 `ask_user` 卡片出现在转录里（问题 + 三个整行选项，零 chrome 与规格一致）→ 点「紫蓬山」→ 卡片即清、**同一轮继续**，落盘 `tool` 行为「用户选择了：紫蓬山」，回合统计「工具 4.18 s · 1 次」（不是 300 秒超时），助手正文「你已经选了**紫蓬山**」；超时分支同样实测：不点则 300.1 s 后回填「用户没有作出选择（等待超时）」并让本轮自己收尾，不会永挂。
- 真机抓到的两个缺陷（**单测全绿也照样错**，已修）：①**dispatcher 的逐智能体白名单把工具拦在执行前**——`agent-runner` 只按通道存在与否暴露定义，但 `tool-dispatcher.ts:87 isToolAllowed()` 仍要求 `agentConfig.tools` 含该名字，模型看到的是工具在列表里、调用后回 `Tool 'ask_user' is not permitted for this agent.`。按 `manage_personal_preferences`/`spreadsheet` 的既有写法把 `ask_user` 加进隐式放行组（提问不是能力授权）。②**渲染层守卫把卡片事件丢了**——`ask_user_request` 分支原带 `if (existingStream && !existingStream.isStreaming) return s`，而带工具的轮次会先把中间那轮的流收尾（`isStreaming` 已 false）再执行工具，于是事件被丢弃、主进程白等 5 分钟。守卫删除，改为无条件收卡（与其余所有 live 事件分支一致）。顺带把作废原因文案改成短语（`等待超时`、`用户改发了新消息`…），因为工具模板本身已是「用户没有作出选择（原因）」，原句子会重复一遍。
- 验证边界：探针会话与 `tmp/askuser-probe/` 属临时工件，收口时删除。Wave 2/3 未开始（见下）。
- 剩余风险：①**Wave 2（app-server/ACP）与 Wave 3（专家团）尚未落地**，任务已建（#13/#14）。ACP 那条有协议硬边界：`session/request_permission` 的 `options` 是写死的 `PERMISSION_OPTIONS`，自定义选项只能进 `_meta`，**不读 `_meta` 的标准客户端只会看到「允许/拒绝」**。专家团那条不是复用：worker 的 `AgentRunner`（`team-orchestrator.ts:903-917`）今天完全没有 `requestToolApproval`，也没有任何用户决策 UI。②挂起态**只在内存**（与审批一致）：应用重载即丢，靠 5 分钟超时兜底。③给每个能回答的运行新增一条工具定义，会**改动发给供应商的 tools 前缀**，各会话 prompt cache 首次命中会失效一次。④卡片与审批卡同处转录下方，两者同时存在时上下叠放（审批在上），未做视觉互斥。⑤超时 5 分钟是工程常量、无偏好档，未做界面倒计时（与审批卡的 60 秒环不同，这里倒计时是噪音）。

## 2026-10-15（第二条）：图片输入改由能力档案判定——删掉两份写死的 OpenAI 模型名白名单

- 影响文件：`src/shared/model-capabilities.ts`（新导出 `supportsImageInput(profile)`，`:67`）、`src/main/ipc/conversation.ts`（`primaryModelSupportsVision(services, agent, provider)` `:264` 改读 `providerRegistry.getModelCapabilities()`；无视觉路由时的拒绝文案本地化 `:296`；调用点 `:866`、`:1332`）、`src/main/agent-engine/agent-runner.ts`（**删除**私有方法 `supportsVisionInput()` 及其模型名正则；`:389` 由 `supportsImageInput(modelCapabilities)` 派生一个 `primarySupportsVision`，原先 5 处调用点（含三处 `ToolContext.supportsVisionInput`、`:858` 浏览器截图注入、`:393` 历史剥图）全部共用这一个布尔）、`tests/unit/model-capabilities.test.ts`（6→10 项）、新 `tests/unit/image-input-gate.test.ts`（3 项源码守测）、新 `tests/unit/agent-runner-image-input.test.ts`（4 项行为实测）、`docs/project-memory/REGRESSION-GUARDS.md`（新增「模型能力判定」节）。
- 动因（他的原话「这样硬编码不好吧，不是应该这个模型可以识别图片就识别吗，而不是根据一份硬编码的文件来判断他能不能识别图片」）：他给 deepseek 连接传图被拒。诊断出两层：**①判据是两份拷贝的 OpenAI 名字白名单**（旧 `conversation.ts:258`、旧 `agent-runner.ts:1822`），要求 `provider.type` 为 openai/anthropic，而他那条连接 `deepseek123` 的 type 是 `deepseek` → 恒 false，与模型能力无关；**②唯一兜底走不通**——`analyzeImagesWithAuthorizedPool` 遍历 `agent.modelPoolIds`，他四个 agent（Coding Assistant / Code Reviewer / Research Analyst / Team Leader）实测全是 `[]` → 候选为空 → 抛旧 `:285` 的英文错，请求在进入模型前中止，转录里也搜不到这句（未落盘）。同仓其实早有单一真源：`providerRegistry.getModelCapabilities()`（`providers/index.ts:117-123`）+ `inferModelCapabilities` 的 `declared?.supportsVision ?? VISION_PATTERN`，`deepseek-v4-flash-vision-exp` 在那份档案里**已经是 true**，只是聊天链路从不读它。
- 一手事实（外部文档取证，非推测）：官方公开模型列表为 `deepseek-v4-flash` / `deepseek-v4-pro` / `deepseek-v4-flash-vision-exp`；OpenRouter 逐款模态表写明 V4 Flash 0731 与 0423 的图像输入为**否**，`deepseek-v4-flash-vision-exp` 为**是**（2026-08-21 发布、标实验性、每张图最多按 384 输入 token 计费、文本能力与 V4-Flash 持平）；原生多模态的是 2026-09-10 发布的 V4.1 Flash。所以他「flash 能看图」的印象来自网页版（V4.1 Flash），Eva 里配的 id 是纯文本 checkpoint；而他这条连接的模型列表里本就列着 `deepseek-v4-flash-vision-exp`。
- 变化：①两处 predicate 合并成一个 `supportsImageInput(profile)`——**声明/探测值优先，模型名只作预填**；`anthropic` 家族仍直接为真（`VISION_PATTERN` 认不出他在用的 `claude-opus-4-6-thinking`，不给豁免会打断 Claude 连接）。②聊天发图与浏览器截图现在都从 `getModelCapabilities(provider.id, model)` 取答案，物理上不可能再给出相反结论。③行为差异：`deepseek-v4-flash-vision-exp` 现在把 `image_url` 部件直接发给主模型（传输层 `base-provider.ts:69-78` 早已支持，无需改动）；`deepseek-v4-flash` 仍判 false（正确）并继续走视觉池代看。④拒绝文案改中文并只写真实可操作路径（挂含 Vision/Image 路由的池 / 换支持图片的主模型）——**没提**「在设置里标为支持图片」，因为那个 UI 还不存在。**未做（他点头的是第一步）**：把 `PROVIDER_PROBE_CAPABILITIES` 扩一个视觉维度（带一枚小 PNG 真发一次，被拒即记 unsupported）、设置里三态「图片输入」下拉。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 `TaskWorkspacePanel.tsx(413,43)`；全量 `npx vitest run` → **105 文件 / 752 项通过**（本条改动前为 104/748，+1 文件 / +4 项；技能批次为 103/741）。新 runner 行为测用假 provider 真跑完一轮 `run()` 并检查 `provider.chat` 的入参：`deepseek-v4-flash-vision-exp` 的 `dataUrl` **出现在** `messages[].images[]`、`deepseek-v4-flash` 被剥掉、custom 网关在 `declared.supportsVision=true` 档案下收图（同一 model id 无档案时仍剥掉）、`anthropic/claude-opus-4-6-thinking` 免声明收图。前三条在改前都会失败（旧 predicate 只认 openai 家族名字且从不读声明档案），第四条是回归护栏。守测另断言 `conversation.ts`/`agent-runner.ts` 源码内不再出现 `gpt-4o` 字样与 `this.supportsVisionInput(`。
- 验证边界（**两条都没做到**）：其一，未对 `api.deepseek.com` 实测「这条路由真收 `image_url`」——需要他的 key，而 `%APPDATA%\eva\credentials.json` 是 Electron safeStorage 密文，**脱离他的应用进程解不开**：同版本 electron 33.4.11、`app.setName('eva')`、独立 `--user-data-dir` 三种组合各试一次，`decryptString` 均报 `Error while decrypting the ciphertext provided to safeStorage.decryptString`（`isEncryptionAvailable()` 为 true，说明不是加密不可用）。探针留在 `tmp/vision-probe/`（含隔离 userdata，未删，待授权复跑或改由应用内通道实测），`src/` 不受它影响。其二，未在运行中的应用里目检：`out/main/index.js` 对新判据 0 指纹、9222 未监听，重启他的实例属破坏动作未擅自执行。所以「换 vision-exp 后 Eva 真能看图」目前只有代码路径 + 外部文档支撑。
- 剩余风险：①**「网关收下但忽略图片」这一半证明不了**——探针只能证明「被拒 = 确定不支持」，未拒是弱信号；本次没有声明 UI，`VISION_PATTERN` 仍是唯一推断源，名字里不含 `vision|vl` 的真视觉模型（如 V4.1 Flash 的临时 id）依旧判 false 走池子。②`supportsImageInput` 的 anthropic 豁免按 provider 家族而非模型，若日后接入仅文本的 anthropic 兼容路由会误放行。③判据统一只覆盖桌面 `chat.send` 与 `AgentRunner`；app-server/ACP、Goal、Symposium、专家团各自构建轮次，其图片路径未逐一复验（`team-orchestrator.ts:434` 只用到 `supportsTools`）。④他四个 agent 的 `modelPoolIds` 仍为空：纯文本主模型带图会被拒（文案已本地化），挂池要他自己动手，本次未代改配置。⑤`tmp/vision-probe/` 属临时工件，收口后应删除。

## 2026-10-15（第一条）：输入框 `/` 面板列出已安装技能，选中后正文只注入本轮 runner 副本

- 影响文件：`src/shared/ipc-channels.ts`（新通道 `SKILL_INVENTORY_FOR_CONVERSATION: 'skill:inventory-for-conversation'`）、`src/shared/types/conversation.ts`（`ChatMessage.attachedSkillName?`）、`src/main/services/skill-service.ts`（新导出 `buildSelectedSkillContext`）、`src/main/ipc/skill.ts`（按 conversationId 列清单并过滤 enabled）、`src/main/ipc/conversation.ts`（`conversationWorkspacePath` 改为 export；`CHAT_SEND` payload 加 `skillName?`；正文注入 `runnerMessage`）、`src/preload/index.ts`（`skills.listForConversation`、`chat.send` 第 8 参）、`src/renderer/lib/chat-commands.ts`（触发正则放宽到 `[a-z0-9._-]`；新 `SlashPopoverItem` + `buildSlashPopoverItems`）、`src/renderer/lib/ui-copy.ts`（composer 三语新增 `slashCommandGroup/slashSkillGroup/slashFooter/skillChip/skillChipHint`，面板原裸中文字面量入档）、`src/renderer/stores/use-chat-store.ts`（`attachedSkill` 草稿态：换会话清、发送同批清）、`src/renderer/components/chat/InputBar.tsx`（面板两组共用一个 `activeCommandIndex`、技能 chip、空输入 Backspace 清 chip）、`src/renderer/components/chat/MessageBubble.tsx`（用户气泡徽标「本次选用技能 X」）、`tests/unit/chat-commands.test.ts`（1→6 项）、`tests/unit/chat-stream-store.test.ts`（`chat.send` 断言补第 8 参 + 新增 1 项）、新 `tests/unit/skill-turn-injection.test.ts`（8 项）、`docs/project-memory/REGRESSION-GUARDS.md`。
- 动因（他的原话「那个skill技能，我要求可以按住/可以加载出来已经安装的skill，然后配上提示词，可以使用这个技能」）：技能此前只有「模型自己在常驻目录里命中 → 自己调 `load_skill`」一条被动路径，用户没有手动点用的入口（`SkillPanel` 只能开关与重扫）。三个产品决定由他选定：主进程直接注入本轮提示、只作用于下一条消息、同一个 `/` 面板分两组。
- 变化：①**取正文复用 `loadSkill`**，只加一层框式（`--- Skill selected by the user: <name> … --- / --- End skill ---`，仿 `document-attachment-service.ts:100` 既有约定），不出现第二份正文来源，`load_skill` 本身一字未改，模型自选与用户点选并存。②**正文只进本轮 `runnerMessage.attachmentContext`**（`conversation.ts:1325`），落盘行 `:875` 只带名字；与既有 `imageContext` 分叉同处一缝，因此「只作用一条」是结构保证而非约定，不依赖 `PRIOR_ATTACHMENT_CONTEXT_MAX_CHARS` 压缩路径。③**不动 `systemPromptSuffix` 与目录构建**，供应商 prompt cache 前缀照旧逐字稳定。④按会话取清单：工作区路径只有主进程能解析（渲染层没有 workspaces 列表），故新增按 `conversationId` 的通道而不拓宽 `SKILL_LIST`（后者收渲染层裸 `workspacePath`，`SkillPanel.tsx` 依赖其现有契约），enabled 过滤留在主进程，composer 无从列出被禁技能。⑤取不到技能（未知名/已被关掉）→ 回 `error` 事件并中止本轮发送，不静默降级成「没带技能也发出去」。⑥选中技能**不写 `inputText`**：紫色高亮叠层从 `inputText` 推导，写进去会让 `/技能名` 漏进消息正文，故改走 store 草稿态 + 输入框上方 chip。⑦与需求命令互斥：`/requirement|/requirement-modeling|/spec|/dsl|/coding`、Symposium、专家团这些路径都不经 `chat.send`，各自清掉 chip，不半生效。⑧`REGRESSION-GUARDS.md` 原「正文只能通过 `load_skill` 进工具结果」补出显式例外条款（它给出的理由是「别让**所有技能**无条件占预算」，用户显式选中的单个技能仅注入本轮且不落盘，不违反该理由），并新增不变量「正文只进 `runnerMessage`，`convStore.addMessage` 的 payload 永不含正文」。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；全量 `npx vitest run` → **103 文件 / 741 项通过**（基线 102/727，+1 文件 / +14 项：skill-turn-injection 8、chat-commands 由 1 扩到 6、chat-stream-store +1）。`buildSelectedSkillContext` 在临时目录真造 `SKILL.md` 跑实：框式首尾、`--- Instructions ---` 之后的正文、未知名 / 已关掉 / 空名字三类抛错均实测通过（不是桩）。`npx electron-vite build --outDir tmp/build-check` 确认三条指纹进产物（`skill:inventory-for-conversation`、`Skill selected by the user`、preload `listForConversation` 各命中 1 次），临时产物目录用后即删。渲染层经 dev server 取证：`curl --noproxy '*' 5173/components/chat/InputBar.tsx` 含新符号 `popoverItems` 11 次。
- 真机端到端（**已补做**，10-16 用 `npm run dev:debug` 起新实例经 CDP 驱动真实界面，不碰他既有会话）：`/` 面板两组同时出现（对话命令在前、`/skill-creator` 在「技能」组带一行描述）→ 输入 `/skill-crea` 过滤后 Enter 选中 → 输入框上方出 chip「技能 skill-creator / 仅本条消息」，且 **`/skill-crea` 没有漏进输入框**（发送后 `textarea` 为空）→ 发送后落盘行 `content` 只有正文、`attachedSkillName === 'skill-creator'`，用户气泡徽标「本次选用技能 skill-creator」在 `chat-user-message` 内渲染，chip 随发送清掉 → **紧接着的第二条 `attachedSkillName` 为空**，「只作用一条」是实测结论而非推断。方向键循环选择也实测过（连按 12 次 ArrowDown 会绕回命令组并让 Enter 落 `/coding `，属预期：面板是一个共用 `activeCommandIndex` 的列表）。
- 验证边界（技能批次当时的「未做真机」已由上一条补上）：探针会话与 `tmp/` 探针脚本属临时工件，收口时删除；`tmp/vision-probe/` 仍在等授权复跑。
- 剩余风险：①v1 只覆盖桌面 `chat.send`；专家团、app-server/ACP `turn/start`、Goal、Symposium 各自构建轮次，不带这条注入（选中后被清掉而非半生效）。②40k 字符正文会挤掉本轮历史预算（`context.ts` 的 `rawHistoryBudget` 按 token 扣减），面板与 chip 只显示描述不显示长度。③新装技能最多 60 秒后才出现在面板（`CACHE_TTL_MS`，按护栏不上 `fs.watch`），设置页「重新扫描」是手动兜底。④`regenerateFromMessage`（重新生成）重放的是落盘提示词，**不重带**原轮选用的技能（正文未落盘、描述也无法由名字复原），重试轮与原始轮因此可能不同；未处理，属独立议题。⑤技能与 `/` 命令重名时列两行（命令在前），按索引选中不含糊，但视觉上是两行同名。

## 2026-10-14（同日第八条）：SearXNG 原生 Windows 版装进 D:\Eva\searxng-src——甩掉 Docker，宿主进程经 Clash 直连搜索引擎

- 影响文件：无 Eva 仓库代码改动。新增独立安装 `D:\Eva\searxng-src`（searxng 上游浅克隆 + `.venv` + `settings.eva.yml` + `start-eva-searxng.bat`）与本文档；旧 Docker 版 `D:\Eva\searxng`（compose + settings.yml）原样未动。
- 动因（他的原话「必须要带 docker 容器吗，这样联网好麻烦，这个 searXNG 没有源码版本吗」）：SearXNG 本体是纯 Python/Flask 应用，Docker 只是打包；原生进程在宿主机上能**直达** Clash `127.0.0.1:7890`（正是同日第七条②里容器做不到的事），从根上绕开容器出口问题，且不再依赖 Docker Desktop。
- 变化（全部落在 `D:\Eva\searxng-src` 内）：
  - Windows 移植坑（全踩过）：①上游有 4 个 `*.conf:socket`/`*.ini:socket` 文件名含冒号、NTFS 非法，克隆检出失败 → sparse-checkout `/*` + `!/utils/templates/`（Git Bash 会改写 `!` 模式，须 `MSYS_NO_PATHCONV=1` 前缀）+ `core.protectNTFS=false`（已持久化在该克隆 config）。②pip 走 Clash 代理实测挂死（10 分钟 0 包）→ 改 TUNA 镜像直连，31 包全齐（lxml/pyyaml/curl_cffi 均有 cp312 Windows wheel）；补装 `tzdata`（Windows 无系统时区库，缺它时区相关引擎注册失败）。③唯一代码移植点：`searx/valkeydb.py` 顶层 `import pwd`（POSIX-only）→ try/except 双分支，**克隆内本地提交 `28381ce`，未推送**。
  - `settings.eva.yml`：以他 Docker 版 settings.yml 为底（`use_default_settings: true`、secret_key 同源），增 `bind_address: 127.0.0.1` + `outgoing.proxies: all://: [http://127.0.0.1:7890]`（引擎出口走 Clash，**无需 Allow LAN**）。
  - 启动器 `start-eva-searxng.bat`：设 `SEARXNG_SETTINGS_PATH` 后 `.venv\Scripts\python.exe -m searx.webapp`，失败 pause。`.venv`/settings/脚本经 `.git/info/exclude` 排除，克隆 `git status` 干净。
- 验证（本机实测）：启动约 1s、`/config` 261 个引擎（含 bilibili，tzdata 修复后注册成功）；EN「openai」与「electron ai assistant」各 20 条结果（后者 1.57s）；ZH「本周AI新闻」29 条（google cse 20 + duckduckgo 9，中文 `content` 正常）；此前直连全灭的 google/brave/ddg 现均连接级可达（ddg 偶发 CAPTCHA、brave 偶发限流，共享出口 IP 属性）→ Clash 出口打通实证。`netstat` 确认仅监听 127.0.0.1:8080（PID 27788）。Eva 插件协议（`GET /search?q&format=json` + `data.results[]`）与原生实例逐字匹配 = **drop-in**：端点不变，他正在跑的 Eva 立即可用、无需重启。
- 验证边界：`ahmia`/`torch` 报 can't register engine 是上游设计（onions 类引擎无 Tor 时主动排除，`searx/engines/__init__.py:260`），非故障；CurlCffiWarning（Proactor 事件循环回退 selector 线程）为装饰性警告，实测不影响搜索。
- 剩余风险：①**端口互斥**：原生实例与 Docker 容器共用 127.0.0.1:8080，不可同时运行（原生优先；Docker 版文件保留但不应再启）。②未设自启——按他的要求先试用再定（候选：启动文件夹快捷方式 / 任务计划程序）。③`src/main/tools/web-tools.ts:317` 的报错文案仍写「only works while its container runs…start Docker Desktop」，对原生形态已过时，未改（属 Eva 代码改动，独立议题）。④同日第七条遗留不变：他 17:03 起的 dev 实例重启后 DDG 兜底才生效（本次原生 searxng 不依赖重启）。

## 2026-10-14（同日第七条）：联网不可用三层根因——Docker 依赖主源 + 容器出口到不了宿主代理 + 兜底链薄弱；给 plugins.json 加装 DDG 兜底（零代码改动）

- 影响文件：无代码改动。仅用户配置 `%APPDATA%\eva\plugins.json`（经 `PluginStore` 真实代码路径安装 `duckduckgo-search`，装而不启用）与 `docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题（他报「虽然有联网的权限，但现在联网的功能很不好用」）：①他唯一启用的搜索源是 SearXNG，依赖 Docker Desktop 常驻（其设置 `AutoStart=false`、当时未运行）→ `web_search` 全部 `ERR_CONNECTION_REFUSED`（会话记录：一轮四次调用全灭）；②即使容器在跑，**容器直连出口到不了境外引擎**——本机直连矩阵 curl 实测：google 超时 / html.duckduckgo 拒绝 / brave 超时 / startpage 超时，仅 Bing 可达（302→200），正是他见过的「brave(超时), duckduckgo(超时), google cse(超时)」。宿主侧本可出网（WinINET 系统代理 `127.0.0.1:7890`，Eva `network.mode=system` 自动跟随，Electron `resolveProxy` 实证 `PROXY 127.0.0.1:7890`），但 Clash 只监听回环（netstat 全部 127.0.0.1↔127.0.0.1；WSL 自己也告警「NAT 模式不支持 localhost 代理」）→ 容器/WSL 都到不了它；③兜底链薄弱：原本只有 bing-rss，而 Bing 端点在本机返回**降级内容**——RSS 与 HTML 都正确回声查询（标题「必应：本周AI新闻」/查询框=本周AI新闻）但 RSS 10 条全是小红书登录页、HTML 7 条全是 51cg 垃圾页；EN 查询「AI news this week」的 RSS 10 条被相关性过滤全灭（0 保留）→ 终态 `[SEARCH_UNAVAILABLE]`，与其日志逐字一致。
- 变化（配置层，未改代码）：esbuild bundle + Electron 探针在**克隆副本**上先复现（chain=[SearXNG, Bing RSS(last resort)] → 复现同一 SEARCH_UNAVAILABLE）再验证修复。用 `PluginStore.installMarketplace('duckduckgo-search')` 安装后 `setEnabled(false)`，并恢复 searxng 的 enabled（**坑：installMarketplace 对新插件默认 `enabled=true`，会触发互斥把 searxng 顶成 disabled；必须先记原状态、装完把主源恢复启用**）。最终 `plugins.json` = searxng 启用 + DDG 装而不启用（作 lastResort 兜底）+ bing-rss 兜底。验证链 `["SearXNG Search", "DuckDuckGo Search (last resort)", "Bing RSS Search (last resort)"]`：EN「AI news this week」4.5s、zh「本周AI新闻」4.2s 均经 DDG 返回真实结果（AI Weekly / ai-bot.cn 每日AI资讯等，EN 与 zh 各 3 条抽样全相关）；DDG 直探 8 条、bing-rss 直探经代理「无可解析结果」、`read_web_page` 复验正常（news.ycombinator.com）。Docker 关着也能搜 = 修复目标达成。
- 验证边界：bing-web 经代理直探回报 8 条但内容质量不可信（直连抓取为 51cg 垃圾页）——**未**纳入兜底链；探针后确认进程表仅剩他本人的 dev 实例（17:03 起 `npm run dev`、真实用户数据、非我启动），我的探针进程全部退出；探针目录 `~/.qoder-cn/tmp/eva-web-probe` 用后即删（含 plugins.json 备份——修复已 clone 复验，删除无碍）。
- 剩余风险：①17:03 起运行的 dev 实例内存里仍是旧插件列表，**重启后 DDG 兜底才生效**；重启前在它的设置里动插件开关会把旧列表写回、覆盖本次修复。②SearXNG 主源的根治（容器出口走代理：`outgoing.proxies: all://: [http://<host-gateway>:7890]`）需启动 Docker Desktop 后实测容器到回环代理的可达性（大概率要先在 Clash 开 Allow LAN），**未做**；当前形态下 Docker 运行后 searxng 若引擎仍全挂，会先失败再兜底 DDG（每次多一次秒级失败 + 降级提示），属预期。③相关性过滤对短查询（如「本周AI新闻」：无 ≥4 字中文片段、无 ≥3 字符拉丁词）是 no-op，垃圾结果原样通过——bing 系端点垃圾的另一半原因；未改，独立议题。

## 2026-10-14（同日第六条）：滚动容器把焦点辉光裁成白边——给模型连接表单做 1.5rem 出血

- 影响文件：`src/renderer/index.css`（`.settings-dialog__provider-editor-form` 增 `padding-inline: 1.5rem; margin-inline: -1.5rem`）、`tests/unit/settings-provider-editor.test.ts`（新增第 7 条守卫）、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：他对着「Add model connection」弹窗在 5 个字段（Connection name / Provider type / API Key / Base URL / Supplier pricing group）上画红箭头发来截图：「我点击这些的时候，左边感觉有白色的东西在挡住阴影一样，有很强的割裂感」。机制：同日第五条把 `-form` 固定为 `overflow-y: auto` 的滚动容器（`overflow-x` 随计算值变 auto），而 `overflow` 非 visible 的容器在自身 **padding box** 处裁剪全部后代阴影；字段又满宽贴着这个裁剪边，`eva-focus-float` 的 ±14px 横向扫描投影（模糊 15 减扩散 5，视觉触及 ≈24px）向左的一摆被整块裁掉。像素取证（真机 CDP + 动画冻结，见下）：冻在 −14px 相位时，字段左侧 css −1..−21 全部是纯白 255,255,255，而右侧同帧有 197→228 的渐变——同一帧左右不对称，正是他读到的「白色的东西挡着阴影」。
- 变化：只改一处——`.settings-dialog__provider-editor-form` 加 `padding-inline: 1.5rem; margin-inline: -1.5rem`（1.5rem 恰为弹窗外层自己的 p-6；14px 根字号下 = 21px）。滚动容器的裁剪区从字段边缘外扩到弹窗内边距边，辉光落进这块「出血区」不再被裁；负外边距把整块内容拉回原位，字段位置逐像素不变。JSX 与其它 CSS 一字未动（`> * { flex: 0 0 auto }`、`--models`/`__model-options` 的 `flex` 与 `max-height: 220px`、空态框无 `flex` 均原样保留）。守卫：`settings-provider-editor.test.ts` 断言两条声明在同一条规则块内成对出现。
- 验证：**真机 CDP 取证**（他本人的实例已退出；我另起 `npm run dev:debug`，vite 5173 + CDP 9222，窗口 1400×816，Windows DPI 125% → PNG 像素 = css × 1.25；取证后按精确 PID 清理）。方法：真实 `Input.dispatchMouseEvent` 点击字段→焦点态后用 `getAnimations()` 全部 `pause()` 并把 `currentTime` 钉在 0/1500（分别对应 −14px / +14px 相位，computed boxShadow 逐字核对），再截屏做逐列像素扫描。①修复前（利用 HMR 前后对照）：两侧相位下左侧 −1..−21 均纯白；右侧 +1..+13 有渐变 197→228。②修复后：左侧 −1..−20 恢复渐变 194,196,201 → 250,250,251（与右侧镜像对称），右侧 +1..+24 渐变 197→254。③几何不变量（修复后复测）：首个字段 `x=399.8000183105469 / w=359.5625` 与修复前**四位小数级一致**；编辑器 644×595.325、夹取态（他保存的白菜ai，8 模型）784/46/220 全部不变；表单 `clientWidth/scrollWidth` 595→637 同增无横向溢出。④副作用量化：表单滚动条原骑在滚动口末端边缘（≈994.8..1000.2 css），出血后外移到弹窗内边距边（≈1016..1021 css）；模型列表自带滚动条不动（989..994.8）；两条滚动条均 5.4px 宽、拇指色 (212,212,216)。窄测 `settings-provider-editor` 7/7 通过；全量 `npm run test` → **102 文件 / 727 项通过**（+1 = 新守卫）；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）。探针只读打开了他两个已存连接（未点 Save，未写 config.json）。
- 剩余风险：①滚动条外移 21px 是本修法的固有代价，唯一目检过他截图里的人是我（探针帧），他若觉得滚动条贴弹窗边不顺眼，替代做法是改给字段加水平内边距（会破坏满宽对齐，未采用）。②探针观察到编辑器面板会在一两分钟内自行关闭（≥3 次，期间 vite 日志只有 1 条 HMR，与本次 CSS 改动无关，疑为既有行为），取证脚本全部做了重开兜底；未归因、未深究。③`Page.captureScreenshot` 在窗口最小化（`document.visibilityState === 'hidden'`）时永久挂起——截屏前必须先查可见性并 `Page.bringToFront`，这条是探针方法论教训。④窗口 DPI 125%，截图坐标换算必须 ×1.25，勿按 100% 读。⑤本轮只修「被裁白边」，`eva-focus-float` 的辉光本身形态（±14px 扫描）未动。

## 2026-10-14（同日第五条）：弹窗改回「随内容伸缩、只设上限」——空态收成一条 48px 虚线框

- 影响文件：`src/renderer/index.css`（`:2774-2787` 框、`:2801` 注释、`:2829-2832` 空态框）、`tests/unit/settings-provider-editor.test.ts`、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：同日第四条把弹窗框钉死 `height: min(56rem, calc(100vh - 2rem))`、空态虚线框 `flex: 1 1 auto` 撑满槽位，他发来截图：「你这个现在占太多地方了呀，模型多了你可以对吧进行扩大，但是没用模型，你这样设置这么大的地方干什么」。固定框消掉了旧白洞却制造了空位——两次读数（旧「可视性也不好」的白洞、新「占太多地方」的 237px 大框）指向同一个答案：框要高随内容、只在上限处夹住。
- 变化：①`.settings-dialog__provider-editor` 的 `height: min(56rem, calc(100vh - 2rem))` 改为 **`max-height: min(56rem, calc(100vh - 2rem))`**（注释同步改写）：空态框高 = 内容高，列表把框撑到 784px 上限后超出的部分由表单区自己滚。②空态虚线框删掉 `flex: 1 1 auto`，恢复自然高（只剩 `min-height: 48px; background: #fafbfc`，与 HEAD 一致）。其余一字未动：`> * { flex: 0 0 auto }`、`-form` 的滚动三件套、`--models`/`__model-picker`/`__model-options` 的 `flex: 1 1 auto` 与 `max-height: 220px`（夹取态下它们是形状的一部分，逐字节保留）。JSX 未动。
- 验证：窄测 3 文件 13 项通过。**真机 CDP 取证**（他本人的实例已退出；我另起 `npm run dev:debug`，vite 5173 + CDP 9222，窗口 1400×816；取证后按精确 PID 清理、探针目录已删）：①空态（Add connection）弹窗 **595px**（y=110 居中，computed height 595.325px vs max-height 784px）、虚线框 **48px**、框到操作行间隙 **4px**、表单滚动 0、portal 父级仍为 body，截图目检无白洞；②短列表（他保存的 deepseek123，3 模型）弹窗 **726px** 随内容张开、options 116px、表单滚动 0；③长列表（他保存的白菜ai，8 模型）弹窗 **784px** 顶到上限、options 220px、表单滚 46px（截图：5 行可见 + 细滚动条，页头与操作行在位）。curl `5173/index.css?direct` 证明运行中的产物即为新规则（框内只有 `max-height`、空态框无 `flex`）。全量 `npm run test` → **102 文件 / 726 项通过**（基线 102/725，+1 = 布局守卫测试由 3 条拆成 4 条）；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）。探针只读打开了他两个已存连接（未点 Save，未写 config.json）；我的实例启动期标题生成扫描可能再跑过一轮（影响：仅日志）。
- 剩余风险：①高度仍会随离散事件变——「Fetch Models」成功/失败会改变内容高（这正是他要的「模型多了可以扩大」）；打字不改高度（同日第三条已保证列表不被清）。②空态下抓取失败时 `modelsMessage` 让 48px 虚线框按文案行数自然涨高，属内容驱动的一部分，未单独封顶。③上限 784px（56rem，14px 根字号）；矮窗口（视口 <~650px）时空态也可能触发上限转入表单内滚，属回退路径，未单独目检。④空态现在是 595px，他若判「太窄/还可以更紧凑」，可调的是 `.settings-dialog__provider-editor` 的内容本身（如字段间距），不应再回到固定框。⑤我给探针留的首个疑点：他不运行实例时我起的实例在启动序中 `button[title="Settings"]` 一度查不到（首帧未挂载），不属产品问题、未深究。

## 2026-10-14（同日第四条）：弹窗遮罩被 transform 劫持（portal 到 body）+ 模型区吸收富余高度

- 影响文件：`src/renderer/components/ui/Dialog.tsx`、`src/renderer/index.css:2640-2830`（`-form` / `--models` / `__model-picker` / `__model-options` / `__models-empty`），测试 `tests/unit/settings-provider-editor.test.ts`（更新）、新增 `tests/unit/ui-dialog-portal.test.ts`，`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：他发来两张同日 15:54 的截图：「选择模型添加的时候来回闪烁，一会变成那样，一会变成这样，而且可视性也不好」。Pillow 像素比对：两张弹窗几何逐像素一致（白框 ~802px 宽），唯一差别是页面明暗——一张背景 ≈ (245,248,255) 未压暗、另一张 ≈ (156–172) 已压暗。定位：`ui/Dialog.tsx` 内联渲染（无 portal），模型连接弹窗住在 `.eva-lift` 卡片里（`SettingsDialog.tsx:804` 的卡片一直包到 `:1051`），`:root .settings-page .eva-lift:hover { transform: translateY(-2px) }` 让卡片成为 `fixed inset-0` 包装层与 `bg-black/30` 遮罩的 containing block → 遮罩被约束回卡片盒子、绘在不透明白框之下（所以那两个外观分别是「没压暗」与「压暗」），光标进出卡片触发 180ms transform 过渡 → 来回切换。第二个「可视性」来源：固定框 `min(56rem, 100vh−2rem)` 下空态虚线框只有 48px，框与操作行之间留 100–240px 纯白。
- 变化：①`ui/Dialog.tsx` 改为 `createPortal(…, document.body)`（先例 `ui/Select.tsx:121`）。全仓 6 个消费组件（AgentManagerDialog / AgentTokenEstimatePanel / ConversationList / SpecSelector / SettingsDialog / ReferenceImagePreview）都只依赖标准零件（`DialogHeader/Title/Description/Close`）；`.settings-page` 类在弹窗自己的子树内（`SettingsDialog.tsx:611`），`:root` 主题变量不随 DOM 移动，`ui/Select` 菜单与 Toast 的 `z-[100]` 本就高于弹窗 `z-50`。②`index.css`：`-form` 由 grid 改 flex 列（`> * { flex: 0 0 auto }`，去掉 `align-content: start`），`--models` 字段（`flex: 1 1 auto`）与 `__model-picker` 成为唯一生长链，空态虚线框 `flex: 1 1 auto` 撑满槽位；`__model-options` 保留 `max-height: 220px`（它同时是收缩下限）并新增 `flex: 1 1 auto; align-content: start`。JSX 未动。
- 验证：无头 Chrome 干净几何取证（`--headless=new --no-proxy-server --window-size=…`，页面加载**运行中 vite 服务的真实编译产物** `http://127.0.0.1:5173/index.css?direct` + 逐类复刻的弹窗 DOM，3 档视口 × 3 个状态）：空态空洞 100px → 4px（只剩 actions 的 `margin-top`），虚线框 48 → 144px（视口 720）/ 236px（视口 1054，帧满高 784），表单滚动恒 0；列表态（30 模型）与改前逐字段一致（表单滚动 139、options 220、5 行可见、无溢出）；矮视口 556 退回表单滚动。候选迭代中还实测掉两条错误路线：`max-height: none` → 30 行把 models 块撑到 1340px、表单滚动 1061px（内部滚动消失）；包裹层 `min-height: 0` → 列表溢出操作行后 41px、只露 3 行。窄测 4 文件 18 项通过；全量 `npm run test` → **102 文件 / 725 项通过**；`npm run typecheck` exit 0，`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；curl 证明 5173 现服务的 `index.css` 含新规则、`/components/ui/Dialog.tsx` 模块含 `createPortal` 与 `document.body`。探针 harness 放在 `~/.qoder-cn/tmp/eva-dialog-harness/`，取证后即删；未触碰他运行中的实例。**同日补真机 CDP 取证**（探针目录 `eva-dialog-probe/`，用后即删）：他的实例仍在跑时另起 `npm run dev:debug`（vite 5174 + CDP 9222，未动 5173）驱动真实 UI 打开空态编辑器（Settings → 模型 → Add connection，视口 1400×816）——遮罩 `parentElement === body`、矩形恒为全视口 (0,0,1400,816)、`bg-black/30` 恒 0.3；鼠标在卡片内 4 个点位与卡片外来回移动，遮罩矩形逐像素不变、卡片 `transform` 恒 `none`、弹窗 (378,16) 钉住，原「压暗/未压暗」两态与位移都不再出现；空态虚线框 237px、距操作行仅 4px、表单滚动 0，弹窗高 784px = 56rem 上限；截取模型区的截图目检无白洞。随后按精确 PID 清理自己的进程，5174/9222 均已关闭（未触碰 5173）。
- 剩余风险：①静态复刻的几何已由同日真机 CDP 取证补上（真实 Electron + 本仓源码 + 真实鼠标事件，见验证段）：原「没有在真实应用里目检」的缺口已闭合；剩余边界只剩「不是他本人窗口里的实鼠标目检」与双实例共用 userData 的问题（见⑥）；②复刻里弹窗宽度恒为 736px（`min(100%, 46rem)`），他的两张截图尺寸不同（1580×928 / 1694×992）说明经过缩放，绝对尺寸未从截图反推；③根字号是 14px（`html, body, #root { font-size: 14px }`），`56rem` = 784px——同日第三条按 16px 常识写的「896px」有误，以本条为准；④列表态在矮窗口仍要滚动表单（139px @视口720），属既有行为、本轮未动；⑤空态虚线框在满高窗口会撑到 237px（真机实测），若他判「太大了」可改为封顶 + 文案或留白，等他一句话。⑥真机取证与他的运行中实例共存、共用 `%APPDATA%\eva`：调试实例启动时按既有机制对缺标题的历史会话做了一轮标题生成重试（16:17:16–48 共 6 条 `conversation.title.generation_failed`，全部格式失败、未改名），这是应用原本的启动行为；**取证期间他的实例退出了**（无崩溃转储，疑正常退出，未归因到本次取证）——以后再起双实例取证先向他确认实例状态，收尾只按精确 PID 清理。

## 2026-10-14（同日第三条）：模型连接弹窗根治「敲键盘清列表」，并按黄金比例重排

- 影响文件：`src/renderer/lib/provider-profile.ts`（新增 `computeModelStamp`）、`src/renderer/components/settings/SettingsDialog.tsx`（`:97-117` 状态、`:164-176` 重置与过时判定、`:463-496` 抓取、`:862-1030` 弹窗 JSX）、`src/renderer/index.css`（`:2635` 删除 `__provider-profile-row`、`:2445` 标签行间隙、`:2655-2680` 列表与选项行、`:2763-2810` 框与表单）、测试 `tests/unit/provider-profile.test.ts` 与新增 `tests/unit/settings-provider-editor.test.ts`、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：同日第二条只钉死了框，真正的抖动源头仍在——API Key 与 Base URL 的 `onChange` 各调一次 `invalidateModels()`。严重性此前被低估：`availableModels` 是**唯一的能力存储**，每模型的上下文窗口覆盖值（`handleContextWindowChange`）与探测结果（`handleProbeModel` 写回的 `capabilities`）只活在这个数组里，主进程没有探测缓存，因此**一次敲键盘连带销毁探测成果**，只能重探。同一分支还藏着一个可见性缺陷：`modelsMessage` 只在 `availableModels.length === 0` 的分支渲染，列表非空时抓取失败与探测结果**一个字都不显示**（本轮顺带修掉）。另：`handleFetchModels` 的失败/异常分支把列表清空，等于「刷新失败 = 抹掉已有工作」。
- 变化：①**清空只允许由离散事件触发**——`invalidateModels()` 仅保留在 Provider type 的 `onChange`（换供应商确实换模型命名空间），并按 `:164-176` 连带清 `modelsStamp`；API Key/Base URL 的 `onChange` 变成纯 `setApiKey`/`setBaseUrl`。②**过时改为「标记」而非「销毁」**：新增 `computeModelStamp({type, baseUrl, apiKey})`（FNV-1a 32 位，hex，仓内 `src/renderer`/`src/shared` 无现成 hash，已 grep 确认），抓取成功时把当次 `config` 的摘要记进 `modelsStamp`；渲染期用 `getProviderTestConfig()` 现算一份比对，`modelsAreStale` = 列表非空 ∧ 摘要已知 ∧ 不相等。选不可逆摘要而不是再存一份 apiKey，是为了不把密钥复制进第二个 state 字段。`applyProviderProfile`/`startNewProviderProfile` 置 `null`（来源未知 → 不误报）。③**抓取失败保留旧列表**，只写消息；`__model-picker` 顶部新增 `settings-dialog__models-notice`（`role="status"`）常显 `modelsMessage` 与过时提示，因此列表非空时错误与探测结果第一次可见；空态仍走 `__models-empty`，两处互斥不重复渲染。④**排版按 φ 落内部比例**：四个身份字段两两成行（连接名 ⧸ Provider type、API Key ⧸ Base URL）用新 `__field-row{grid-template-columns: minmax(0,1.618fr) minmax(0,1fr); gap:13px}`；间距取 φ 收敛刻度 **8（字段内）/13（行内）/21（组间）**，为此删掉跑偏的 `.settings-dialog__provider-editor .settings-dialog__field{gap:7px}` 覆盖、`__field--models` 由 10→13、标签行由 16→13；选项行从 flex 改成 `grid-template-columns: 14px minmax(0,1.618fr) minmax(0,1fr)`，chip + 窗口下拉 + 探测按钮收进右对齐的 `__model-meta` 簇（内容实测约 216px < 该列 236px，长名字由 `minmax(0,…)` 保证截断）；列表槽 190→**220px**，使模型块（≈419px）对身份+定价块（≈259px）恰为 φ；手输 Model name 块从 `mb-3` 改用 `__field` 网格、定价提示删掉多余的 `mt-1`（避免与 8px 间隙叠成 12）；框高 `58.5rem→56rem`（配对省下约 161px）。**φ 不套外框**是刻意的：736px 宽 × 1.618 = 1191px 高在常见窗口放不下，外框受 `100vh-2rem` 约束，所以比例只用在列分栏、块与块、间距刻度上（先例：`App.tsx:142`、`index.css:155`）。
- 验证：窄测 `provider-profile` + `settings-provider-editor` 共 9 项通过；全量 `npm run test` → **101 文件 / 722 项通过**（基线 100/716，+1 文件 +6 项）；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；grep 确认 `__provider-profile-row` 在 `src/` 与 `tests/` 已无消费者。**取证边界（未验证项）**：`curl --noproxy '*' http://127.0.0.1:5173/index.css?direct` 证明他正在跑的实例已 serve 新规则（`56rem`、`220px`、`minmax(0, 1.618fr)` ×2、`__field-row` 均在产物里），但 **9222 未监听、我没有重启他的应用，所以重排后的几何与「敲键盘不再清列表」这条行为都没有实测/目检**——63px/161px/419px 这些数都是按 CSS 常量推算（控件 36px + label 20px + 字段内 8px = 64px，编辑器内取 63px 基线），不是量出来的；行为主路径已按他给的分工写成验收清单交他实测。
- 剩余风险：①**允许保存与当前凭据不匹配的模型**——旧列表不再被销毁，过时只提示不拦截，这是本轮的取舍而非漏洞。②新增的清空场景必须同步 `settings-provider-editor.test.ts` 里 `invalidateModels()` 的计数断言（当前恰好 1 处调用）。③双列在弹窗宽度 <520px 时右列会挤，本轮按 46rem 定档、未做断点。④模型连接编辑器的文案仍是写死英文（`uiCopy.settings` 只覆盖页签级字符串，`工具已验证`/`探测能力` 等中文是历轮内联加上的），本轮新提示随主流英文写法保持一致，**整段是否接入三语档位是他的待决项**。⑤`currentModelStamp` 每次渲染都重算一次 40 字符级 FNV-1a，成本可忽略，但如果以后把 apiKey 换成极长字符串需重新评估。

## 2026-10-14（同日第二条）：模型连接弹窗改成固定高度，只有表单区自己滚

- 影响文件：`src/renderer/index.css:2763-2786`（`.settings-dialog__provider-editor` 与 `-form`）、`src/renderer/components/settings/SettingsDialog.tsx:850`（摘掉 `max-w-2xl`）、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：他说「在模型添加的页面，一直不稳定，有时候大，有时候小」。机制有两层：①`ui/Dialog.tsx:90` 只给 `max-h-[calc(100vh-2rem)] overflow-y-auto`，弹窗高度完全由内容撑出来，而内容里唯一大幅变化的是模型选择区——CDP 实测（我起的 dev 实例、窗口 816px）空态弹窗 **721px**、表单 564px、`field--models` 180px（其中虚线空态 48px）、操作行 48px、内边距 21px；按 CSS 常量推算，拉到列表时该块 48→259px（搜索框 36 + 列表 ≤190 + 汇总行 17 + 两条 8px gap），整弹窗约 932px，超上限后从「继续长高」切成「整块内部滚动」，标题与 Save 会跟着滚走。列表在 5 行以内还是逐行内容驱动（每行 38px），所以搜索框里打字过滤也在连续改高度。②**真正的触发器是行为不是样式**：API Key（`SettingsDialog.tsx:894-896`）与 Base URL（`:922-925`）每次 `onChange` 都调 `invalidateModels()`（`:164-169`），把 `availableModels` 与 `selectedModelIds` 一起清空——**在关键盘里每敲一个字，弹窗塌下去约 210px，且已勾好的模型被静默清掉**。弹窗是 `items-center` 居中的，高度一变整块上下平移，这就是他看到的「一会儿大一会儿小」。
- 变化：把弹窗框钉死，滚动只发生在表单区，页头与 Test Connection/Save 永远在位。`.settings-dialog__provider-editor` 加 `height: min(58.5rem, calc(100vh - 2rem))` + `display:flex; flex-direction:column; overflow:hidden`（未分层规则优先于 Tailwind 的 `max-h-*`/`overflow-y-auto`，因此同步删掉 JSX 上已静默失效的 `max-w-2xl`）；`> :not(…-form)` 一律 `flex: 0 0 auto`——否则页头与操作行会在空间不足时按基高比例被一起压扁（48px 的操作行会被压掉约 9px 而裁到按钮）；`-form` 加 `flex:1 1 auto; min-height:0; overflow-y:auto; align-content:start; scrollbar-gutter:stable`，与本页 `.settings-dialog__content`（`index.css:2290-2296`）同一套写法：`align-content:start` 让富余空间留在末尾而不是摊进每条字段间隙，`scrollbar-gutter` 避免滚动条出现/消失把 46rem 列宽挤动一次。列表仍是原来的 `max-height:190px` 内滚，未动。**本轮只做样式**：`invalidateModels()` 的语义（含连带清勾选）一字未改，作为独立一条交他定。
- 验证：`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；全量 `npm run test` → **100 文件 / 716 项通过**，与基线一致；grep 确认 `.settings-dialog__model-options` / `__models-empty` 只被这一个弹窗消费、无测试依赖被删掉的 `max-w-2xl`。**取证边界**：`curl --noproxy '*' http://127.0.0.1:5173/index.css?direct` 已证明新规则正是他当前实例 serve 的内容（5173 属主经查是本项目的 `electron-vite dev`，CSS 经 HMR 即时生效），但**改动后的两态几何没有再实测**——他这个实例没开 `--remote-debugging-port`，我没有重启它；932px 那一态是「实测空态基线 + CSS 常量」推算的，不是量出来的。
- 剩余风险：①固定框在他 816px 窗口上取 `100vh-2rem`≈784px（成文时按 16px 根字号、且把窗口高当视口高推算；根字号实为 14px、2rem = 28px，订正与实测见同日第四条剩余风险③），而满态内容约 932px，**所以表单必然有约 148px 的内部滚动**——这是尺寸事实不是回归；他要「一屏看全」的话得把顶部四个字段改成两列（约省 144px），那是另一轮。②空态会在虚线框与操作行之间留下约 63px 空白（框按满态钉死），若判为「空洞」可把框收到 `52rem` 或让空态吸收富余。【已由同日第四条解决：空态虚线框 `flex: 1 1 auto` 吸收富余，实测只剩 4px】③`invalidateModels()` 连带清勾选这个真 bug 仍在，本轮刻意未动。【已由同日第三条解决】④窗口高度 <700px 时表单滚动幅度会明显大于列表可见幅度，未单独目检。

## 2026-10-14：补上技能（Skill）系统：本地指令包，目录常驻提示词 + `load_skill` 按精确名取回

- 影响文件：新增 `src/shared/types/skill.ts`、`src/main/tools/skill-frontmatter.ts`、`src/main/services/skill-service.ts`、`src/main/storage/skill-store.ts`、`src/main/tools/skill-tools.ts`、`src/main/ipc/skill.ts`、`src/renderer/components/settings/SkillPanel.tsx`，测试新增 `tests/unit/skill-{frontmatter,discovery,catalog-prompt,tool}.test.ts`；修改 `src/main/agent-engine/context.ts:493-506`、`src/main/tools/index.ts`、`src/main/services/{tool-dispatcher,tool-approval-policy,file-service}.ts`、`src/main/agent-engine/{tool-dispatch,agent-runner}.ts`、`src/main/storage/index.ts`、`src/main/ipc/index.ts`、`src/shared/{tool-catalog,constants,ipc-channels}.ts`、`src/preload/index.ts`、`src/renderer/components/settings/SettingsDialog.tsx`、`src/renderer/lib/ui-copy.ts`、`tests/unit/tool-catalog.test.ts`、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：Eva 已有四条能力通道——plugin（`storage/plugin-store.ts`）、MCP server（`mcp-server-store.ts` + `mcp-client-manager.ts:81,110` 只做 `listTools`/`callTool`，MCP prompts 至今没有对外暴露）、环境规则（`environment-profile-service.ts:66-76`，机器全局、单行、≤1200 token）、长期记忆（Eva 自己从对话里写、按相关性召回）。**缺的正是「人写好的、可按需取回的指令包」**：既没有承载体（无 `SKILL.md`/frontmatter 概念，也没有 yaml/gray-matter 依赖），也没有发现机制、按需加载与调用入口。想让 Eva 稳定按一套既定流程做事（发版检查、审查清单、报表口径），今天只能塞进智能体 system prompt（污染所有会话）或写进环境规则（单行、全局）。他选定四档并不再复议：**两处都扫（项目优先）**／**指令 + 附带文件、绝不自动执行**／**目录常驻提示词 + token 上限**／**复用装 plugin 与 MCP 的那一页新增一段**。
- 变化：①**存放与发现**：`<userData>/skills/<name>/SKILL.md`（全局）与 `<workspace>/.eva/skills/<name>/SKILL.md`（项目），同名时**项目覆盖全局**、目录里不留重复行；只认「目录 + 目录内 `SKILL.md`」，根下散 `.md` 直接忽略——是目录才让附带文件有归属。②**约 40 行自带 frontmatter 解析器**（不引第三方 YAML）：剥 BOM、CRLF 归一、`key: value` 只切第一个冒号、值可裸写或引号、键名大小写不敏感、未知键忽略。所有非法形态**降级成诊断而非崩**：缺围栏、缺 `name`/`description`、`name` 与目录名不符（`^[a-z0-9][a-z0-9._-]{0,63}$`）、description 折行、正文超 `MAX_SKILL_BODY_CHARS = 40_000`、文件读不出。附带文件不声明，加载时对该技能目录做一层非递归 `readdir`（跳过点文件/`node_modules`/`__pycache__`/>2MB/含 NUL 的二进制），只返回**绝对路径清单**，正文不内联。③**目录进提示词**：插在 `context.ts` 的 `sharedEnvironment` 之后、`--- Available Tools ---` 之前，标题风格与 `--- Environment ---` 同族。预算 `SKILL_CATALOG_MAX_TOKENS = 600` 是模块常量（工程预算，不进 config），逐行**整行**贪心累加、绝不半行截断，复用 `ContextManager.estimateTokens`（与环境规则同一算法，不再写第三份）；**首版把「(+N more…)」省略行加在循环之外，实测 30 个长描述技能下产出 612 > 600，即发布的上限是假的**，因此新增 `SKILL_CATALOG_NOTE_RESERVE_TOKENS = 32` 在预算内预留；按 name `localeCompare` 排序，保证同一份磁盘状态产出**逐字相同**的字符串（呼应 `context.ts:482-485` 为供应商 prompt cache 保前缀稳定的既有约束）；没有技能则整段不出现，零成本零行为变化。④**`load_skill` 只有 `{name, file?}`，永远没有路径参数**——这是整条安全叙事的支点。无 `file` 返回「`Skill "x" (project)` + Bundled files 清单 + `--- Instructions ---` + 正文」；带 `file` 用 `path.resolve(dirPath, …)` + `fsp.realpath` + `isWithinRoot`（从 `file-service.ts` 导出）把目标锁在**该技能目录**内。加这个子参数是为了补一个真实不对称：项目技能在 workspace 内、模型本来能 `read_file` 取附带文件，全局技能在 `userData` 下、`workspace`/`granted-folders` 档会被 `file-service.normalizeAndValidate` 拒掉。错误一律返回 `Error: …` 字符串让模型自我纠正（`Unknown skill "x". Available skills: …` / `is turned off` / `has no SKILL.md`），不抛。⑤**不合成 `fileAccessGrants`，工具内部直接用 `fs` 并把作用域锁死在已枚举出的技能目录**：把 `userData/skills` 塞进授权清单等于让 `read_file` 顺着 `..` 摸到 `config.json` 与全部会话文件，会把「只读指令包」通道变成 Eva 自身状态的入口。⑥**扫描是同步的**（`readdirSync`/`readFileSync` + `Map<workspacePath 小写, {at, inventory}>` 的 60s TTL）：`buildSystemPrompt` 与上游 `buildMessages` 都是同步的，改异步要牵动 6 处调用点（`agent-runner.ts:453,834`、`ipc/agent.ts:29-31`），而有了 TTL，同步 I/O 每分钟至多一次、量级是个位数小文件读取；代价换零签名改动，app-server/ACP、Goal、Symposium 等全部传输方式**自动同构生效**。根不存在 → `catch` 后空清单，因此 `ipc/agent.ts` 的占位串与非绝对 `workspacePath` 都不炸（`resolveSkillRoots` 只在 `path.isAbsolute` 时才给出项目根）。**不上 `fs.watch`**——对任意用户目录挂监听是主进程经典泄漏源，而「最迟 60 秒生效」够用。⑦`load_skill` 同时登记进**四份**只读/并行名单（`services/tool-dispatcher.ts:56`、`services/tool-approval-policy.ts:30` 的 `READ_ONLY_TOOLS`、`agent-engine/tool-dispatch.ts:63`、`agent-engine/agent-runner.ts:113` 的 `PARALLEL_SAFE_READ_TOOL_NAMES`），于任何审批档都不弹窗、不阻塞；`isFastSynthesisReadTool` 与 `LOCAL_FILE_READ_TOOL_NAMES` 刻意不加（它不是文件读工具）。`tool-catalog.ts:29` 加 `{id:'load_skill', category:'Search', risk:'read'}` 并把 `TOOL_CATALOG_VERSION 31 → 32`，持久化的内置智能体经 `storage/agent-store.ts:158-162` 自动补齐；`shared/constants.ts:80,92,104,116` 四个内置智能体 tools 各加一项。⑧界面按约定做小：`SkillPanel.tsx` 作为「技能与服务」页里 PluginCenter、McpPanel 之后的第三段（同款 `mx-auto mt-8 … border-t … pt-8` 分区），列表容器沿用 `eva-lift eva-panel divide-y divide-zinc-100`、空态虚线框，未新增任何 CSS；每条只有名字、`全局`/`项目` 徽标、描述、启用勾选框，诊断行独立红字写原因，右上「重新扫描」，两条根路径各带一个 `shell.openPath` 的「打开文件夹」。**不做**编辑器、新建向导、frontmatter 表单、按智能体的技能矩阵、版本机制与市场。`ui-copy.ts` 新增 `skills` 段（en/zh/ja 由 `satisfies` 强制齐全）并把页签 `settings.plugins` 从「插件」改成「技能与服务」——技能住进去后旧名已名不副实。三个判断按默认值取：不加 `skills.enabled` 总开关（没技能时整段不出现，逐条停用已覆盖「全关」）、页签改名、保留 `file` 子参数。⑨边界划清：MCP prompts 今天根本没暴露，技能自认「本地文件指令包」不与 MCP 互导，将来真要做也保持 `mcp__*` 形状、不进 `--- Available Skills ---`；环境规则是机器全局的单行事实、常驻且不带东西，技能是目录级多段正文、自带文件、常驻部分只有一行 stub；长期记忆由 Eva 从对话里写、按相关性召回，技能由人写、按精确名字取、可进 git。`ProjectKnowledgeStore.buildContext` 经核实现存唯一调用者是它自己的单测，本轮**不复活**，避免形成第二条注入路径。
- 验证：窄测四个新测试文件 46 项通过；全量 `npm run test` → **100 文件 / 716 项通过**（基线 96/674，+4 文件 +42 项）；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；`npm run verify:ipc-boundary` 通过（新 `ipc/skill.ts` 走 `trustedIpcMain`）。**真机取证**（他本人的实例当时未运行，我另起 `npm run dev:debug`，vite 5173 + CDP 9222，未重启他的应用）：往 `<userData>/skills/demo-note/` 放一份真 `SKILL.md` 与一个附带文本文件后，`window.eva.skills.list()` 列出该技能（`root:'global'`、`enabled:true`、diagnostics 空、两条根路径正确）；真实构建出的 system prompt 里出现 `--- Available Skills ---` 段与 `- demo-note: …` 行，位置在 Environment 之后、Available Tools 之前；设置页那一段以中文渲染出名字、`全局` 徽标与「已启用」勾选框；新开一条 `workspace` 权限档的会话让它使用该技能，**全程没有审批弹窗**，落盘转录里有两次真实 `load_skill` 工具结果——一次逐字含 `--- Instructions ---` 与正文，一次是附带文件全文；`agent-run-events.jsonl` 记到 `tool_started name:"load_skill"`；停用同名技能后下一轮提示词里整段消失。取证后 userData 已逐项目恢复到基线（44 条目 / 282 会话文件 / 无 `skills` 目录 / 无 `skills.json`），探针会话经应用自己的删除 IPC 清掉，临时 CDP 脚本已删，`activity-log.json` 只保留应用自产条目未做清理。
- 剩余风险：①**新加的 ratchet 查出 4 个历史工具没有登记在审批分类里**——`create_runtime_proposal`、`manage_personal_preferences`、`open_terminal`、`close_terminal`，它们在 `safe` 档下静默免审批。本轮把它们写进显式 `legacyUnclassified` 清单、只许减不许增，**没有顺手改它们的审批行为**（超出批准方案范围），要不要补登记需要他定。②正文只进**工具结果**，绝不拼进 system prompt；工具结果滑出近期窗口后会被 `OLD_TOOL_RESULT_MAX_CHARS = 300`（`context.ts:13,173`）压缩——靠「目录常驻 + 重新加载幂等且便宜」兜住，这是两段式披露的设计本意，但真机那一轮模型读完技能与附带文件后**没有逐字复现技能里写的那句口令**，说明指令遵循度不由这套机制保证，只保证「取得到」。③同步扫描的代价是单个工作区每 60 秒第一次构建提示词要承担一次目录读；按个位数技能设计，若有人放几百个技能，`readdir` 与 `estimateTokens` 成本会一起上来，且 600 token 预算之外只剩「(+N more by exact name)」这一行提示可用。④两条技能根都是 realpath 后限域，若用户把技能目录本身做成符号链接，扫描会跟着真实位置走（判定基于解析后的路径）——不是缺陷但需知情。⑤`load_skill` 的 `file` 子参数只允许该技能目录内的文本文件，二进制按 NUL 探测拒绝，它**不是**通用读文件通道；后来人若给它加路径拼接便利必须先复查 `isWithinRoot`。⑥`ChatPanel.tsx:239-242` 那个重复的琥珀 `Full access` 胶囊仍未动（上一条已记）；页签改名只改了文案，Settings 侧栏顺序与图标未动。

## 2026-10-13（同日第四条）：对话框的文件权限改成「图标即下拉」，两轮反馈砍掉弹层也砍掉文字

- 影响文件：`src/renderer/components/chat/InputBar.tsx`、`src/renderer/components/ui/Select.tsx`、`src/renderer/lib/ui-copy.ts`、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：他截图圈出 composer 右下角的齿轮图标与它弹出的「Conversation access」面板：「这个本身点一次就可以选择权限了，结果点了一次还得再点一次，麻烦了，而且这个说明和图标也看不出来是选择权限的」。两条都是机制问题：①旧路径是「齿轮 → 弹层 → 嵌套下拉 → 选项」，比下拉本身多出一整跳；②`Settings2` 图标与那句英文说明都不表达「文件权限」，档位当前值还藏在弹层里，静止态完全看不见。
- 变化（最终落地形态，中间一版被他退回）：①**删掉弹层与其开关态**——`isConversationSettingsOpen`、齿轮 `Button`、弹层容器与 `Settings2` 导入全部移除，`ui/Select` 本身是「一次点开、一次选中」，这就是下限。②**第一版改成底栏左侧「图标 + 『文件权限』标签 + 显示当前档位的下拉」，他对着截图退回**：「感觉有点复杂了弄得，而且应该考虑位置和布局都挤在左边不好，弄在右边弄一个权限的图标就可以。不用加什么文字」。于是最终形态是**底栏右侧一个 28px 的纯图标触发器**，可见文字为零，左侧只剩模型下拉（那条 `h-4 w-px` 分隔细线与第一版的 `max-[1200px]:hidden` 提示退场规则一并撤销）。③**档位改由图标自己表达**：`workspace`→`FolderLock`、`granted-folders`→`FolderKey`、`full-access`→`HardDrive`，且 `full-access` 染 `text-amber-600` 作为唯一的风险色；控制名与当前值收进 `title`（`文件权限 · 全部磁盘` + 换行 + `决定这个对话可以读写哪些文件。`）。④**`ui/Select` 加两个可选 prop**：`triggerIcon`（替换标签文字与 chevron，并 `justify-center px-0`）与 `menuWidth`（固定菜单宽度并把菜单右缘贴触发器右缘——28px 的图标撑不出可读的下拉，而左锚定会让菜单溢出窗口右边）。全仓 `ui/Select` 的消费者实测为 13 个文件（`grep -rlE "from '[^']*ui/Select'" src/renderer`），除 `InputBar` 外 12 个都不传这两个 prop，行为不变。⑤文案不再写死英文：`ui-copy.ts` 新增 `composer` 段（`filePermission`/`filePermissionHint`/三档标签/`shiftEnterHint`），en·zh·ja 三语齐全并在 `satisfies` 里加 `composer: Record<string, string>` 由类型强制；`InputBar` 从 `useAppStore` 多取 `language`。他的 `config.json` 里 `language: "zh"`，所以菜单与 tooltip 直接出中文。⑥行为未动：仍按 `!isSymposiumConversation` 门控，`handlePermissionChange` 与 `setConversationPermissions(conversation.id, permission, fileAccessGrants)` 的落盘路径逐字保留（旧 `disabled={isSymposiumRunning}` 是死条件——Symposium 会话整块本就隐藏——随弹层一并去掉）。
- 验证（全部在最终形态之后跑）：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；全量 `npm run test` → **96 文件 / 674 项通过**，与基线一致。`netstat` 确认 dev 端口本轮是 5173，curl 取证：`/components/ui/Select.tsx` 命中 `triggerIcon`/`menuWidth` 共 6 处；`/components/chat/InputBar.tsx` 命中 `triggerIcon`、`menuWidth: 176`、`FolderLock`、`HardDrive`、`permissionTitle`，且 `isConversationSettingsOpen`/`Settings2` 命中 0；`/lib/ui-copy.ts` 命中 zh 段 `文件权限…仅工作区/授权文件夹/全部磁盘`。全仓 grep 无任何测试或组件依赖被删掉的「Conversation access / Conversation settings」字样。**随后补了真机取证**：他自己那个实例当时已退出（5173 无监听、无 electron 进程），我另起 `npm run dev:debug`（vite 5173 + CDP 9222）连上真实窗口，断言到 `document.visibilityState=visible`、`window.eva` 存在、视口 1400×816。实测：权限触发器 `x 1250 / 25×25`、`textContent` 为空、静止态 `backgroundColor`/`borderTopColor`/`boxShadow` 全透明（截图里那块浅色底是我 `el.click()` 留下的焦点态，blur 后 `:focus=false`、`bg=rgba(0,0,0,0)`）；`title` 为 `文件权限 · 全部磁盘\n决定这个对话可以读写哪些文件。`；点开菜单实测 `w 176`、菜单右缘 1274 与触发器右缘逐像素对齐、向上弹（菜单 `y 671..764` 对触发器 `y 768`）、距窗口右边 126px 不溢出、三项中文标签且「全部磁盘」为 `aria-selected=true` 带勾；`Escape` 后 `[role=option]` 归 0，图标仍是 `lucide-hard-drive … text-amber-600`，即没有误改他会话的落盘权限。取证末尾该窗口被最小化（`vis=hidden`、视口塌成 640×100），此后读到的坐标属塌缩态，未用作结论。
- 剩余风险：①**形态已过真机取证，但观感仍待他判**——位置、菜单几何、静止态透明、Escape 行为都已在真实窗口量过；三档图标（`FolderLock`/`FolderKey`/`HardDrive`）与「全部磁盘用琥珀色示警」仍是我替他选的，图标-only 意味着没有文字兜底，若他仍看不出这是权限，可换形或给 `full-access` 之外也上色；②`ui/Select` 被 13 个文件共用（其中 `specs/SpecParameterForm.tsx` 属不可达组件），本轮新增的两个可选 prop 默认行为不变、但 `triggerIcon` 的居中与 `menuWidth` 的右锚定只在这一个消费者上验证过；③菜单弹在 composer 上方，`z-30` + portal 到 `body`，与 composer 的悬浮阴影叠加处未做深色/星光目检；④composer 其余文案（模型下拉的 `title`、`aria-label`、Symposium 提示等）仍是写死英文，本轮只本地化了我改动的这一簇；⑤真机截图暴露一处**重复指示**：`ChatPanel.tsx:239-242` 在页头右侧渲染了一个写死英文的琥珀 `Full access` 胶囊，表达的是同一个 `permissionLevel`，现在 composer 图标也用它——同一状态两处亮灯、且页头那处未本地化，本轮未动，要不要合并成一处需要他定。

## 2026-10-13（同日第三条）：把「描边 + 光标才浮」铺到全部 Settings 面板，并修掉钩子的两处越界

- 影响文件：`src/renderer/index.css`、`src/renderer/components/settings/{AppServerPanel,EnvironmentRulesPanel,PersonalPreferencePanel,McpPanel,ProjectKnowledgePanel,PluginCenter,SettingsDialog,RuntimeIntrospectionPanel,ModelPoolPanel,LongTermMemoryPanel}.tsx`、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：上一条只改了记忆系统页，他认可后要求「按照这个风格和标准去改造一下设置里面的其他模块」。障碍有两条：①钩子当时写成全局 `.eva-lift` 且 `:hover` 会改 `border-color`；②`ProjectKnowledgePanel` 同时渲染在右栏（`.task-workspace-note` 本身已是悬浮卡），`CostCenter` 同时是独立页与 Settings 内嵌页，直接铺会分别出现双重辉光与「独立页被顺带改掉」。
- 变化：①**钩子收窄**为 `:root .settings-page .eva-lift`（0,4,0，压过站点上的 Tailwind 工具类），右栏里的同一个组件因此不再应答；②**hover 去掉 `border-color`，只留 `translateY(-2px)` + `box-shadow: var(--ui-shadow-lift)`**——`.agent-card:hover` 本来就不动边，而记忆行/指标/底色卡带的语义色边（`border-red-200`、`border-violet-100`、`border-zinc-100`）被统一覆盖会失去含义；③成本两处不挂类，改用 `:root .settings-page .cost-panel/.cost-metric` 的 scoped 规则给同一条 transition + hover，独立成本页保持原样；④铺开挂载点共 **44 处**：LongTermMemory 6、AppServer 7、RuntimeIntrospection 9（8 个分区容器 + Metric 瓦片）、SettingsDialog 8、EnvironmentRules 5、PersonalPreference 3、PluginCenter 3、Mcp 2、ProjectKnowledge 1；⑤**层叠打平被发现并修掉**：`:root .settings-page .eva-panel:not(.agent-card)`（0,4,0，钉 `box-shadow: none`）与本钩子的 `:root .settings-page .eva-lift:hover`（同样 0,4,0）**特异性相同而它在文件里更靠后**，于是凡 `eva-lift` 挂在 `.eva-panel` 上的面板静止态正确、hover 阴影却被静默吃掉（记忆系统页因为是 HEAD 工具类写法才没暴露）。修法是给 hover 补一条同类名并写的选择器 `:root .settings-page .eva-panel.eva-lift:hover`（0,5,0），让它靠特异性而不是靠文件顺序胜出；⑥ModelPool 的「选中池编辑器」一度挂了钩子，但它嵌在 `.settings-dialog__card .eva-panel` 里、被「框里不套框」规则（0,5,0）压成无边无底无阴影，钩子在那里永远不会应答，属于会误导后来人的死类名，已摘掉（该文件 `eva-lift` 命中回到 0）；⑦顺带收掉两处旧语言残留：`RuntimeIntrospectionPanel` 的 8 个硬编码 `rounded-md border border-[var(--ui-border)] bg-white divide-y` 容器改成 `eva-lift eva-panel overflow-hidden divide-y divide-zinc-100`（圆角 6→8px、`bg-white` 换成主题化的 `--ui-surface`），`SettingsDialog` 最后一处 `border-transparent bg-white shadow-control` 的能力卡改成 `eva-lift eva-panel flex min-h-[270px] flex-col p-5`；EnvironmentRules 的「注入上限」「启用共享环境规则」「规则编辑器」三张底色工具类卡 `rounded-md`→`rounded-lg` 与其他档位一致。不挂钩子的对象：页头、搜索与筛选行、空状态虚线框、卡内嵌套列表（ModelPool 的路由条目）、输入框/按钮/芯片、AppServer 的琥珀色内联提示；`divide-y` 成排条目由容器整体应答，不做逐行浮。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx(413,43)`）；全量 `npx vitest run` → 96 文件 / 674 项通过。**端口本轮两次漂移**：我重起的那个实例占了 5174（5173 被占，Vite 自动 +1），它随后退出，取证时他的窗口又回到 5173——curl 前必须先用 `netstat -ano | grep "LISTENING" | grep ":517"` 确认实际端口，不能假定。HMR 日志确认所有面板与 CSS 均被收下，在 5173 上复测全部命中，curl `http://127.0.0.1:5173/index.css?direct`：`--ui-shadow-lift:` 命中 1，`:root .settings-page .eva-lift`(3763) 与 `:hover`(3766) 两条在产物里且 hover 体内只有 transform/box-shadow，cost 的 scoped transition(5526) 与 hover(5532) 在，reduced-motion 与 `.agent-card` 合并成一行(4718)；各模块 `/components/settings/*.tsx` 的 `eva-lift` 命中数与源码一致（6/7/5/3/2/1/3/8/9/0）。改动全在渲染层，未重启他的应用。
- 剩余风险：①**这一批未经他目检**，两个替他做的判断可能被推翻——「成排条目整容器浮起」（一个对象一次应答，逐行浮会更碎）与「不可点/纯展示的表面（4 个指标卡、注入上限、迁移偏好配置这类底色说明卡）也给应答」（有反馈但无动作）；②记忆系统页仍是 HEAD 工具类写法，其余面板走 `.eva-panel`，两套共存但共用同一份浮起 CSS；③`ModelPoolPanel` 路由条目仍是「框里套一层可见边」，本轮按嵌套不浮的原则未动；④dark/starlight 未重新设计，深色下 hover 会出现紫色辉光（与智能体卡同形为）；⑤`.eva-lift` 只作用于 `.settings-page`，会话窗与智能体页等若要同样的应答需另行挂点。

## 2026-10-13：记忆系统页改成「鼠标指上去才浮」，浮起量取自智能体卡

- 影响文件：`src/renderer/index.css`、`src/renderer/components/settings/LongTermMemoryPanel.tsx`、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：他给两张截图（智能体页 / 记忆系统页），箭头落在智能体卡上：「按照这一页的感觉就是鼠标悬浮选择的时候会有浮空感觉，你把这个记忆系统页面做一下吧」。要点不是常驻阴影——`.agent-card` 静止时也只有极淡的一层，真正被他认可的是**光标过去卡片应答**这一条反馈。记忆系统页刚整体还原到 HEAD，六张描边卡完全静止，鼠标过去没有任何回应。
- 变化：①把 `.agent-card:hover` 的五层投影提成 token `--ui-shadow-lift`，只写在未分层的 `:root`；dark/starlight **不覆盖**它——智能体卡在深色下今天用的就是这条紫色投影，跟着它走比中性化更一致。②新增可复用钩子 `.eva-lift`：静止态零位移、零阴影，`:hover` 才 `translateY(-2px)` + `border-color: var(--ui-border-strong)` + `box-shadow: var(--ui-shadow-lift)`，缓动与 `.agent-card` 同一条 `cubic-bezier(0.22,1.22,0.36,1)`。（这一条按当时状态记录；钩子的作用域与 `border-color` 在下一条里被修正。）③`prefers-reduced-motion` 块与 `.agent-card` 一起关掉 transform/transition。④记忆系统页 6 处挂上钩子（4 个指标卡、记忆系统配置分组、每条记忆行），页头、搜索/筛选行、空状态虚线框不挂。CSS 与 JSX 同轮落地，不留半应用态。
- 验证：curl 5173 `/index.css?direct` → `--ui-shadow-lift: 0 22px 34px…` 命中 1、`.eva-lift` 与 `.eva-lift:hover` 两条规则在产物里、reduced-motion 已合并成一行；`/components/settings/LongTermMemoryPanel.tsx` 的 `eva-lift` 命中 6。层叠已核：Tailwind 工具类在 `@layer theme, base, components, utilities` 内，本文件规则未分层，所以 hover 压得住站点上的 `border-zinc-200`。`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx:413`）；全量 `npx vitest run` → 96 文件 / 674 项通过。他上一轮的 dev 实例是关窗口退出的（日志无报错），已重新起一个，浮动手感等他在窗口里鼠标过一遍。
- 剩余风险：①**浮动手感未经他目检**，位移 2px、辉光半径 22px 是照智能体卡抄的，不是他给过的数值；②四张指标卡本身不可点，也给 hover 应答，属于「有反馈但无动作」，若他觉得假，摘掉这四处的钩子只留列表行即可（钩子是独立类，删除不伤其他）；③这一页现在是「描边静止 + 悬浮才浮」，其余 Settings 面板仍是纯描边中间档，两套并存；④dark/starlight 未重新设计，深色下 hover 会出现紫色辉光（与智能体卡同形为）。

## 2026-10-13（同日更正）：记忆系统页整体还原到 HEAD

- 影响文件：`src/renderer/components/settings/LongTermMemoryPanel.tsx`（还原）、`docs/project-memory/{CHANGELOG,REGRESSION-GUARDS}.md`。
- 问题：上一条落地时我先改 `index.css` 的描边规则、再改各面板 JSX。他截图抓到的是这中间的**半应用态**——页头还挂着 `eva-panel` 于是成了一张卡，四个指标还没上框于是仍是散数字，刷新按钮被推到最右。四支箭头落在左侧沟、页头卡与指标行之间的空档上：「这个也恢复成原来样子吧」。
- 变化：`git checkout HEAD -- LongTermMemoryPanel.tsx` 把这一页整体还原（还原掉的改动另存 `/tmp/eva-memory-panel-restyle.patch`，不入库）。还原后该页重新使用它自己的 `rounded-lg border border-zinc-200 bg-white` 工具类、`eva-panel` 命中 0，因此上一条的描边分组规则**不再作用于这一页**。保留的唯一全局改动是 `.settings-dialog__content > *` 的 `max-width: min(100%, 72rem)` + 左对齐（HEAD 是 `mx-auto max-w-5xl` 居中，居中会重新错开第一轮修好的页头基线）。其余 Settings 面板仍是上一条的描边分组，未还原。
- 教训（写进回归护栏）：**一轮内的 CSS 与 JSX 必须一起落地再交给他看**，分两次改等于让他对着半应用态做判断；他要「恢复原来」时按字面做整文件还原，不做「只改一半」。
- 验证：curl 5173 `/components/settings/LongTermMemoryPanel.tsx` → `rounded-lg border border-zinc-200 bg-white` 命中 7、`eva-panel` 命中 0；`git status` 该文件已无改动。渲染层改动经 HMR 收下，未重启他的应用。
- 剩余风险：①这一页与其余 Settings 面板现在是两套写法（HEAD 工具类 vs `.eva-panel` 描边规则），视觉上接近但不是一套，若他要求全站一致需单独一轮。
- 结论（他随后目检还原后的这一页）：「这一页原来挺好，就改这一页」——**还原范围止于这一页**，其余 Settings 面板保留描边中间档，不再整批回退；72rem 左对齐上限在他看到的样子下被认可，故这一页仍受该全局度量约束（HEAD 的 `mx-auto max-w-5xl` 居中会重新错开第一轮修好的页头基线）。①仍然成立：两套写法要统一需单独一轮。

## 2026-10-13：Settings 从「完全压平」退到中间档——分组描边但不悬浮，并给内容列加上度量上限

- 影响文件：`src/renderer/index.css`、`src/renderer/components/settings/{LongTermMemoryPanel,ProjectKnowledgePanel,RuntimeIntrospectionPanel,EnvironmentRulesPanel,McpPanel,PersonalPreferencePanel}.tsx`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：上一轮把 Settings 压成「无边、无底、只用细线分段」的一份连续文档后，他用两张截图（记忆系统 / App Server）判定「这两页是不是扁平化过头了」。两处成因：①分组之间只剩一条几乎看不见的细线，四个指标成了悬空的数字，页头标题、配置块、列表在同一节奏里平铺，一屏读不出边界；②`.settings-dialog__content > *` 为了消缝隙写了 `max-width: none`，把每个面板自带的 `max-w-5xl/6xl` 一起判掉，宽窗口下表单被拉到近 1900px，标签与控件彼此远离。
- 变化：确立三档语言并把 Settings 整体放到中间档（描边分组）。①`.settings-dialog__card` 与 `:root .settings-page .eva-panel:not(.agent-card)` 改为 `1px var(--ui-border)` 细线框 + `--ui-radius-lg` + `--ui-surface` 底 + **`box-shadow: none`**——有边界但不脱离纸面，与 composer/右栏便签的悬浮档拉开区别；②分组规则**不再写 `padding`**，内缩交回 JSX（`p-4` 或框内行的 `px-4 py-3`），上一轮写死的 `padding: 20px 0` 会静默盖掉站点上的 `px-*`/`py-*`；③新增「框里不套框」规则（`.eva-panel .eva-panel`、`.settings-dialog__card .eva-panel` 两条 0,5,0 选择器）把嵌套分组压回普通一节，ModelPool 嵌在模型卡里的情况不需要逐站点退订；④成排重复条目改为「容器承担框 + 条目只留 `px-4 py-*`」：记忆列表、项目记忆列表、MCP 服务行、环境规则行、个人偏好行，空列表处加 `empty:hidden`（环境规则）或按分支切类名（MCP）避免留下零高度空框；⑤四个页头（长期记忆 / 项目长期记忆 / 系统自省 / 共享环境规则）去掉 `eva-panel` 与 `px-5 py-4`，标题带不框不缩，与下方分组共用左基线；⑥`.settings-dialog__content > *` 的 `max-width` 从 `none` 改为 `min(100%, 72rem)`，保持 `margin-inline: 0` 左对齐（居中会重新裂出第一轮那条沟）；⑦记忆页四个指标重新框成一个分组条，插件/市场卡与内嵌成本面板填 `--ui-surface`，成本那条仍只覆盖 `background-color` 以保住趋势渐变。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有基线 1 处（`TaskWorkspacePanel.tsx:413`）；全量 `npx vitest run` → 96 文件 / 674 项通过；curl 5173 `/index.css?direct` 确认卡片框/分组框/嵌套退订/`max-width: min(100%, 72rem)` 四条都在产物里，`/components/settings/*.tsx` 各模块 `eva-panel` 命中数与预期一致（LongTermMemory 3、Mcp 2、EnvironmentRules 2、PersonalPreference 2、RuntimeIntrospection 0）。改动全在渲染层，dev 实例经 HMR 收下，未重启他的应用。
- 剩余风险：①**中间档尚未经他目检**——72rem 这个上限是替他定的，可能偏窄或偏宽；②描边分组与 composer 的悬浮档现在是两套语言，若他要求全站再统一，需要单独一轮；③`RuntimeIntrospectionPanel` 的分区用的是硬编码 `rounded-md border border-[var(--ui-border)] bg-white divide-y` 工具类，没走 `.eva-panel`，本轮未动，因此它的圆角是 6px 而非 8px、`bg-white` 在 dark 下不主题化（既有毛病）；④`McpPanel`、`PersonalPreferencePanel` 的文案仍是英文（`No MCP servers configured.`、`Enabled`），与本轮无关；⑤dark/starlight 只保证不出现白色顶线，未重新设计。

## 2026-10-12：设置页从「一堆悬浮卡」改成一份连续文档

- 影响文件：`src/renderer/index.css`、`src/renderer/components/settings/LongTermMemoryPanel.tsx`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：上一条把「页面骨架浮成卡片」砍掉后，设置页仍按「内容分组可以悬浮」保留了字段卡。他三张截图（通用 / QQ 远程控制 / 记忆系统）十几支箭头全落在左侧那条沟和一张张浮起的卡上：「感觉设置里面很多模块没必要做独立悬浮，很割裂」。悬浮卡越多，一屏里就出现越多互不相干的白块，而设置本质是一份顺序阅读的文档。
- 变化：把可悬浮的对象收窄到**只有摆在桌面上的东西**（composer、右栏便签），设置页整体压平成连续文档。①`.settings-dialog__card` 与 `:root .settings-page .eva-panel:not(.agent-card)` 一律去边框/圆角/底色/阴影，`padding` 改成只有上下 20px，水平归零，于是每个标签与页头「设置」共用同一条左基线，那条沟随之消失；②分区细线画在 `:not(:first-child)` 的 `border-top` 上，并给分区加 `margin-block: 0`，同时把 `__general-layout`/`__model-layout` 的 `gap: 20px` 删掉——否则容器缝隙会叠在分区自己的 padding 上，把细线挤成下一节头顶的下划线；③`.settings-dialog__content` 上内边距 32→12px（窄屏 20→8px），首节自己带 20px；④记忆页四个指标卡去掉 `eva-panel`（横向并排的条目被 `:not(:first-child)` 画线会高低错落），插件/市场卡与内嵌成本面板改成「细线边界 + 透明底 + 无阴影」的平铺条目，独立成本中心页不受影响仍按 dashboard 保留卡片；⑤作用域统一写成 `:root .settings-page …`，压过 dark/starlight 的 `:root[data-theme=…] .eva-panel` 背景覆盖（0,3,0），并用 `:not(.agent-card)` 保住智能体卡自己的五层 hover 阴影配方。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有基线 1 处（`TaskWorkspacePanel.tsx:413`）；全量 `npx vitest run` → 96 文件 / 674 项通过；curl 5173 `/index.css?direct` 确认 `.settings-dialog__card{padding:20px 0;border:0;box-shadow:none}`、`:root .settings-page .eva-panel:not(.agent-card)` 两条与 `:root .settings-page .cost-panel` 已在产物里，`/components/settings/LongTermMemoryPanel.tsx` 里 `eva-panel p-4` 命中 0、`className: "p-4"` 命中 4。全在渲染层，未重启他的实例。
- 剩余风险：①**新版设置文档尚未经他目检**，尤其四张指标卡去掉框后是否显得太散；②`.eva-panel` 在设置外仍会悬浮（会话窗的 `TeamCollaborationPanel`），本次按他给的「设置里」范围收窄，没有全局压平；③插件卡与内嵌成本卡保留细线框，与压平的分区是两种语言，若他仍觉得多框，下一步是把这些条目也并入纯细线分段；④dark/starlight 只保证不再出现白色顶线，未重新设计。

## 2026-10-12：把 composer 的卡片语言 token 化，并砍掉「页面骨架浮成卡片」

- 影响文件：`src/renderer/index.css`、`src/renderer/components/settings/SettingsDialog.tsx`、`src/renderer/components/settings/McpPanel.tsx`、`src/renderer/App.tsx`、`src/renderer/components/chat/ChatPanel.tsx`、`src/renderer/components/terminal/TerminalPanel.tsx`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户认可输入框的观感（8px 圆角 + 常驻透明边 + 三层阴影），认为其余表面「太生硬」，选择「全部页面统一 + 每个区域浮成独立卡片 + 只改浅色」。第一轮按此实施（会话窗 masthead/正文/侧栏/右栏/终端、Artifacts、Symposium、Cost、Agents、Settings 各页全部卡片化），真机三轮反馈把它推回来：①Settings「太割裂」——页头/Tab/字段卡三条互不对齐的横条，侧栏与卡片之间被 `clamp(28px,5vw,72px)` 内缩加各面板自己的 `max-w-*` 居中余量撑成一条宽空道；②会话窗截图三处箭头 +「这些地方没必要做成独立悬浮啊，太丑了」；③回退后他再看，整窗截图一支箭头落在右栏收起态那条贴满高度的窄白列上——「还有这块，收起来的感觉也太突兀了吧」。
- 变化：**确立「悬浮卡只用于内容分组与可操作对象，页面骨架一律贴边分段」**。落地为——①阴影/圆角字面量集中在未分层的 `:root`（`--ui-shadow-float/-float-focus/-control/-popover`），`@theme` 只放 `var()` 指针（否则 Tailwind v4 会把字面量内联进工具类，dark/starlight 覆盖静默失效），`--ui-shadow-panel` 改指向 float，`.eva-panel`/`.cost-panel`/`.cost-metric`/`.task-workspace-note`/插件卡因此免费换成 composer 材质且深色零回归；②会话列、侧栏、终端、Artifacts、Symposium、Agents、Cost 页头**全部回退到 HEAD 形态**（`git checkout HEAD --` 八个文件），只保留「去掉硬线」的部分：侧栏↔主区拖拽条由 `bg-zinc-100` 硬竖线改为透明+hover 紫，终端顶部 `border-zinc-200`→`zinc-100`，并顺手消掉 App 与组件各画一条顶边造成的双线；`.eva-chat-masthead`/`.eva-chat-transcript` 两个类被删除，`MessageList` 重新只挂 `flex-1`；③Settings 保留卡片但重做对齐：页头与 Tab 条合并为一条通栏 `.settings-page__masthead`（底部一条细线 + 只向下的方向性投影，不再是圆角浮卡），缝隙 token 化为 `--settings-gutter: clamp(20px,2.2vw,32px)`（对齐 composer 的 `mx-8`），`.settings-dialog__content > *` 统一 `max-width:none; margin-inline:0` 并删掉 General/Models 的 `min(100%,1060px)` 居中与 `McpPanel` 的 `max-w-5xl`，使所有面板与页头带共用同一个框；`--settings-scrollbar-width: 6px` 从 content 的 `padding-right` 里扣掉，补偿 `scrollbar-gutter: stable` 吃掉的内联末尾空间；④收起态窄列（`border-l border-indigo-100 bg-white/70` + 一个图标，`App.tsx` 原 277-283）**整条删除**，开关移进会话页头的操作簇、紧挨已有的终端开关（`ChatPanel.tsx`），图标随状态在 `PanelRight`/`PanelRightClose` 间切换，并在 `terminalVisible` 时不渲染——终端占用同一条 rail 且优先级更高，此时开关会点了没反应。收起后会话列直接贴到窗口右边缘，不再留下一条自成列的白块。
- 验证：`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有基线 1 处（`TaskWorkspacePanel.tsx:413`）；全量 `npx vitest run` → 96 文件 / 674 项通过；curl 5173 的 `/index.css?direct` 确认 `--ui-shadow-float:` 已定义、`.shadow-control` 展开为 `var(--ui-shadow-control)` 而非字面量、`eva-chat-masthead|eva-chat-transcript` 命中数为 0、ChatPanel/Sidebar/TaskArtifactCenter/AgentManagementWorkspace/App 五个模块均已被 HMR 收下且不含浮卡类。收起条改动后再跑一遍同样三档验证（typecheck exit 0、web tsc 仍只 1 处基线、96/674 全过），并用 curl 取证：`/App.tsx` 里独立的 `PanelRight` 命中 0（`PanelRightClose` 仍 2 处，便签自己的关闭键没被牵连）、`/components/chat/ChatPanel.tsx` 命中 `Show task workspace` 2 处（title + aria-label 各一）。全部改动都在渲染层，未重启他的实例。
- 剩余风险：①**会话窗回退后的样子还没经他本人目检**（他只看到了回退前的截图），Settings 的新对齐同样未看；②dark/starlight 只做了「不引入白色 1px 顶线」的结构性防护（两主题各自定义 float/control/focus 为原有单条投影），未重新设计，`divide-zinc-100`、`border-indigo-100`、`bg-white/xx` 系仍不在 `!important` 重映射覆盖内；③composer 的阴影串仍是 `InputBar.tsx` 里的字面量，未 token 化（他唯一满意的表面，故意不动），全站其余卡片用同值的 `--ui-shadow-float`；④Wave 2（Button/Input/Textarea/Select/Dialog/Toast 原语与浮层、删除 `eva-focus-float`）尚未开始，按他的节奏要等 Wave 1 定稿后单独确认；⑤`.settings-dialog__content--agents { padding: 0 !important }` 与 `--agents` 的整页渐变保留，Agents 页靠 `> * { padding-inline }` 对齐，与其他 Tab 的实色底不同源。

## 2026-10-12：瞬态状态行只活在流式期间，不再进最终转录

- 影响文件：`src/main/ipc/conversation.ts`、`src/main/services/app-server/server.ts`、`src/renderer/stores/use-chat-store.ts`、`src/renderer/components/chat/MessageBubble.tsx`、`tests/unit/chat-stream-store.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：上一条只去掉了工具轮次之前的那一句，用户指出同一类问题在**有工具**的轮次里仍然存在：回复已经落定，过程区还挂着「已收到工具结果，正在判断下一步。」「正在汇总已验证的结果。」两行进行时状态句（截图里两条 ⓘ 行）。这类备注由 `toPublicExecutionNote()` 从 runner 生命周期标记映射而来，本身不是执行证据（护栏早已写明），却和工具行一起持久化进 `executionTimeline`，落定后成为「还在干活」的假状态。
- 变化：确立一条规则——**生命周期备注是瞬态信号，只经流事件推送，不进最终转录**。四个落点：①`conversation.ts` 落盘前 `executionTimeline.filter(entry => entry.kind !== 'note')`（流事件 `emitExecutionTimeline()` 仍发完整数组，所以轮次进行期间逐条可见）；②`use-chat-store.ts` 的 `done` 兜底落盘同样过滤，否则主进程未落盘的那条路径会把状态行写进历史；③`server.ts` 给 `emitProgress` 加 `{ transient: true }`，ACP 侧的映射备注只 `hub.broadcast`，既不累积进 `progressUpdates` 也不再写独立 `progressKind` 消息行（原来每条备注都会 `addMessage` 成一行，`collapseToolHistoryMessages` 会把它并进气泡，若本轮没有后续回复还会单独成一条消息）；④`MessageBubble.tsx` 的 `ExecutionFeedView` 在非 `streaming` 时丢弃 note，`hasTimeline` 随之为假，因此**改动前已落盘的历史会话**也不会再显示这些行，且不会留下空的 `.execution-feed` 容器。工具行、计划/步骤汇报与真实正文均不受影响（协议修复备注同属 `kind: 'note'`，见剩余风险③）。
- 验证：`npx vitest run tests/unit/chat-stream-store.test.ts` → 28 项通过（原「notes 按顺序活到 done」的用例拆成两条：流式中逐条保留顺序 + 完成后只剩工具证据）；全量 `npx vitest run` → **96 文件 / 674 项通过**；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 1 处（`TaskWorkspacePanel.tsx:413`）。
- 剩余风险：①**未在运行中的 Eva 实测**：①③ 是主进程改动需重启 dev 实例（`out/main/index.js` 要重建），②④ 是渲染层可经 HMR 生效，所以真机验证必须重启；②渲染侧过滤无自动化测试（仓库无 jsdom/@testing-library），且 `MessageBubble.tsx` 里的判定是组件内联、未被抽成可导入的纯函数；③协议修复备注「检测到回复包含未执行的协议标记，已自动重组并重试。」同为 `kind: 'note'`，按新规则一并从落盘与已结束视图中剔除——它在流式期间仍可见，若将来需要作为可追溯证据保留，需要给它独立于生命周期备注的类别，而不是按文案关键词豁免；④手机端 ACP 客户端若在本地自行持久化 `turn/progress` 的 thinking 通知，其历史仍会含状态行，那是客户端侧行为，本次未改通知内容。

## 2026-10-12：已结束轮次的「进展」行仍在转圈

- 影响文件：`src/renderer/components/chat/MessageBubble.tsx`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户截图显示一轮已完成的回复（工具行全部绿色对勾、正文里的路径已成 `FilePathChip`）上方，「进展」行仍带旋转图标。根因：`ProcessReportRow` 的旧版自由格式分支对 `kind === 'thinking'` **硬编码** `<Loader2 className="animate-spin" />`，完全不看 `streaming`。该行内容是工具周期前被 `publishProgress('thinking', …)` 提升的临时正文（`conversation.ts:1331`），轮次落定后它就成了「还在干活」的假证据，违反既有护栏「旋转的 active 图标只能出现在流式中的轮次」。同目录的 `PlanChecklist.tsx:29` 早已用 `streaming ? … : undefined` 正确门控，本行是漏改。
- 变化：图标选择改为 `entry.kind === 'thinking' && streaming` 才用 `Loader2`，否则与 `finding`/`action` 一样落到静态 `CircleDot`（`issue` 仍为 `XCircle`）。流式中的可见性不受影响：该行在轮次进行期间照旧旋转。`streaming` 由 `MessageBubble` 的 `isStreaming`（`MessageBubble.tsx:713`）经 `ExecutionFeedView → ProcessReportsView → ProcessReportRow` 传入，链路本就存在，未新增状态。
- 验证：`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 1 处（`TaskWorkspacePanel.tsx:413`）；全量 `npx vitest run` → 96 文件 / 673 项通过。判定依据是截图证据（路径已渲染成 chip 说明该气泡 `isStreaming === false`），**未**在运行中的 Eva 复核——渲染层改动可经 vite HMR 推到用户的 5173 实例，无需重启，但仓库无 jsdom/@testing-library，图标门控没有自动化测试覆盖。
- 剩余风险：同一气泡里「已收到工具结果，正在判断下一步。」「正在汇总已验证的结果。」两条时间线备注在轮次结束后仍以进行时留在转录里（即上一条记录的剩余风险③），本轮未处理；若用户认为同样多余，需要的是「瞬态状态行不进最终转录」的通用规则，而不是逐条删映射。

## 2026-10-12：去掉「正在判断是否需要调用工具。」这条多余过程行

- 影响文件：`src/main/ipc/public-execution-trace.ts`、`src/main/ipc/conversation.ts`、`src/main/services/app-server/server.ts`、`tests/unit/public-execution-trace.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户截图指向一句招呼的回复（正文「嗨。又见面了。」）上方残留的灰色小字「正在判断是否需要调用工具。」，判定为「没必要显示，很多余」。根因：`agent-runner.ts:481` 在 `iteration === 0` 时发出生命周期标记 `Preparing the response and any required tools...`，白名单把它映射成该备注；而无工具轮次在 `agent-runner.ts:632` 就 `yield done` 并 `return`，根本走不到 `Reviewing whether the request is complete...`（921，单条读取分支）和 `Synthesizing the available results...`（995，工具循环耗尽后的最终汇总），所以这行是纯问答过程区的**唯一**内容，回复落定后仍以进行时宣称「正在判断」，而事实上什么都没在判断。
- 变化：①删除该标记的映射分支，`toPublicExecutionNote()` 返回 `null`，纯问答轮次不再产生任何备注行（`ExecutionTimelineView` 无 tool/note 分组时返回 `null`，整个过程区不渲染）；②该分支是 `hasCompletedTool` 参数的唯一消费者，且在桌面链路上它的 `true` 分支不可能触发（`iteration > 0` 时 runner 发的是 `Reviewing the tool results...`，已由下一分支映射成「已收到工具结果，正在判断下一步。」），因此把参数从签名中移除，`conversation.ts:1345` 与 `server.ts:391` 两处调用同步改为单参；③等待期可见性不依赖该备注——`MessageBubble.tsx:717` 在 `isStreaming && !message.content.trim()` 时渲染 `ExecutionStatusIndicator`（「正在执行…」轮换文案），因此不会退回用户明确拒绝过的「加载半天不说话」；④单测把该标记改为断言 `null`，并去掉全部调用的第二个参数，用例名改为「pre-tool chatter and unrelated thinking 都不进公开轨迹」。
- 验证：窄测 `npx vitest run tests/unit/public-execution-trace.test.ts tests/unit/process-report.test.ts` → 2 文件 / 22 项通过；全量 `npx vitest run` → **96 文件 / 673 项通过**；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 1 处（`TaskWorkspacePanel.tsx:413`，本次未碰）。另确认 `tests/unit/chat-stream-store.test.ts:222` 与 `process-report.test.ts:54` 里的同名串只是 store/过滤器夹具，不依赖映射结果，无需改动。
- 剩余风险：①**未在运行中的 Eva 实测**——需要主进程改动生效并重启 dev 实例（`out/main/index.js` 才会重建），本次未打扰用户的应用；②历史会话已落盘的 `executionTimeline` 仍含该备注行，只影响新轮次，不做数据迁移；③同一类「回复已落定但过程行仍是进行时」的状态句在**有工具**的轮次里仍会出现（如「正在汇总已验证的结果。」「正在检查当前任务是否完成。」），本轮按用户指的具体那一行处理，未推广为「瞬态状态行不进最终转录」的通用规则；④手机端 ACP 路径共用该白名单，`turn/progress` 也少了一条前置阶段通知，等待期由客户端自己的流式状态呈现兜底。
- 日期说明：按系统当前日期（2026-10-12）记录。本机时钟曾明显跳变，条目日期不足以推断改动先后。

## 2026-10-09：流式贴底锁死 —— 自动跟随改由用户手势解除

- 影响文件：新增 `src/renderer/lib/scroll-follow.ts`、`tests/unit/scroll-follow.test.ts`；修改 `src/renderer/hooks/use-scroll-restoration.ts`、`src/renderer/components/chat/MessageList.tsx`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户反馈「回复的时候定位一直在最下面，我想往上看看也不能」。「是否跟随最新消息」原先只由位置派生（`reportScrollPosition` 里 `followRef.current = (scrollHeight - offset - clientHeight) <= 72`），而 `MessageList` 有四处自动贴底（ResizeObserver 监听流式气泡、消息数增长、`itemLayout.totalHeight` 变化、逐字揭示的 rAF），逐字队列 42ms/24 字使贴底约每秒发生 24 次。真实原因是帧内顺序：浏览器先应用滚轮位移，**再跑我们的贴底回调把 scrollTop 写回底部**，最后才派发 `scroll` 事件——事件报告的是最终位置，于是距离判定永远算出「已在底部」，用户手势被当场抹除；小于 72px 的上滚（触控板、慢滚）更是连翻转标志位都不可能。旁证：`MessageList.tsx` 的 `lastScrollTopRef` 是为方向判定声明的，却从未被读写。
- 变化：
  1. 抽出纯模块 `scroll-follow.ts`：`resolveFollowing()` 按固定优先级判定——`userIntent === 'up'` 直接解除（修好 bug 的关键）；上报位置与我们自己写入的一致时视为程序化回显，只是底部内容长高，不得解除；已在跟随或用户向下滚时按 `followThreshold` 判距离；否则要求 `reengageThreshold`（24px）迟滞，接管后必须真回到下边缘才重新武装，免得停在底线上方 40px 也被下一次贴底拽走。`didUserMoveScrollTop()` 用负数哨兵区分「本容器还没被我们滚过」。
  2. `use-scroll-restoration.ts` 记录 `lastWrittenTopRef`（`jumpToBottom` 与 `restore.apply()` 都写），新增 `notifyUserIntent()`，并在既有 `attach(element)` 里随容器挂/卸 `wheel`/`touchstart`/`touchmove`（passive，元素身份变化先卸旧、卸载时清理）。**嵌套滚动保护**：`isNestedScroll()` 从事件目标向容器方向查找，途中只要有可滚元素（流式气泡内工具活动区是 `max-height` + `overscroll-behavior: contain`）就不算正文接管，否则用户翻看过程输出会让跟随静默停止。接管期间 `readerTookOverRef` 让 `restore` 残余的 rAF/320ms/640ms 重挂帧放弃把用户拽回保存位置（切会话后的第二条同症状路径）。
  3. `MessageList.tsx` 新增 `pinToBottom()`，由 commit 排入 rAF 的贴底（ResizeObserver 与逐字揭示两处）在**执行时刻**复检 `isFollowing()`，关掉「提交时判定、执行时已被抹除」的竞态；仍统一走 `scrollToBottom`，不在新代码里直接 `element.scrollTo`，以维持 `REGRESSION-GUARDS` 的「贴底必须同步虚拟列表 `scrollTop` 状态」。`resumeFollowingLatestMessage` 保持强制语义（用户刚发消息本就该跳到最后一条）。
  4. 消掉两处既有类型错误并删死代码：`restore(currentConversationId, true)` 多传的第二参数 hook 从未接受（TS2554），所谓「重新开启跟随」一直静默丢弃 → 删除参数并改正失实注释；`useRef<HTMLDivElement>(null)` 改 `| null` 消掉 TS2540；删除 `lastScrollTopRef`、`initialScrollOffset`、`useScrollOffsetsFor` 整条死链（持久化偏移本就归 hook 所有）。
- 验证：窄测 `npx vitest run tests/unit/scroll-follow.test.ts tests/unit/stream-reveal-queue.test.ts tests/unit/chat-stream-store.test.ts` → 3 文件 / **51 项通过**；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 只剩既有 1 处（`TaskWorkspacePanel.tsx:413`，本次未碰），原 `MessageList.tsx:446/457` 两处已消；全量 `npx vitest run` → **96 文件 / 673 项通过**，exit 0。新增用例里有一条抓到了第一版的真错：`scrollTop 0` 与哨兵 `-1` 只差 1px，会被误认成程序化回显，因此补了负数哨兵分支。
- 剩余风险：①**未在运行中的 Eva 实测**。用户实例是普通 `npm run dev`，渲染层改动能经 `electron-vite` HMR 推过去、不需重启，但「流式过程中向上滚确实停住、回到底部又恢复跟随」还没有亲眼验证；决定性证据需要他同意重启为 `npm run dev:debug` 走 9222 CDP，分别派发 `WheelEvent` 与纯程序化 `scrollTop` 改动来分离验证两条路径。②监听只覆盖滚轮与触摸：拖动原生滚动条、PageUp/Home 只能靠「上报位置 ≠ 写入位置 ＋ 距离」兜住，逻辑成立但未实测。③`reengageThreshold = 24` 是估值，需按真机手感校准。④`isNestedScroll` 只要遇到可滚祖先就忽略该手势；若将来正文里出现没有 `overscroll-behavior: contain` 的嵌套滚动区会漏判（此时靠距离路径兜底）。⑤监听接线本身无测试：vitest 是 `environment: 'node'` 且 `include` 只收 `.ts`，仓库无 jsdom/@testing-library，本次不新增依赖，故只把判定逻辑抽成纯函数覆盖。
- 日期说明：本条按系统当前日期记录。本机时钟曾出现明显跳变（一度慢约 10 天后校准），因此不要仅凭条目日期推断改动先后。

## 2026-09-30：补充逐步执行成果物文档

- 新增：`docs/2026-09-30-今日更新说明.md`、`docs/2026-09-30-逐步执行与模型思考模式-开发记录.md`。
- 内容：前者说明“逐步”模式的启用方式、桌面与手机 ACP 的可见行为和速度取舍；后者记录连续思考的根因、单工具调度、显式关闭 reasoning、渲染边界、验证结果和剩余风险。
- 验证：文档内容已与 `857b35a` 中的 AgentRunner、Agent 配置、公开执行轨迹和测试结果保持一致。

## 2026-09-30：详细过程改为严格逐步执行，停止长段私有思考展示

- 影响文件：`src/main/agent-engine/agent-runner.ts`、`src/main/agent-engine/context.ts`、`src/main/ipc/agent.ts`、`src/main/ipc/public-execution-trace.ts`、`src/main/storage/agent-store.ts`、`src/renderer/components/agents/{AgentEditor,AgentManagementWorkspace,OutputFormatPanel}.tsx`、`src/renderer/components/chat/MessageBubble.tsx`、`src/renderer/lib/process-report.ts`、`src/shared/types/agent.ts`、`docs/2026-08-27-对话输出与界面体验更新.md`，以及相关单测。
- 问题：详细过程模式同时打开供应商 slow reasoning，界面容易长时间显示“模型原始思考中”；模型一次返回多个工具调用时，独立读取会批量并行，用户看不到清晰的“判断 → 一个操作 → 结果 → 再判断”节奏。
- 变化：①详细模式现在只表示公开步骤视图，不再请求或渲染 provider 私有 chain-of-thought；对可能默认开启思考的中转站显式下发 `reasoning: { enabled: false }`；②详细模式每个模型回合最多执行一个工具调用，额外调用不会静默执行，下一轮会收到明确的“未执行”提示并重新判断；③设置文案改为“逐步”，旧 `showThinking` 仅保留给没有 `processOutput` 的 legacy 直接调用；④公开轨迹新增单步执行阶段映射。
- 验证：窄测 `npx vitest run tests/unit/agent-runner-adaptive-budget.test.ts tests/unit/context.test.ts tests/unit/public-execution-trace.test.ts`（3 文件 / 70 项通过）；全量 `npx vitest run`（95 文件 / 661 项通过）；`npm run typecheck` 通过。`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 3 处 renderer 类型错误（`MessageList.tsx` 2 处、`TaskWorkspacePanel.tsx` 1 处）。随后补充了显式关闭 reasoning 的窄测（3 文件 / 100 项通过），全量复跑仍为 95 文件 / 661 项通过。
- 剩余风险：严格单步模式会牺牲独立只读调用的并行速度；模型仍可能不发送 `<eva-progress>` 计划/步骤标签，但真实工具调用和固定公开阶段不会被伪造为模型思考。

## 2026-09-29：补充今日更新成果物

- 新增：`docs/2026-09-29-今日更新说明.md`、`docs/2026-09-29-模型连接与公开执行轨迹-开发记录.md`。
- 内容：前者面向使用者说明手动模型名配置和公开执行轨迹的使用方式；后者记录实现边界、桌面与 ACP 数据流、回归约束、验证结果和剩余风险。
- 验证：文档内容已与当前 `SettingsDialog`、Provider profile、桌面执行时间线和 app-server/ACP 实现保持一致。

## 2026-09-29：模型连接支持手动填写模型名

- 影响文件：`src/renderer/components/settings/SettingsDialog.tsx`、`src/renderer/lib/provider-profile.ts`、`tests/unit/provider-profile.test.ts`。
- 问题：连接保存前的模型名只来自 `Fetch Models` 返回并勾选的列表；不提供模型列表接口的中转站无法选择模型，也就无法保存连接。
- 变化：模型配置面板新增必填 `Model name` 输入框；Fetch Models 改为可选发现功能。手动填写的模型名作为 `defaultModel` 保存，并在没有返回列表或未勾选该项时补进 `models`，因此聊天模型选择、Agent 模型访问和模型池都能使用。切换连接/供应商时会同步重置或回填该字段，避免沿用上一连接的模型。
- 验证：`npx vitest run tests/unit/provider-profile.test.ts tests/unit/config-store.test.ts tests/unit/providers.test.ts`（3 文件 / 38 项通过）；全量 `npx vitest run`（95 文件 / 660 项通过）；`npm run typecheck` 通过；web 类型检查未出现新增错误，仍只有既有的 `MessageList.tsx` 2 处和 `TaskWorkspacePanel.tsx` 1 处。
- 剩余风险：模型名由中转站约定，Eva 只保存并透传字符串，不会在保存时验证该模型是否真实存在；可用性仍需通过连接测试或实际请求确认。

## 2026-09-29：公开执行轨迹稳定化——阶段事件持久化与连续备注展示

- 影响文件：`src/main/ipc/public-execution-trace.ts`（新增）、`src/main/ipc/conversation.ts`、`src/main/services/app-server/server.ts`、`src/renderer/components/chat/MessageBubble.tsx`、`tests/unit/public-execution-trace.test.ts`、`tests/unit/chat-stream-store.test.ts`。
- 问题：AgentRunner 已经发出“判断是否调用工具、查看工具结果、汇总结果”等真实生命周期事件，但桌面流式 store 对 `thinking` 事件只设置 `isStreaming`、丢弃内容；因此用户看到工具行时仍无法稳定看到「判断 → 工具 → 结果 → 再判断」的公开链路。连续的时间线备注还会被 renderer 合并后只显示第一条。
- 变化：①桌面主进程和 app-server/ACP 仅把 allow-list 内的 runner 生命周期标记转换成固定中文公开备注，不转发任意模型思考文本；按本轮去重，桌面写入 `executionTimeline`，ACP 写入同源的 `turn/progress`，因此两条入口都能看到稳定阶段。②`processOutput: off` 不新增公开备注，保留既有隐私/显示偏好。③时间线组件对同一组中的每条备注逐条渲染，不再吞掉连续阶段。
- 验证：窄测 `npx vitest run tests/unit/public-execution-trace.test.ts tests/unit/chat-stream-store.test.ts`（2 文件 / 30 项通过）；全量 `npx vitest run`（95 文件 / 659 项通过）；`npm run typecheck` 通过。`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 3 处类型错误（`MessageList.tsx:446/457`、`TaskWorkspacePanel.tsx:413`），未由本次改动引入。
- 剩余风险：公开阶段是 runner 已知生命周期的摘要，不是模型私有推理；未命中的新 provider 文案会继续隐藏，若未来新增稳定阶段需显式加入 allow-list 与单测。

## 2026-09-28：回复质量第一批 —— 可读优先、收尾纪律、计划门槛（对标三家一手资料）

- 影响文件：`src/main/agent-engine/context.ts`（`buildOutputPresentationGuidance` 的 `base`、`detailed` 分支、新增收尾纪律一条）、`src/main/agent-engine/agent-runner.ts`（工具结束后的无工具最终汇总提示）、`tests/unit/context.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户要求 Eva 的回复「像 Codex / Claude Code / DeepSeek Harness 那样有条理」。我第一轮先凭印象给了四条建议，随后被一手资料**推翻两条**，所以本条把证据出处一并记录，避免以后再按印象改提示词。实查到的三家来源：
  - openai/codex @ main（HEAD `1cc7e236`，五个文件均过 blob SHA 校验）：`codex-rs/models-manager/prompt.md`、`codex-rs/models-manager/models.json`、`codex-rs/core/gpt_5_2_prompt.md`、`codex-rs/core/gpt-5.2-codex_prompt.md`、`codex-rs/core/templates/model_instructions/gpt-5.2-codex_instructions_template.md`。**常被引用的 `codex-rs/core/prompts/base_instructions/default.md` 不存在**；`developers.openai.com/codex/cli/` 与 `platform.openai.com/docs/codex` 抓取 403。
  - Claude Code：本机安装二进制即一手来源，`D:\npm_global\node_modules\@anthropic-ai\claude-code` v2.1.220（BUILD_TIME 2026-07-24、GIT_SHA `4073f595…`）；官方文档域名已 301 到 `code.claude.com`；第三方 prompt 合集的文件名标的是模型而不是 CC 版本。
  - deepseek-ai/deepseek-harness @ `master` `21638c56…`（2026-09-27）：`packages/todo/tool-todo/src/index.ts`、`packages/client/ui-chat/src/client/conversation-nodes/turn-process.ts`、`packages/bundle/*/cordis.patch.yml`。
- 变化：
  1. `base` 重写：开头即结论（第一句回答「发生了什么 / 查到了什么」，理由与细节在后，按可评估性排序而非按时间叙述）；**可读与简短是两回事且可读更重要，缩短靠取舍不靠压成碎片、缩写、`A -> B -> 失败` 箭头链，留下的内容写完整句**；标题/列表/表格只在承载真实结构时出现；一段一个意思、列表前留空行、表格只装可枚举的短事实；简单问题用散文回答。删掉原先把「findings / changes / verification / risks / next steps」列为默认小节的那句——它正是样板段落的来源。
  2. 新增「End-of-turn discipline」：做完之后提后续选项可以，动手前征求许可不行；收尾段落若是计划、开放问句、下一步清单或「我接下来会…」式承诺，而现有工具当场就能做完，必须先做完再收尾。
  3. `detailed` 档计划块**加门槛**：至少三个彼此独立、用户值得跟踪的步骤才开 `plan`，一两步或琐碎任务直接作答（三家一致：Codex「最容易的 25% 不用计划工具」、Claude Code「只有一个琐碎任务时别用」、dsh「trivial 单步任务跳过」）；同日「计划即承诺」那条保留不变。
  4. 步骤即时勾选（不得攒到末尾一次倾倒），并规定**没有任何 step 消费之前不得重发计划**——那是改口不是改版，会当场作废用户正在看的清单并把界面切成「已调整」。这两条直接来自实测到的 `e7f7ee14`：4 行计划刚发出就被 3 行计划顶掉。
  5. `agent-runner.ts` 的无工具最终汇总提示同步补上「靠取舍缩短、保留完整句与连贯散文、不要电报体碎片」——用户实际读到的那一版由这条指令产出，只写在系统提示词里会被它覆盖。
- 验证：窄测 `npx vitest run tests/unit/context.test.ts tests/unit/process-report.test.ts tests/unit/acp-event-mapping.test.ts tests/unit/app-server-acp.test.ts` → 4 文件 / **101 项通过**；新增用例 `pins the readability baseline that every agent shares`，并在 detailed 用例钉住 `at least three genuinely distinct steps`、`skip the plan block entirely`、`Tick each line as soon as it is finished`、`never as a second draft`；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 3 处（`MessageList.tsx:446/457`、`TaskWorkspacePanel.tsx:413`，渲染层本次未改）；全量 `npx vitest run` → **94 文件 / 654 项通过**，exit 0。
- 剩余风险：①措辞类改动只能靠概率收敛，没有硬保证；真正的判定要等真机跑同类任务对比，本次未做（用户实例是普通 `npm run dev`，注入新提示词需重启为 `npm run dev:debug`，未经同意不重启）。②`agent-runner.ts` 那条最终汇总提示**没有任何测试覆盖**（仓库无该常量的断言，构造 `AgentRunner` 成本高），它与 `base` 的一致性目前只靠人工维护——这正是本仓库缺「提示词快照门禁」的实例（dsh 把模型可见文本 pin 成 `snapshots/**/system-prompt.expected.md`，改文案 CI 就红）。③计划门槛的「三个步骤」阈值写死在提示词里，两步但每步都不轻的边界仍由模型自行取舍。④第一轮那两条被证据否决的建议（「固定小节骨架」「结尾禁掉方向菜单」）**未落地**，后来者不要按那个方向改。⑤已核实但尚未落地的两项：`path:line` 可点锚点（`isFilePathLikeCodeSpan` 的 `PATH_SHAPE` 不接受 `:`，markdown 链接走 `target="_blank"`，需改渲染层，且「跳到第 N 行」要先查 `setCurrentFile` 是否支持）；过程/正文分界改由 harness 派生而非依赖模型自觉写 `<eva-progress>`（dsh 的 `answerAnchorSeq: answer.finalNode.seq`），属架构级改动，需用户先定产品取向。

## 2026-09-28：计划清单卡在 0/N —— 提示词自相矛盾 + 界面「未逐项汇报」兜底

- 影响文件：`src/shared/plan-checklist.ts`、`src/renderer/components/chat/PlanChecklist.tsx`、`src/main/agent-engine/context.ts`、`tests/unit/process-report.test.ts`、`tests/unit/context.test.ts`、`tests/unit/acp-event-mapping.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户截图反馈「执行完了一个小计划并没有打勾，旁边的任务清单也是这样」，气泡与便签同时停在 `0/3`。排查结论：派生与解析链路无罪——把该轮落盘的 `progressUpdates` 行喂进 `buildPlanChecklist` 能正常推进，`TurnProgressProjector` 的 `item` 属性也照常命中。真实原因是模型发布了 `plan` 后**一条 `step` 都没发**：`context.ts:423` 的自适应回复约束写着「不要添加执行更新、发现、验证、风险和下一步，除非确实相关」，与 `detailed` 分支紧邻的「先出计划、再逐条 `step` 汇报」互相矛盾，模型按前者收声，于是一张清单永远 0 勾。
- 变化：
  1. `context.ts:423` 把该约束显式限定为「针对回复本身的段落，永不豁免下方 `<eva-progress>` 汇报规则」；`detailed` 分支新增一条「计划即承诺」：开了计划就要逐行汇报，调研与解释类工作同样算步骤（读相关文件、形成结论即是步骤），不打算逐行汇报就不要以计划开场。
  2. `PlanChecklist` 新增必填字段 `stepReportCount`——自当前 `plan` 块以来收到的 `step` 汇报数（越界计入 `overflowStepCount` 的同样计数），遇到新的 `plan` 块重置为 0（编号从那里重新开始）。
  3. `PlanChecklist.tsx` 在 `!streaming && stepReportCount === 0` 时把计数位从 `0/N` 改为「未逐项汇报」，条目保持未勾。复用既有 `.plan-checklist__count` 样式，无新增 CSS。
  4. 明确**不**做「按工具调用数自动打勾」：那是把执行证据伪造进清单，违反本文件「计划打勾必须有可指向的依据」与用户既定的反硬编码偏好。缺证据就如实显示缺证据。
- 验证：窄测 `npx vitest run tests/unit/process-report.test.ts tests/unit/context.test.ts tests/unit/acp-event-mapping.test.ts tests/unit/app-server-acp.test.ts` → 4 文件 / 100 项通过；新增 2 条派生用例（仅有 plan 时 `stepReportCount === 0` 且全未勾、发一条 step 后为 1；计划改版把计数重置为 0）与 2 条提示词断言（含「A plan is a commitment to the checklist」「never exempts the <eva-progress> reporting rules」）；`npm run typecheck` exit 0；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 3 处（`MessageList.tsx:446/457`、`TaskWorkspacePanel.tsx:413`），无新增；全量 `npx vitest run` → **94 文件 / 653 项通过**，exit 0。
- 剩余风险：①提示词是概率性约束，模型仍可能以计划开场却不逐行汇报——此时界面显示「未逐项汇报」而不是假的进度；②本条改动未做运行中 Eva 的实测（用户当前实例是普通 `npm run dev`，注入新提示词需重启为 `npm run dev:debug`，未经同意不重启）；③ACP 侧 `plan` 快照仍只按 `done` 派生条目状态，未把 `stepReportCount === 0` 传给终端，手机端暂时看不到「未逐项汇报」这一区分；④旧开放问题仍在：计划清单是否应从气泡移入任务便签（移除点 `MessageBubble.tsx:360-367`）。

## 2026-09-24：整理用户操作文档

- 影响文件：`docs/2026-09-24-ACP公网远程接入说明.md`、新增 `docs/2026-09-24-Eva长时间运行稳定性更新.md`。
- 变化：补充 Cloudflare Tunnel 的实际配置、`www.broccolitrue.cloud` 示例、502/健康检查方法、手机 ACP 参数，以及今天自动启动、原子状态写入、PTY 超时中断和验证结果。
- 验证：文档内容与当前 App Server 配置、测试命令和项目工程记忆保持一致；本次仅修改 Markdown 文档。

## 2026-09-24：长运行稳定性第一批——自动启动、退出清理与原子检查点

- 影响文件：新增 `src/main/storage/atomic-file.ts`、`tests/unit/atomic-file.test.ts`；修改 `src/main/storage/{task-run-store,runtime-run-store,runtime-kernel-store,long-term-memory-store,memory-agent-queue-store}.ts`、`src/main/ipc/app-server.ts`、`src/main/index.ts`、`src/shared/types/automation.ts`、`src/renderer/components/settings/AppServerPanel.tsx`、`src/renderer/lib/ui-copy.ts`、`tests/unit/ipc-contract.test.ts`、`docs/project-memory/{ARCHITECTURE,REGRESSION-GUARDS}.md`。
- 问题：App Server 只能手动启动，Eva 重启后公网入口会消失；主进程退出没有显式关闭 App Server；三类 Agent OS 检查点直接覆盖 JSON，崩溃或断电可能留下截断文件。
- 变化：新增 `autoStart` 偏好与 Settings 开关；主进程在 IPC 注册完成后用与手动按钮相同的配置读取函数启动 App Server，并在 `before-quit` 关闭它；任务、运行目录、运行内核、长期记忆和记忆队列状态统一改用临时文件 + 重命名写入，并保留 Windows 文件锁重试。
- 验证：`npm run typecheck` 通过；窄测 `npx vitest run tests/unit/atomic-file.test.ts tests/unit/ipc-contract.test.ts tests/unit/runtime-run-store.test.ts tests/unit/runtime-kernel-store.test.ts tests/unit/storage.test.ts --reporter=dot`（5 文件 / 32 项通过）。
- 剩余风险：`autoStart` 默认关闭以保留现有行为，用户需在 App Server 设置中开启；ACP 的远程 turn 仍使用进程内 AgentRunner，桌面进程异常退出时只能把运行标为中断，尚未实现远程 turn 的完整断点续跑。

## 2026-09-24：长运行稳定性补丁——PTY 超时实际中断命令

- 影响文件：`src/main/services/terminal-service.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：PTY 超时路径只移除回调并返回 `exitCode: -1`，共享 shell 中的原命令仍然运行，下一次工具调用可能与它并行写入同一个终端。
- 变化：超时先发送 Ctrl+C，再清理回调并返回超时结果；PTY 已退出时忽略中断写入错误。
- 验证：全量测试与类型检查通过；仓库尚未有可注入 node-pty 的独立 PTY 单测，仍需真机长命令验证。

## 2026-09-24：Cloudflare Tunnel 反向代理模式

- 影响文件：`src/main/services/app-server/transport.ts`、`src/main/services/app-server/server.ts`、`src/renderer/components/settings/AppServerPanel.tsx`、`src/renderer/lib/ui-copy.ts`、`tests/unit/app-server-transport.test.ts`、`docs/project-memory/{ARCHITECTURE,REGRESSION-GUARDS}.md`。
- 问题：Cloudflare Tunnel 已经负责公网 TLS 时，Eva 仍把回环模式当成“只能本机”，不展示公网 WSS 地址，用户容易误填本地证书或把隧道源配置成不存在的 HTTPS 服务。
- 变化：回环监听现在可填写 `publicBaseUrl`；Eva 继续监听本机 HTTP，但状态对外生成 `https://`/`wss://` 基址，公网基址存在时强制 Bearer Token。直接非回环监听仍要求 Eva 自己读取证书和私钥。
- 验证：`tests/unit/app-server-transport.test.ts` 覆盖回环隧道地址、HTTPS 校验和本地/公网基址派生；随后全量测试通过。
- 剩余风险：Cloudflare Tunnel 的源服务仍需指向 Eva 实际固定端口（例如 `http://127.0.0.1:8787`），隧道进程本身需配置为系统服务并自动重启。

## 2026-09-24：ACP 增加可选公网 HTTPS/WSS 入口

- 影响文件：`src/main/services/app-server/server.ts`、新增 `src/main/services/app-server/transport.ts`、`src/main/ipc/app-server.ts`、`src/shared/types/automation.ts`、`src/renderer/components/settings/AppServerPanel.tsx`、`src/renderer/lib/ui-copy.ts`、`scripts/acp-smoke.mjs`、`docs/2026-09-24-ACP公网远程接入说明.md`；新增 `tests/unit/app-server-transport.test.ts`。
- 问题：ACP 门面已经完成，但 App-Server 固定监听 `127.0.0.1`，手机只能通过 `adb reverse` 或网络代理接入，无法直接使用公网 `wss://` 地址。
- 变化：默认仍为回环 HTTP；监听地址改为可配置。非回环地址自动启用 HTTPS，要求公网 HTTPS 基址、PEM 证书和私钥，远程模式强制 ACP Bearer Token，并让远程 `/health` 也经过鉴权。状态契约新增 `scheme`、`baseUrl`、`rpcUrl`、`acpUrl`，ACP 地址在本机模式为 `ws://`、远程模式为 `wss://`。Settings 增加监听地址、公网基址、证书和私钥字段；`acp-smoke.mjs` 增加 `--url ws(s)://.../acp`。
- 验证：`npm run typecheck` 通过；`npx vitest run` 全量 **93 文件 / 650 项通过**；`npm run build` 通过；新增传输配置测试 4 项通过。`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 `MessageList.tsx` 2 处和 `TaskWorkspacePanel.tsx` 1 处类型错误。
- 剩余风险：公网可达性仍需要用户配置 DNS、路由器/防火墙端口转发或云反向代理，以及受信任的 TLS 证书；Eva 没有内置公网中继或 NAT 穿透服务。当前远程模式只提供 HTTPS/WSS 传输，不支持明文公网 `ws://`。

## 2026-09-23：Eva 成为 ACP agent（WebSocket 门面），手机终端可直连驱动一轮对话

- 影响文件：新增 `src/main/services/app-server/rpc-connection.ts`、`src/main/services/app-server/acp/{protocol,event-mapping,connection,index}.ts`、`scripts/acp-smoke.mjs`；改动 `src/main/services/app-server/server.ts`、`protocol.ts`（`TURN_PROGRESS: 'turn/progress'`、`-32002` 等码）、`sse-hub.ts`（`subscribe(handler, {conversationId, topic})` 与 SSE 解耦）、`src/main/services/tool-approval-policy.ts`（`setApprovalRelay` / `rejectAllPendingApprovalsForConversation`）、`src/main/ipc/conversation.ts`（改用投影器，行为不变）、`src/main/ipc/app-server.ts`（`appServer` 配置逐字段合并并透传 `preferredPort`/`acpRequireAuth`）；测试新增 `tests/unit/rpc-connection.test.ts`、`tests/unit/acp-event-mapping.test.ts`、`tests/unit/app-server-acp.test.ts`，扩 `tests/unit/tool-approval-policy.test.ts`。
- 问题：用户在手机自写了 ACP 终端（Dart），需要 Eva 能以 ACP 被连上。核对源码后的结论：Eva **不是** stdio-only——它已把 JSON-RPC 跑在 loopback HTTP 上（`POST /v1/rpc` + `GET /v1/events`），因此不需要 bridge 进程，缺的是传输与语义门面。绑定地址是硬编码 `127.0.0.1`（`AppServerStatus.loopbackOnly: true`），网络路径按 `adb reverse tcp:PORT tcp:PORT` 走（连接落在 PC 本机，故 loopback 监听够用；绑 `127.0.0.1` 时 Tailscale 反而不通），不引入任何对外监听。四处会直接让联调失败：①终端只有 WS 一种 transport 且要求响应与通知走同一条入站流，而 `SseHub` 绑死 `ServerResponse`；②`turn/start` 把 `<eva-progress>` 标记**原样**广播（剥离状态机在 `conversation.ts`，不在 `AgentRunner` 内），手机端会看到裸标签；③审批卡片唯一出口是 `window.webContents.send`，手机既看不到也答不了，run 会卡在 `presentApproval` 队列；④`thread/start` 不传 `permissionLevel` 会落到 `full-access` 默认档。
- 变化：
  1. `RpcConnection`：一条连接**一个串行写队列**，response / notify / 自发 request 三类出站报文同队出口（结构上排除“响应与通知分叉”）；两个 id 命名空间（入站 id 原样回带、出站带 `eva:` 前缀）；`-32700/-32600/-32601` 就地回答；`write` 抛错时关连接而不是抛回 socket 回调；close 时未决 request 全部 reject。只认对象↔frame，不 import `ws`，单测直接喂字符串。
  2. `/acp` 挂在既有 http server 的 `upgrade` 上（`noServer` + `perMessageDeflate:false` + 1MiB `maxPayload`）：只服务 `/acp`，其他路径拒绝并销毁 socket；不回填 `Sec-WebSocket-Protocol`；binary frame 收下不解析。`acpRequireAuth`（默认 true）控制 `authorization: Bearer <token>`；关掉时带 `Origin` 的升级一律拒绝（Dart 终端不发 Origin，浏览器必发）。HTTP 两条路径的 token 校验完全未动。
  3. ACP 门面：`initialize` 回 `{protocolVersion:1, agentCapabilities:{loadSession:false, fs:{readTextFile:false,writeTextFile:false}, terminal:false}, authMethods:[], agentInfo:{name:'eva',title:'Eva',version}}`（version 由 `startAppServer` 注入 `app.getVersion()`，门面不 import electron）；`session/new` 把 `cwd`→`workspacePath` 且强制 `permissionLevel:'workspace'`、非空 `mcpServers` 报 `-32602`；`session/prompt` 先 `hub.subscribe(..., {conversationId, topic:'turn'})` 再 `TURN_START`，回 `{stopReason:'end_turn'|'cancelled'}`；`session/cancel` 按通知处理并转 `turn/interrupt`。`sessionId === conversationId`；`session/load`/`resume`/断线重放不实现（capability 已声明 false）。
  4. 进度与汇报：`turn/start` 内用 `TurnProgressProjector`（`src/main/ipc/progress-protocol.ts`，桌面 `conversation.ts` 同一实现、同一分片规则）剥离 `<eva-progress>`，产出新事件 `turn/progress` 并写出与 `publishProgress` 同形的落盘行（`progressKind`/`progressItem`）——手机端触发的 turn 在桌面刷新后仍能重建打勾清单。ACP 侧计划快照每次全量重发，`in_progress` 只给第一个未勾项、`priority` 恒 `medium`，`overflowStepCount` 以 `agent_thought_chunk` 承载；`src/shared/plan-checklist.ts` 的 `splitPlanLines`/`buildPlanChecklist` 是两端共同派生源（`src/renderer/lib/process-report.ts` 改为 re-export，因 `tsconfig.node.json` 不含 renderer）。
  5. 审批归属：“谁发起本轮，谁拥有本轮审批”。`createLocalToolApproval` 的窗口投递改为可注入 relay；`session/request_permission` 选项 `allow_once`/`allow_always`/`reject_once`，`_meta` 带 `approvalId`/`toolName`/`category`/`summary`/`detail`/`arguments`，`allow_always`→`rememberScope:'session'`，回包异常或 `cancelled`→拒绝。relay 缺席且无窗口、卡片送达失败、连接断开（`rejectAllPendingApprovalsForConversation` + 中断在途 turn）三条路径一律按**拒绝**，任何网络路径都不 auto-approve。一直空转的 `EVENT_TYPE.TURN_APPROVAL_REQUEST` 启用。
  6. 与桌面对齐：app-server 的 turn 把 `AgentRunner` 登记进 `activeRunRegistry.forKind('chat')`（构造后同一段同步代码内登记，释放只释放自己那份句柄），双跑守卫查同一个槽；历史窗口从 `getMessages` 全量改为 `getRecentMessages(threadId, 80)`；assistant 落盘补 `progressUpdates`/`toolCalls`/`providerId`/`usage`/`timing`/`finishReason`；`turn/start` 不向窗口推 `CHAT_STREAM {type:'progress'}`（会把 `isStreaming` 置真而无人清除）。
  7. 端口与状态：`resolveListenPort` 先试 `preferredPort`（1024–65535 且空闲）再回落 `findFreePort(49152,60999)`，`adb reverse` 才有稳定端口；`status.acp = {enabled, path, requireAuth, connections}`，Settings 面板据此显示 `ws://127.0.0.1:<port>/acp` 与 adb 提示（见同日另一条）。
  8. `scripts/acp-smoke.mjs`：与手机终端同构的最小 ACP 客户端——`initialize`→`session/new`→一次 `session/prompt`，逐条打印 `session/update`，`--approve` 否则 `reject_once`，任何协议偏差（坏 envelope、缺 sessionId、error 回包、idle 超时）非零退出；token 只从 `--token`/`EVA_ACP_TOKEN` 读且从不打印。
- 与批准方案的偏差：①未单独建 `acp/plan-projector.ts` 与 `acp/session-registry.ts`，映射收在纯函数 `acp/event-mapping.ts`、会话态收在 `acp/connection.ts`；②`session/new` 用 `permissionLevel:'workspace'` + `workspacePath`，未走 `granted-folders` + `fileAccessGrants`（该档的 grants 由用户在界面勾选，网络侧不自填白名单），`networkPermissionLevel` 只对 HTTP 调用方显式传来的 `granted-folders` 放行；③进度以新事件 `turn/progress` 广播并直接落盘，不推 `CHAT_STREAM`；④落盘 assistant 行含 `toolCalls` 但本仓库无 `role:'tool'` 行，故手机端工具明细在桌面只作展示、不回填模型上下文。
- 验证：`npm run typecheck` 无错误；`npx tsc -p tsconfig.web.json --noEmit` 仍只有既有 3 处未提交工作报错（`MessageList.tsx:446/457`、`TaskWorkspacePanel.tsx:413`，非本次改动）；`npx vitest run` 全量 **92 文件 / 646 项通过**（exit 0）。窄测 `rpc-connection`(19) / `acp-event-mapping`(36) / `app-server-acp`(18) / `app-server`(4，SSE 封装未改而通过) / `tool-approval-policy`(24)。`app-server-acp.test.ts` 用真实 `http.createServer` + 真实 `ws` 客户端覆盖：握手、未 `initialize` 时的 `-32002`、权限档、MCP 拒绝、流式与 `stopReason`、失败收尾、审批往返（含“抢在登记前回填仍能命中”“relay 优先于 null 窗口”“断线即拒且中断”）、`session/cancel`、只服务 `/acp`、bearer 必检、auth-off 时的 `Origin` 拒绝、binary 忽略、坏帧不断链、fan-out 不串会话。评审轮修掉三处缺陷：`settlePending` 把「带非对象 `error` 的回包」当成功结算（垃圾回包可凭空满足一次审批）；`toolCallTitle` 不读 `query` 且 `??` 链会被空串字段挡住（`web_search`/`search_code` 只显示裸标签）；收尾快照重发一次 overflow thought。注：同日 Settings 一条记录的「91 文件 / 627 项」是当时快照，其时 `app-server-acp.test.ts` 仍未通过，以本条 92/646 为准。
- 剩余风险：① **真机端到端已对运行中的 Eva 跑通**（2026-09-24，`npm run dev:debug` 实例、产物含本条改动，App-Server 监听 `127.0.0.1:8787`）：`initialize` 握手→`session/new`→三轮 `session/prompt` 全部 `stopReason=end_turn`、`acp-smoke` 退出码 0；覆盖纯问答、带 `tool_call`/`tool_call_update` 的工具流、以及多步 turn 的 `plan` 快照逐次全量重发（勾选状态推进）并有**两次 `session/request_permission` 经同一条 WS 回填 `allow_once`**（`execute_command`）。删探针数据前读 `message-pages/page-000001.json` 复查落盘：ACP 触发的 assistant 行带 `progressUpdates`（plan×2 + step×2，step 含 `item`）、`toolCalls`×2、`usage`、`timing`、`finishReason`，形状与桌面发起的会话一致（`12e9c2f8`/`5afbfda9` 同样是 `progressKind` 中间行 + 一条带 `progressUpdates` 的收尾行），故「桌面端同一会话刷新后清单仍可重建」成立。把 `acpRequireAuth` 置 false 并重启服务后，**不带 token 直连同样握手成功并 end_turn**，即手机终端当前形态可用。仍待做：`adb reverse tcp:8787 tcp:8787` + 手机 ACP 终端实机联机（PC 侧同构路径已由 `acp-smoke` 覆盖）；②双跑守卫仍有残余窗口：`AgentRunner` 构造之前那段 await（读会话、取 agent 配置）不在同一同步段内，两个并发请求仍可双双通过守卫，只是第二个在登记时会被自己人的槽位挡成一次报错（不再交错写同一份历史，但报错而非排队）；③`session/update` 无重放，断线后终端必须重开 session；④`acpRequireAuth=false` 只应存在于联调期，收尾须恢复默认 true——**当前用户 `config.json` 里它就是 false**（本次为「终端凭据解析还没落地」而改，且重启服务后重新生成了 bearer token），关掉后仅剩的两道闸是 loopback 监听与「带 `Origin` 的升级一律拒绝」；⑤客户端 `fs/*`、`terminal/*` 明确不做，将来要接“由客户端提供文件”的场景须重估反向调用死锁面。

## 2026-09-23：Settings 暴露并可配置 ACP 入口（固定端口 + 鉴权开关 + 三语文案）

- 影响文件：`src/renderer/components/settings/AppServerPanel.tsx`、`src/renderer/lib/ui-copy.ts`、`src/shared/ipc-contract.ts`、`src/preload/index.ts`、`src/main/ipc/system.ts`（仅 `RENDERER_CONFIG_KEYS` 增加 `appServer`）、`tests/unit/ipc-contract.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。未改动 `src/main/services/app-server/**` 与 `src/main/ipc/app-server.ts`。
- 问题：ACP 服务已落地，但界面上看不到入口也没有配置点——手机终端要连的 `ws://127.0.0.1:<port>/acp` 只能在 `adb reverse` 之前手查端口，而 `preferredPort` / `acpRequireAuth` 只能手改 `config.json`；且 `appServer` 键不在 renderer 配置白名单里，面板即使去读也会被 `assertRendererConfigKey` 拒绝。
- 变化：
  1. `AppServerPanel` 读 `window.eva.config.get/set('appServer')`（沿用 `environmentRules`/`automation` 已有的通用配置路径），新增固定端口数字框（留空=由 Eva 在 49152–60999 选空闲端口；越界或非整数只报错不落盘，失焦/回车提交）与「ACP 需要 Bearer token」勾选；勾选关闭时把警告文案升格为琥珀色告警块，内容与实际行为一致：关闭后本机任意进程可直连，带 `Origin` 头的升级仍被拒，仅用于调试还不能发 `Authorization` 的客户端。
  2. 运行中且 `status.acp.enabled` 时展示 `ws://<host><acp.path>`（端口取实际监听端口，可复制）、`adb reverse tcp:{port} tcp:{port}` 一行提示、ACP 连接数与鉴权状态徽标；端口被占用回退时另给一条「固定端口 X 已占用，实际使用 Y」提示。
  3. 契约同步：`IpcContract` 的 `APP_SERVER_GET_STATUS/START/STOP` 结果由内联对象改为复用 `AppServerStatus`（此前缺 `acp`，与 main 实际返回不一致），`preload` 的 `getStatus` 也走 `invokeContract` 而非裸 `ipcRenderer.invoke`；`appServer` 加入 renderer 配置白名单（只含一个端口与一个布尔，无凭据）。
  4. 新文案按仓库约定齐 en/zh/ja，`ui-copy.ts` 的 `satisfies` 约束同步加 `appServer: Record<string, string>`。
- 验证：`npx vitest run tests/unit/ipc-contract.test.ts`（4 项通过，新增 2 项覆盖状态契约携带 `acp` 与 `DEFAULT_APP_SERVER_CONFIG.acpRequireAuth === true`）；`npm run typecheck`（`tsconfig.node.json`）无错误；`npx tsc --noEmit -p tsconfig.web.json` 仍只有既有 3 处未提交报错（`MessageList.tsx:446/457`、`TaskWorkspacePanel.tsx:413`，非本次改动）；`npx vitest run` 全量 91 文件 / 627 项通过。
- 剩余风险：①面板既有说明段仍是硬编码中文，本次只把**新增**标签接进 `uiCopy`，英文/日文界面下这块会中英混排。②端口与鉴权设置只在下次 `startAppServer` 时生效，界面用文案提示，未加「一键重启」按钮。③无组件测试框架，新面板分支（回退提示、越界校验、告警块）只有类型与源码级证据，未做真机渲染验证。④`preferredPort` 越界时 main 会静默回落到随机端口，界面据实际端口给出提示但不阻止保存。

## 2026-09-23：执行计划改为可打勾清单（气泡与右侧任务便签同源）

- 影响文件：`src/main/ipc/progress-protocol.ts`、`src/main/ipc/conversation.ts`、`src/shared/types/conversation.ts`、`src/main/agent-engine/context.ts`、`src/renderer/lib/process-report.ts`、新增 `src/renderer/components/chat/PlanChecklist.tsx`、`src/renderer/stores/use-chat-store.ts`、`src/renderer/lib/collapse-tool-history.ts`、`src/renderer/components/chat/MessageBubble.tsx`、`src/renderer/components/tasks/TaskWorkspacePanel.tsx`、`src/renderer/index.css`、`tests/unit/progress-protocol.test.ts`、`tests/unit/process-report.test.ts`、`tests/unit/collapse-tool-history.test.ts`、`tests/unit/chat-stream-store.test.ts`、`tests/unit/context.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户拿截图问「这个执行计划不是应该出现在旁边的任务便签吗，然后执行一个打勾一个」。当时的 `plan` 块只是一段多行文本，`step` 汇报不指向任何条目，因此界面**没有可信依据**把某条 step 归给某个计划项——只能按出现顺序猜，一旦模型乱序、重复或补发步骤就会打错勾，计划也就只能当正文铺在气泡里，无法作为进度跟踪。
- 变化：
  1. 协议扩展：`<eva-progress kind="step" item="N">` 的 `item` 即该步完成的计划行号（1 基，按 plan 块自身行序）。提取正则改为**先捕获整个属性袋再分别读 `kind`/`item`**，属性顺序无关，`<eva-progress item="2" kind="step">` 不再因为顺序而整条被丢弃；两个 strip 正则本就容忍任意属性袋，补测确认反向顺序也不会把标记漏进最终回复。缺失或 `item<=0` 视为无编号，未知 `kind` 值现按 `thinking` 渲染（旧行为是整条丢弃）。
  2. 类型与落盘：`ProgressUpdate.item?`、`ChatMessage.progressItem?`、`ChatStreamEvent.progressItem?`；`publishProgress(kind, content, item?)` 用条件展开写三个载体（持久化行、`CHAT_STREAM` 事件、内存 `progressUpdates`），无编号时不写 `undefined` 键。落盘仍是既有的 plan/step 行，所以刷新后清单可完整重建。
  3. 派生层（纯函数，`process-report.ts`）：`splitPlanLines` 逐行剥掉模型自带的 `-`/`1.`/`（1）` 等标记；`buildPlanChecklist` 规则为「plan 行 = 条目 → step 的 `item` 若在范围内且未勾则勾它，否则消费下一个未勾项 → 无未勾项可消费则计 `overflowStepCount` → 第二个 plan 块视为改版：`revised = true` 并重置清单」。没出现过 plan 时返回 `undefined`。`buildProcessFeed` 暴露同一份 `checklist`。
  4. UI：新增 `PlanChecklist` 组件，三态图标（done `#059669` 对勾 / active `#7c3aed` 旋转，**仅流式中才有 active** / pending `#d4d4d8` 空心），序号由界面生成并 `aria-hidden`，头部 `n/total` 计数与「（已调整）」标注，底部「另有 N 步汇报在计划之外」。回复气泡里替换原计划文本卡（`renderItemText` 仍走 `ProgressMarkdown`，保持「计划与正文同字号同偏好」），右侧任务便签的 plan 视图挂同一组件。便签在 `isStreaming` 时只取本轮 live `progressUpdates`，否则取最近一条带 `progressUpdates` 的 assistant 行——避免上一轮已完成态冒充本轮进度。CSS 新增 `.plan-checklist*`，并让气泡宿主框内的标题延续 violet-600 强调色。
  5. 提示词（`detailed` 分支）：计划每行即一个条目且由界面编号（示例改为不带编号，明令「do not add your own numbering」）；step 必须写成 `<eva-progress kind="step" item="N">` 且 `item` 为它刚完成的行号；工作偏离计划时改发新 plan 块（清单重置、编号从新块起）；「不得靠复述计划打勾，只有 step 汇报能完成一条」。
- 验证：窄测 `npx vitest run tests/unit/progress-protocol.test.ts tests/unit/process-report.test.ts tests/unit/collapse-tool-history.test.ts tests/unit/chat-stream-store.test.ts tests/unit/context.test.ts`（5 文件 / 88 项通过）；`npx vitest run` 全量 89 文件 / 560 项通过（较上一批 +14 项）；`npm run typecheck`（`tsconfig.node.json`）无错误；`npx tsc -p tsconfig.web.json --noEmit` 仍只有既有 3 处未提交工作报错（`MessageList.tsx:446/457`、`TaskWorkspacePanel.tsx:413`，行号因本次插入而位移，非本次改动）。新增测试覆盖：`item` 提取与缺省/非正数、属性任意顺序、反向顺序的 strip、`splitPlanLines` 标记剥离、显式 item 乱序打勾、缺 item 顺序消费、stale/越界 item 回落、无未勾项时 `overflowStepCount`、plan 改版重置并置 `revised`、`progressItem` 经 `collapseToolHistoryMessages` 与 store 的往返、feed 与便签同源、detailed 提示词新契约。渲染证据用 dev server 独立探针页（临时 `src/renderer/checklist-probe.{html,tsx}`，加载真实组件与 `index.css`，**用后已删除**）：a11y 快照确认四种状态文案与计数（进行中 1/3、改版后 1/2 且标题含「已调整」、2/2 加「另有 1 步汇报在计划之外」、全部完成 2/2）、序号 1..n 存在且不进无障碍树；`getComputedStyle` 实测三态图标色为 `rgb(5,150,105)`/`rgb(124,58,237)`（`animation-name: spin`）/`rgb(212,212,216)`、气泡宿主标题 violet 而便签宿主 zinc、计划框保留 `2px solid #ddd6fe` 左边与 `rgba(245,243,255,.5)` 底、done 条目仅降为 `#71717a` 不加删除线。
- 剩余风险：①`item` 仍由模型自觉提供，缺失/越界/重复只会退化为「下一个未勾项」，即清单可能不准但不会卡住。②计划块同时出现在气泡与便签两处（同源派生，不会互相矛盾）；若用户要求只保留便签，删除 `ProcessReportsView` 里的 `PlanChecklist` 分支即可。③模型不发 plan 的轻量轮次没有清单（与「不发无新信息 step」一致），仍回落到旧的 plan 文本卡或无。④旧会话只有 plan/step 行而无 `progressItem`，只能按顺序消费。⑤无组件测试框架且 in-app browser 无可见视口（`take_screenshot` 报 `viewport=0x0`），像素级观感、暗色主题与该智能体字号偏好下的行高未实测；真机 CDP 仍未复测（应用在跑但无 9222 端口，未重启用户在用的应用）。

## 2026-09-23：失败轮次可读并可原地重试（原因必须写在会被显示的那一行）

- 影响文件：`src/main/services/provider-request-diagnostics.ts`、`src/main/services/assistant-turn-content.ts`、`src/main/agent-engine/agent-runner.ts`、`src/renderer/components/chat/ChatPanel.tsx`、`src/renderer/components/chat/MessageBubble.tsx`、`src/renderer/components/chat/MessageList.tsx`、`src/renderer/stores/use-chat-store.ts`、`tests/unit/provider-request-diagnostics.test.ts`、`tests/unit/agent-runner-adaptive-budget.test.ts`、`tests/unit/chat-stream-store.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：三条。①用户看到的失败提示永远是同一句通用文案，真实原因（连不上/限流/鉴权失败/模型名不存在）看不到。根因是链路两侧的契约相反：`userFacingRunError` 只保留错误字符串的**第一行**（落盘的「未完成」提示与界面横幅都只吃这一行），而 `formatProviderRequestFailure` 把供应商原始英文放在第一行、把中文 `排查建议` 排在末尾，于是每条供应商失败都塌缩成通用句，写好的建议没有任何用户能看到。②runner 里剩下的失败文案仍是英文（空回复诊断、同一执行器二次启动守卫、"工具跑完但模型没给最终答案"），落在中文界面上不可读。③失败/停止后唯一的补救是重新手打同一句提示词，而 `regenerateFromMessage` 只回填正文、不回填该轮的文档附件与引用图，重试等于把附件丢掉。附带：`MessageBubble` 有一个从未被读取的 `executingTools` prop（真实可见性一直由 `isStreaming` 决定），`actionCopy` 里 `remove`/`confirm` 两对文案没有渲染点。
- 变化：
  1. `provider-request-diagnostics.ts` 新增 `FAILURE_GUIDANCE` 表，按 `ProviderError.code`（`network`/`timeout`/`auth_failed`/`rate_limited`/`model_not_found`/`invalid_request`/`unknown`）给出 `{headline, advice}`；返回值改为「中文原因 + 下一步」打头，供应商原始文本与 `[Request diagnostics: source=…; phase=…; baseUrl=…; code=…; status=…; retryable=…]` 依次排在后面。诊断信息一条没少，只是不再占据会被显示的那一行。
  2. `assistant-turn-content.ts` 的 `userFacingRunError` 行为不变，补文档注释把契约写死：**只有第一行会进界面**，所以原因与下一步必须在第一行；固定通用句只作为 runner 之外抛出的兜底。
  3. `agent-runner.ts` 四处失败文案改为中文「原因 + 下一步」：`describeEmptyResponse`（`模型 X 未返回可见答案（finish reason=…；输出 N tokens；N 字符为隐藏思考）` 加 length/思考/图片/默认四种针对性建议）、空回复重试补充说明、`:1134` 工具已完成但无最终答案、`:297` 同一执行器二次启动守卫。
  4. `ChatPanel.tsx` 错误横幅只显示第一行（`error.split('\n', 1)[0]`），完整文本放 `title`，长诊断不再撑开界面。
  5. `MessageBubble.tsx` 新增 `showActions`（流式中与「停止后留存副本」为 `false`：它们的 `id` 是合成的 `streaming-*`，引用/复制/收藏会指向不存在的持久化行）与 `canRegenerate`，并加「重试本轮」按钮；删掉 `executingTools` prop 与 `remove`/`confirm` 死文案。
  6. `MessageList.tsx` 计算 `latestReplyMessageId`（`renderableMessages` 倒序第一条 assistant），只给它 `canRegenerate`。
  7. `use-chat-store.ts` 的 `regenerateFromMessage` 在回填正文之外一并回填 `referenceImages` 与 `documentAttachments`。
- 验证：窄测 `npx vitest run tests/unit/provider-request-diagnostics.test.ts tests/unit/agent-runner-adaptive-budget.test.ts tests/unit/chat-stream-store.test.ts tests/unit/assistant-turn-content.test.ts`（4 文件 / 76 项通过）；`npx vitest run` 全量 89 文件 / 546 项通过（exit 0）；`npm run typecheck`（`tsconfig.node.json`）无错误；`npx tsc -p tsconfig.web.json --noEmit` 仍只有既有 3 处未提交工作报错（`MessageList.tsx:446/457` 滚动恢复、`TaskWorkspacePanel.tsx:404` 面板名，均非本次改动）。落盘文案链路用独立探针（`npx esbuild` 打包 `provider-request-diagnostics` + `assistant-turn-content` 后跑真实 `classifyError` 组合）实测输出：`本次回复未完成：无法连接模型服务。检查该连接的 baseUrl、代理与 DNS 设置；…`、`…模型服务触发限流。…`、`…模型服务拒绝了鉴权。…`、`…模型服务拒绝了本次请求。…`；探针产物目录 `tmp/failure-copy` 用后已删除。渲染层未做真机验证：本机应用在跑但无 CDP 端口（9222 拒绝、5173 为 200），且未重启用户在用的应用；改用 dev server 侧证据——`/components/chat/MessageBubble.tsx`、`/components/chat/MessageList.tsx` 编译通过且含新属性。
- 剩余风险：①新文案只对**新的**失败轮次生效，历史落盘行仍是旧英文，不做数据迁移。②`network` 与 `timeout` 的分档依赖异常带 `code`；不带 code 的原始异常落 `unknown` 档。③仓库无 @testing-library、聊天组件零组件测试，「重试本轮」按钮的渲染与 gating 只有类型与源码级证据，需下次真机验证顺带确认。④重跑一轮会删除该轮提示词起的所有消息（设计上的破坏性操作），因此入口只挂在最新一条持久化回复。⑤非聊天路径仍有英文失败串（`goal-planner.ts:156/199`、`team-orchestrator.ts:119/264`、`tool-dispatch.ts` 若干），用户可见度低，本次未纳入。

## 2026-09-23：流式时效四项——自适应排空、首字不被供应商请求挡住、timing 上实时行、死状态清理与停止后文本留存

- 影响文件：新增 `src/renderer/lib/stream-reveal-queue.ts`、`tests/unit/stream-reveal-queue.test.ts`，修改 `src/renderer/hooks/use-streaming.ts`、`src/renderer/components/chat/MessageBubble.tsx`、`src/renderer/components/chat/MessageList.tsx`、`src/renderer/stores/use-chat-store.ts`、`src/renderer/index.css`、`src/shared/types/conversation.ts`、`src/main/agent-engine/agent-runner.ts`、`tests/unit/chat-stream-store.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：四项独立但都落在「回复→渲染→响应」的时效链上。①逐字队列每个 tick 只放**一个字符**（`CHARACTER_INTERVAL_MS = 42`），与积压量无关：几千字的回复要几分钟才吐完，`done` 还得排在队尾等它；同时 Streamdown 自身还带一层按 token 的 `animated={{...}}` 淡入，同一个字符被动画两次——慢，而且抖。②首个模型请求之前 `await ensureProviderPricing(provider.id)`：那是一次对供应商计价接口、没有 deadline 的 HTTP 请求，纯粹为了补齐成本数字，却挡在「发送→首字」的关键路径上。③`done` 事件带着 `timing` 到 renderer，但 store 追加实时 assistant 行时不写这个字段，所以一轮跑完看不到「总耗时/首响应/模型/工具」，必须等 `refreshConversation` 落地或切会话。④`streamingByConversation` 上的 `status: string` 与 `lastActivityAt` 在渲染层**没有任何读取点**，却在 12 处事件分支里被赋中英文混杂的样板文案（`'Running xxx...'`、`'模型正在思考...'`、`'已停止'`）——死状态，且在「进程更新必须中文」改造后是英文泄漏源；`ChatMessage.executionTrace`/`ExecutionTraceEntry`/`execution_trace` 事件同理已整体废弃。同一条 `abortStream()` 还把整份 stream reset 成 idle（含 `content`），而取消轮次的落盘行要等 run unwind 之后才写，结果用户已读到的文字随气泡立刻消失。
- 变化：
  1. 队列从 `use-streaming.ts` 的内联实现抽成独立模块 `src/renderer/lib/stream-reveal-queue.ts`（可单测、按会话隔离、`setRevealSink`/`setRevealPacingCheck` 注入 sink 与放行判据）。节奏改为 backlog-aware：tick 仍是 42ms，但每 tick 放 `min(MAX_CHARACTERS_PER_TICK, max(1, ceil(积压字符 / CATCH_UP_DIVISOR)))`，两者都是 24——即积压 1 字仍逐字，积压越大追得越快，封顶 24 字/tick；`FINAL_INK_SETTLE_MS = 230` 与「终态事件排在所有字之后」不变，代理对（emoji/生僻字）不拆半。
  2. `MessageBubble.tsx` 的 Streamdown `animated={isStreaming ? {...} : false}` 改为恒 `animated={false}`，并删除 `index.css` 里配合它的 `[data-sd-animate]` 覆盖块——逐字队列成为**唯一**的字级动画层。
  3. `agent-runner.ts` 的定价同步改为 `void ensureProviderPricing(...).catch(() => undefined)`；成本数字仍由 `conversation-lifecycle-service` 在读取会话时 await 水合，功能不丢，只是不再挡首字。
  4. `use-chat-store.ts` 的 `done` 分支把 `timing: event.timing` 写进新追加的 assistant 行，`TimingSummary` 在轮次结束那一刻即渲染。
  5. 删除死状态：`ConversationStreamState.status`/`lastActivityAt` 及 12 处赋值、`ChatMessage.executionTrace`、`ExecutionTraceEntry`/`ExecutionTraceKind`/`ExecutionTraceStatus`、`ChatStreamEvent.type` 里的 `'execution_trace'`（全仓已无引用）。
  6. `abortStream()` 改为只置 `isStreaming: false` 并清 `goalConfirmation`/`toolApproval`，**保留已排空的正文**；`MessageList` 用 `holdsStoppedStreamCopy = !isStreaming && Boolean(streamingContent)` 继续渲染该副本，等取消轮次落盘后由 `refreshConversation`/`done` 回收（`done` 里 `stream.startedAt !== null && persistedReply.timestamp < stream.startedAt` 判定为更早一轮，不打断当前轮）。
- 验证：窄测 `npx vitest run tests/unit/stream-reveal-queue.test.ts tests/unit/chat-stream-store.test.ts tests/unit/collapse-tool-history.test.ts`（3 文件 / 42 项通过，仓库无 `use-streaming` 组件测试）；`npx vitest run` 全量 89 文件 / 546 项通过；`npm run typecheck` 无错误；`npx tsc -p tsconfig.web.json --noEmit` 仍只有既有 3 处未提交工作报错。`stream-reveal-queue.test.ts` 新增/改写覆盖：逐字按序、终态排在所有字符之后、跨轮不泄漏、按会话 drop、**不把他会话节奏挡在前台会话前面**、长 delta 一次追上、每 tick 只放一个封顶批次、长回复的终态以「秒」而非「分钟」结算、代理对不拆、非前台一次性放行、中途停止放行不重排剩余字符、`queuedTextFor`/`flushRevealQueue`。`chat-stream-store.test.ts` 覆盖停止后文本留存→落盘行到达才回收的两段式过程，以及重试本轮保留附件。
- 剩余风险：①`CATCH_UP_DIVISOR = 24` / `MAX_CHARACTERS_PER_TICK` 是估值，极长回复仍可能出现「逐字段 + 追平段」的观感切换。②`holdsStoppedStreamCopy` 依赖「settled stream 仍含正文 ⇒ 一定是用户停止」这一推论；若将来引入别的终止路径（保留正文但不落盘），必须同步扩展判据。③逐字层只有 queue 一层动画后，Streamdown 自带的淡入不再可用，若后续要恢复必须换掉本队列而不是叠加。④真机（CDP）未复测，本次结论来自单测与 dev server 编译证据。

## 2026-09-22：执行过程重排——步骤汇报为主、工具为辅、原始推理深藏

- 影响文件：`src/main/agent-engine/context.ts`、`src/main/ipc/conversation.ts`、新增 `src/main/ipc/progress-protocol.ts`、`src/shared/types/conversation.ts`、`src/renderer/components/chat/MessageBubble.tsx`、`src/renderer/components/chat/ToolCallView.tsx`、`src/renderer/index.css`、新增 `src/renderer/lib/process-report.ts`、`tests/unit/context.test.ts`、新增 `tests/unit/progress-protocol.test.ts`、新增 `tests/unit/process-report.test.ts`、`tests/unit/chat-stream-store.test.ts`、`tests/unit/collapse-tool-history.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户对执行过程区的定位是「每一步的报告，像给领导汇报」——打算做什么/为什么 → 做完结果如何 → 下一步，与正文同字号同规格、以中文为主；工具调用只是辅助，用户不关心怎么调工具；节奏是「先给计划、再逐步推进、随时调整」，而不是一次思考配一次工具调用。当时聊天区把**模型原始推理**（`reasoning_content`，常为英文、很杂）当主角，12px 灰字与工具明细行同级，谁都不突出。诊断出三条硬约束：①运行期的英文生命周期串（`Running xxx...`）写进 `stream.status`，而 `status` 在渲染层**没有任何渲染点**，用户看到的英文只来自模型原始推理，所以本地化界面串没有意义，必须从模型侧约束语言；②`isAnswerLikeContent` 把编号列表/标题/表格/代码围栏/≥220 字判为正文并推迟到 `done`（`answerPrefixSegments`），所以自由文本形式的计划会被藏起来，必须走 `<eva-progress>` 标签；③`summarizeExecutionText` 把所有空白折叠成空格、`splitExecutionSegments` 再按句切段，多行计划经原路径会被压成一行并切碎。
- 变化：
  1. `context.ts` 在 `off|compact|detailed` 分支之前插入语言规则（进程更新必须与用户语言一致，禁止英文样板、工具名、模型名、内部生命周期文案）；`detailed` 分支改为「一个计划块 + 每次有意义的进展一条 step 汇报」协议（计划 2–5 条单行步骤，step 写明做了什么/具体结果/下一步；由界面编号，模型不得自行编号、不得复述计划或工具名字）。`compact` 的「at most three」与 `off` 原文未动。
  2. `ProgressUpdateKind` 增加 `'plan' | 'step'`。新增纯模块 `src/main/ipc/progress-protocol.ts`：`PROGRESS_TAG_KINDS` 是唯一的 kind 清单（`thinking|finding|action|issue|plan|step`），提取正则与两个 strip 正则都由它派生，避免漏登记导致原始 XML 落进最终回复；`normalizeProgressBlock` 保留换行（只折叠水平空白与 3+ 连续空行），`plan`/`step` 各用 700/900 的长度预算且不再被分段（一段标签=一条持久化行=一张卡），legacy kind 仍走 `splitExecutionSegments` + `summarizeExecutionText`。`conversation.ts` 改为从该模块导入（`stripProgressBlocks` / `unwrapProgressTags` 取代原先内联的两个 strip 正则），行为不变。
  3. `isAnswerLikeContent` 未改：不打标签的计划仍会被视作正文，作为已知限制。
  4. 新增 `src/renderer/lib/process-report.ts`：`buildProcessFeed` 过滤内部生命周期行、把 `plan` 从序列里提升出来、只对 `step` 编 1..n 序号（单条持久化行用 `numberSteps: false`，否则会误标「第 1 步」）；`processReportLabel` 给出 `执行计划`/`第 N 步`/`步骤汇报` 与 legacy 文案。
  5. `MessageBubble.tsx`：计划块与步骤卡用 `chat-message-markdown` + 与正文同一套 markdown 偏好渲染（因此永远跟随该智能体的字号/配色/字体），外层 `execution-feed__report`（计划块加 violet 左边 + 极浅底）；工具行进 `execution-feed__timeline`（`max-height: 240px` + 内部滚动原样保留），标题/详情/图标整体降为 12px 灰；原始推理恒 `open={false}`、改标「模型原始思考」、降为 zinc 系小字。`ExecutionFeedView` 顺序固定为 **步骤汇报 → 工具行 → 原始推理**。
  6. `ToolCallView.tsx` 同步降权，并把本次触碰到的英文串 `{n} sources` 改为 `{n} 个来源`。
- 验证：窄测 `npx vitest run tests/unit/context.test.ts tests/unit/progress-protocol.test.ts tests/unit/process-report.test.ts tests/unit/chat-stream-store.test.ts tests/unit/collapse-tool-history.test.ts`（5 文件 / 72 项通过）；`npm run typecheck`（`tsconfig.node.json`）无错误；`npx vitest run` 全量 89 文件 / 539 项通过（较上一批 87 文件 / 517 项 +2 文件 +22 项）。`tsc -p tsconfig.web.json` 仍只有既有的 3 处未提交工作报错（`MessageList.tsx:443/454`、`TaskWorkspacePanel.tsx:404`，与本次改动无关，本次触及的 `MessageBubble.tsx`/`ToolCallView.tsx` 无报错）。新增测试覆盖：detailed/compact/off 三档提示词分支与语言规则、plan/step 提取与多行保真、plan/step 长度预算、凭证脱敏、strip 对所有已登记 kind 生效、`unwrapProgressTags` 不把真实回复清空、计划置顶与只对 step 编号、生命周期行过滤、标签文案、store 与 collapse 里 plan/step 整条保留且按原序附着。
- 真机验证（`npm run dev:debug` + CDP 探针；探针会话/工作区用后已删除，会话与工作区计数回到基线）：
  1. 合成渲染实测：过程区顺序为 `execution-feed__reports` → `execution-feed__timeline` → 原始推理块（`isLastChild: true`）；报告行文案为 `执行计划`（类 `execution-feed__report--plan`）/`第 1 步`/`第 2 步`，序号由界面生成；报告正文实测 `14.875px`，与最终答复正文的 `14.875px` **完全一致**；多行计划保留 3 行未被压平。
  2. 工具条降权实测：默认折叠为「已执行 2 项操作」，展开后工具行为 `10.5px` 灰字（`read_file`/`execute_command`）；`.execution-feed__timeline` 仍是 `max-height: 240px` + `overflow-y: auto`。
  3. 原始推理实测：`open: false`（默认折叠）、摘要文案 `模型原始思考`、且位于整个过程区最末。
  4. 真实模型轮次（经 store 路径发送的多步只读任务）：落盘消息 kind 序列为 `user → assistant → tool → tool → user → plan → step → assistant → tool×9`；`plan` 内容为 `1. 确认工作区实际文件清单，核实 sample 文件数量␊2. 逐个读取 6 个 sample 文件并解析 a、b、c␊3. 计算各自总和，找出最大值并读取 data.json 的 count`（中文、换行完整保留）；`step` 为中文汇报；最终答复含 Markdown 表格，DOM 与落盘正文中都**没有**裸 `<eva-progress` 标记。
  5. 已知行为：一个只有两次工具调用的轻量只读轮次**没有**产生任何进展行（模型未发 plan/step）——与提示词「never emit a step that carries no new information」一致，不作为缺陷；但意味着「每条回复都有计划块」不是保证。
- 剩余风险：①计划/步骤长度上限 700/900 是估值，超长仍会截断；模型若把大段内容塞进单个 step 仍会被截断。②步骤汇报与工具行不是逐条交错（报告按序连续，工具行整体紧随其后）；真正的时间线交错需要把报告卡移出 `.execution-feed__timeline`，会削弱「工具区有独立最大高度与内部滚动」这条既有守卫，本次不做。③旧会话仍只有 legacy kind，按降权后的旧样式渲染，不做数据迁移。④提示词只能约束语言与结构，不能保证；若某模型仍用英文汇报或用自由文本写计划，界面只会照原样显示（不打标签的计划还会被 `isAnswerLikeContent` 推迟到 `done`）。

## 2026-09-22：真机验证（CDP 探针）：会话豁免确实免二次询问，工具轮正文与工具行在 done 前可见

- 影响文件：仅 `docs/project-memory/CHANGELOG.md`（本次无代码改动）。
- 背景：上一节两个修复都只过了单测与类型检查，缺真机验证。用户同意重启应用后，用 `npm run dev:debug`（CDP 9222）对 `Eva - AI Coding Agent v0.1.206` 实测。
- 环境要点（后续探针必读）：应用**当时处于最小化状态**，只做 `SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE)` 不够，`document.visibilityState` 仍是 `hidden`；必须先 `ShowWindow(SW_RESTORE)` 才会变 `visible`。hidden 会把渲染层定时器节流到 1s 级，逐字显示几乎停摆、探针会误判。另：渲染根是 `src/renderer`，模块 URL 要用 `/stores/use-chat-store.ts` 这种无前缀形式（`/src/renderer/stores/...` 会 404）；CDP 传入的 URL 与 `@/...` 别名最终是同一个模块实例（用「改 store → 看 DOM 是否变化」验证过）。设置面板渲染的是 `section.settings-page` + Tabs，**没有** `[role="dialog"]`，且「工具审批」在**插件**页内，默认 general 页看不到。
- 证据（探针工作区与会话用后已删除；会话数 270→270、工作区回到原 4 个路径）：
  1. 审批卡 2.0s 出现，类别「终端命令」，会话按钮文案/title 为「本会话内都允许「终端命令」」/「本会话内不再询问「终端命令」类操作」。
  2. 真实 DOM 点击会话按钮后：`chat.tool_approval_requested` 1 次、`chat.tool_approved`「(session)」1 次、`execute_command` 执行 1 次。
  3. 同会话第二条 `execute_command`（`node --version`）：**未出现审批卡**；`tool.started` 累计 2 次而审批请求仍是 1 次——豁免按会话生效。
  4. 同会话再要求 `write_file`：**仍然弹卡**（类别 `workspace-write`，`Write probe-note.txt`），审批请求 1→2——豁免按类别隔离，不放大成「整会话放行」。
  5. 该轮落盘正文完整（含「第一步/第二步/第三步」与真实输出 `v24.12.0`），工具周期边界没有吞掉答案结构化内容。
  6. 可见性：9026ms（`isStreaming` 为真）时流式正文已在 DOM（64 字），工具轮 9444ms 起、25606ms 结束，整段工具执行期间该正文持续可见；工具行 `aria-expanded="true"`（流式期间默认展开）。
  7. 设置 → 插件页 →「工具审批」下拉存在，显示生效值 `safe`，四档文案与「说明」段正常；本机 `config.json` 的 `automation` 确认没有 `toolApproval` 键，界面显示的是合并默认值后的结果。
- 验证方式：CDP `Runtime.evaluate` 驱动 `window.eva.*` 与渲染层 store，断言全部写成有界轮询；探针用后清理并复查基线。
- 剩余风险：①CDP 只在 `npm run dev:debug` 启动时可用，日常启动器仍无调试端口。②窗口最小化/被遮挡会失真，探针须先 `SW_RESTORE` 并确认 `visibilityState === 'visible'`。③本次只覆盖 `safe` 档，`off`/`strict`/`paranoid` 的差异仍只有单测覆盖。④内存态豁免重启即清空（设计如此）。

## 2026-09-22：审批不再白问（会话豁免 + 策略开关），执行过程实时可见

- 影响文件：`src/main/services/tool-approval-policy.ts`、`src/main/ipc/conversation.ts`、`src/main/services/app-server/server.ts`、`src/renderer/components/chat/ToolApprovalCard.tsx`、`src/renderer/components/chat/MessageList.tsx`、`src/renderer/components/chat/MessageBubble.tsx`、`src/renderer/hooks/use-streaming.ts`、`src/renderer/stores/use-chat-store.ts`、`src/renderer/components/settings/SettingsDialog.tsx`、`src/renderer/lib/ui-copy.ts`、`tests/unit/tool-approval-policy.test.ts`、`tests/unit/chat-stream-store.test.ts`、`docs/project-memory/REGRESSION-GUARDS.md`。
- 问题：用户报两个问题。①「明明开了全部权限，执行命令时还是问我」——Eva 有两条互不相干的权限轴：`ConversationPermissionLevel`（`workspace`/`granted-folders`/`full-access`）只管文件系统范围，弹窗只由 `automation.toolApproval.policy` 决定；本机 `config.json` 的 `automation` 里根本没有 `toolApproval` 键，于是落到默认 `safe`。Settings 自动化页也只暴露了 `sandbox.level`，没有任何地方能改审批策略。同时卡片上的「本会话内都允许」是空操作：`CHAT_TOOL_APPROVAL_DECIDE` 把 `rememberScope` 写进活动日志字符串后就不再使用，全仓也没有会话级豁免缓存。②「加载半天、中间什么都不说，最后一次性给结论」——用户的 Coding Assistant 智能体是 `processOutput: 'off'` + `showThinking: false`，`publishProgress` 在 `conversation.ts` 首行即 `return`，进度既不产生也不落盘；即便不是 `off`，`isStreamedSynthesisHidden` 也会在出现工具调用后隐藏全部流式正文直到 `done`；工具组默认折叠，`thinking` 事件只被当作一句 status。
- 变化：
  1. `tool-approval-policy.ts` 新增按「会话 + `ApprovalCategory`」记账的会话豁免注册表。`PendingApproval` 记录类别；`resolvePendingApproval` 增加第四个参数 `rememberScope`，仅在批准且 scope 为 `session` 时写入豁免；`createLocalToolApproval` 在弹窗前先查豁免；新增 `clearSessionApprovals`。
  2. `conversation.ts` 的 `CHAT_TOOL_APPROVAL_DECIDE` 透传 `rememberScope`（原先只用于日志），`CONVERSATION_DELETE` 清理该会话豁免。app-server 的 `APPROVAL_DECIDE` 同样透传。审批策略是全局设置，不随对话切换。
  3. `conversation.ts` 与 `SettingsDialog` 的 `automation` 装配改为逐字段合并 `toolApproval`/`sandbox`——此前浅层 spread 会让存储里的半截对象顶掉默认值（`toolApproval` 缺 `timeoutMs` 时审批计时退化成 `undefined`）。
  4. Settings 自动化页新增「工具审批」下拉（`off`/`safe`/`strict`/`paranoid`，含逐档说明），写入 `automation.toolApproval.policy`；`ui-copy.ts` 补 en/zh/ja 三语文案。审批卡片的会话按钮改为「本会话内都允许「<类别>」」，把生效范围写在按钮上。
  5. 删除 `isStreamedSynthesisHidden`：有工具调用时不再隐藏流式正文，`MessageList` 始终渲染 `streamingContent`。`use-streaming` 的逐字节奏判据改为新的 `isStreamedTextRendered`（正文确实在渲染才放行；本轮回复行已显示同一段文本时一次性吐出），保住原守卫「不为不可见的动画推迟 `done`」而不依赖「隐藏正文」这个前提。
  6. `MessageBubble` 的 `TimelineToolGroup` 在 `streaming` 期间默认展开，轮次结束后回到摘要（`.execution-feed__timeline` 保持 `max-height: 240px` + 内部滚动）。
  7. 本机 `agents.json`：Coding Assistant 由 `processOutput: 'off'`/`showThinking: false` 改为 `'detailed'`/`true`（改前备份到系统临时目录）。`AgentStore.readAgents()` 每次从磁盘读取，因此正在运行的应用下一条消息即生效。内置种子的 `BUILT_IN_AGENTS` 未带该字段（默认 `compact`），未改动。
- 验证：`npx vitest run tests/unit/tool-approval-policy.test.ts`（19 项通过，新增 6 项：同类别同会话免询问、`once` 不豁免、不跨类别、不跨会话、拒绝不豁免、会话删除后失效）；`npx vitest run tests/unit/chat-stream-store.test.ts tests/unit/stream-reveal-queue.test.ts`（30 项通过，新增 4 项覆盖 `isStreamedTextRendered` 的四种判定）；`npm run typecheck`（`tsconfig.node.json`）无错误；`npx vitest run` 全量 87 文件 / 517 项通过（较上一批 507 项 +10）。`tsc -p tsconfig.web.json` 仍只有既有的 3 处未提交工作报错（`MessageList.tsx:443/454` 滚动恢复、`TaskWorkspacePanel.tsx:404` 面板名，均非本次改动，行号因删除 5 行注释而位移）。
- 剩余风险：①真机验证已完成，结论见上一条「2026-09-22：真机验证（CDP 探针）」；其中①项经 `npm run dev:debug` 实测通过（会话豁免免二次询问、按类别隔离、工具轮正文与工具行在 `done` 前可见、设置开关存在）。②`processOutput: 'detailed'` 会让 Eva 主动请求思考，而思考预算耗尽正是此前 `deepseek-v4-flash` 空回复的成因之一；本次空回复已可诊断且重试会关闭思考，但若该模型再次频繁空回复，应把该智能体退回「简洁」。③豁免登记在内存里，应用重启即清空（符合「本会话」语义）；若用户改 `agents.json` 或从 UI 保存该智能体的输出设置，磁盘上的 `detailed` 可能被 renderer 的旧快照覆盖回去。④`isStreamedTextRendered` 依赖「最新持久化 assistant 行内容等于流式内容」判定重复，若后续引入别的「正文不渲染」情形（例如新的流式气泡抑制），必须同步扩展该判据。

## 2026-09-22：新增 `dev:debug` 启动脚本（CDP 调试端口）

- 影响文件：`package.json`。
- 问题：真机端到端验证需要 Chromium CDP，但 `electron-vite` 只在启动时接受 `--remoteDebuggingPort`，而桌面启动器 `scripts/start-dev.ps1` 走的 `npm run dev` 不传该参数，导致应用跑起来后没有调试端口可用（`src/main/index.ts` 与全 `src/` 也没有 `openDevTools`/`toggleDevTools`，应用内无 DevTools 入口）。
- 变化：新增 `dev:debug` = `electron-vite dev --remoteDebuggingPort=9222`；日常 `dev` 脚本保持不变，日常启动器不受影响。需要端到端验证时用 `npm run dev:debug`，再经 `http://127.0.0.1:9222/json/list` 取应用页目标（url 含 `5173`）。
- 验证：`npx electron-vite dev --help` 确认 CLI 接受 `--remoteDebuggingPort`（`node_modules/electron-vite/dist/cli.mjs:42`）；`package.json` 脚本已注册。未实际启动验证（用户应用正在运行、5173 已被占用，不重启用户在用的应用）。
- 剩余风险：端口固定 9222，若已有实例占用需先停旧进程；该脚本仅暴露调试端口，不改变生产构建（`build`/`build:win` 等未受影响）。

## 2026-09-22：空回复可诊断，且空回复重试与失败请求机械不同

- 影响文件：`src/main/agent-engine/agent-runner.ts`、`src/main/providers/openai.ts`、`src/shared/types/provider.ts`、`tests/unit/agent-runner-adaptive-budget.test.ts`、`tests/unit/providers.test.ts`。
- 问题：用户要求“改造/修改代码”时收到 `Model deepseek-v4-flash returned an empty response.`（上一节记为未处理的另一半）。该失败是系统性而非个例：live `runtime-runs.json` 有 16 个“returned an empty response”，其中 15 个在 `deepseek-v4-flash`；run `09b2ddc4` 有两次 `model_call_completed`、`content: ""`（36.3s / 32.2s），期间无任何工具事件——即首次调用加那次唯一的空回复重试都空。同一会话里成功的调用耗时 9–29s 且有正文，说明与任务难度相关的隐藏推理正在耗尽输出预算。机制上有四点：①`openai.ts` 只映射 `stop`/`tool_calls`/`length` 三种 `finish_reason`，网关返回别的值（额度、资源、内容过滤）时被当成正常结束丢掉，空回复失去证据；②`showThinking: false` 的 Agent 下 Eva 不发送 `thinking` 字段，网关默认开启思考、`reasoning_content` 又被 Eva 丢弃，思考占满预算后正文为空，而原有 `reasoningHint` 诊断在这条配置下恰是死代码；③空回复重试原样重发同一请求，必然复现同一结果；④空内容判定排在 `length` 续写判定之前，截断型空回复既无证据也走不到恢复路径。
- 变化：
  1. `ChatChunk` 新增 `rawFinishReason?: string`；`openai.ts` 只把非标准的 `finish_reason` 记入其中并把 `finishReason` 映射为 `'error'`（标准值不再重复记录，`rawFinishReason` 一旦存在即代表异常结束）。
  2. `openai.ts` 在 `reasoning.enabled === false` 时显式下发 `thinking: { type: 'disabled' }`（`deepseek` 路由；`custom` 连接需 `customStreamCapabilities.thinking` 尚未被拒绝），而不是省略字段任由网关默认生效。
  3. `agent-runner.ts` 的 `executeLLMCall` 新增 `options.disableReasoning`，并统计 `reasoningCharacters`（即使不展示也计数）；`model_call_completed` 生命周期补记 `finishReason`/`rawFinishReason`/`reasoningCharacters`/`completionTokens`/`contentCharacters`。
  4. 主循环与最终汇总的空回复重试都改为“机械上与失败请求不同”：重试前置 `nextCallOverrides = { disableReasoning: true }`，并按是否 `finishReason === 'length'` 追加不同用户提示；不再原样重发同一请求。
  5. 空回复错误改用新增的 `describeEmptyResponse`：输出 `finish reason`、`completion tokens`、隐藏推理字符数，以及按 `length`/有推理/带图输入区分的可能原因，替代原先一句笼统报错。
- 验证：`npx vitest run tests/unit/agent-runner-adaptive-budget.test.ts`（37 项通过，新增 3 项：重试改发 `reasoning: { enabled: false }` 并采用第二次正文、双空时错误含 `finish reason: length`/`8192 completion tokens`/`16 characters of hidden reasoning`、汇总空重试同样禁用推理）；`npx vitest run tests/unit/providers.test.ts`（33 项通过，新增 2 项：`reasoning: { enabled: false }` 下发 `thinking: { type: 'disabled' }`、非标准 `finish_reason` 映射为 `error` 且原值保留在 `rawFinishReason`）；`npm run typecheck`（`tsc --noEmit -p tsconfig.node.json`）无错误；`npx vitest run` 全量 87 文件 / 507 项通过（较上一批 502 项 +5 = 3 + 2）。`tsc -p tsconfig.web.json` 仍只有既有的 3 处未提交工作报错（`MessageList.tsx:448/459`、`TaskWorkspacePanel.tsx:404`，非本次改动引入）。
- 剩余风险：①**未做真机验证**（同上一节：CDP 不可用，且不能重启用户正在使用的应用）。本次让失败可诊断、让重试不再是同一请求，但不能保证网关在关闭思考后一定返回正文，需在运行的应用里实跑“改造代码”类请求确认。②关闭思考只作用于重试那一次，正常路由仍按 `showThinking` 决定是否启用思考，避免影响用户认为正常的审查质量。③`thinking: { type: 'disabled' }` 对 `deepseek` 路由无条件下发，`custom` 连接首次仍可能被拒（靠 `customStreamCapabilities` 记录后不再重发）。④16 个空回复 run 的根因只从 run journal 与 API 契约推断，未逐条复现；若网关对“关闭思考”也返回空，`describeEmptyResponse` 会给出 finish reason 供后续定位。

## 2026-09-22：工具集整体加载，移除关键词门控与 request_additional_tools

- 影响文件：`src/main/agent-engine/agent-runner.ts`、`src/main/agent-engine/context.ts`；删除 `src/main/agent-engine/tool-selection.ts`、`tests/unit/tool-selection.test.ts`；`tests/unit/agent-runner-adaptive-budget.test.ts`、`docs/2026-09-11-回复链路与审查质量改进.md`（第二节加废弃标注）。
- 问题：用户要求“进行改造/修改代码”时工具执行不了。`selectInitialTools` 用关键词正则决定本轮工具可见性，写入意图词表（`write|edit|modify|create|implement|fix|refactor|patch|delete|rename` / `写入|修改|编辑|创建|实现|修复|重构|补丁|删除|重命名`）不含“改造”，因此“进行改造吧”“帮我改造这个模块”“把重复逻辑抽出来”这类请求只会拿到 `request_additional_tools` 一个工具，连 `read_file` 都没有；只有“修改 src/main.rs”这种带字面动词的句子才会拿到写工具。同一批系统提示里 `context.ts` 那句无条件的“Do not modify reviewed code unless requested.”进一步把普通请求推向“只给方案不改代码”。
- 变化：
  1. `agent-runner.ts` 不再调用 `selectInitialTools`，`activeToolDefs` 直接取 `allToolDefs`——Agent 配置里授权的工具清单整体加载，用哪个工具由模型自己决定，不再由关键词命中决定。`adaptiveToolBudget`（Goal 步）与普通对话的差异只保留在迭代预算上。
  2. 删除 `src/main/agent-engine/tool-selection.ts`：关键词表、`selectInitialTools`、`expandToolSet`、`REQUEST_ADDITIONAL_TOOLS` 定义全部移除；只把仍被循环逻辑使用的 `isFastSynthesisReadTool` 移入 `agent-runner.ts`。
  3. 退休 `request_additional_tools` 的展开分支。保留“工具不在本 Agent 可用目录内”的兜底，但文案改为 `Tool X is not available to this agent.`（不再指引模型去调用已不存在的加载工具；“不可用”同时覆盖未注册与未授权的两种情况）。
  4. `context.ts`：`request_additional_tools` 存在时才追加的“Tools are loaded on demand…”整段随之消失；把“Complete a requested review…”与“Do not modify reviewed code unless requested. Mention unchecked scope…”两句审查规则并入代码审查那一段，使其只在审查语境下生效，不再对实现类请求生效。
- 验证：`npx vitest run tests/unit/agent-runner-adaptive-budget.test.ts`（34 项通过，其中重写/新增 3 项：首个请求带完整配置目录且提示词不含 `request_additional_tools`、工具目录外的工具被拒且不执行、首个请求发出全部已配置工具）；`npm run typecheck`（`tsc --noEmit -p tsconfig.node.json`）无错误；`npx vitest run` 全量 87 文件 / 502 项通过（较上一批 88 文件 / 504 项：删除 `tool-selection.test.ts` 的 3 项，把原“最小工具集展开”用例换成上述 2 项，504−3−1+2=502）。
- 离线路由核对（临时探针，用后已删除）：用 `createToolRegistry()` 解析用户 live 配置里 Coding Assistant 的工具清单，`read_file`/`edit_file`/`write_file`/`execute_command`/`open_terminal`/`write_terminal`/`web_search`/`read_web_page`/`spreadsheet` 等全部解析成功；`project_search`/`project_index_status`/`manage_personal_preferences`/`delegate_to_model_pool` 需要应用侧注入的可选服务（`application-services.ts` 已注入），探针未注入故未解析，属探针限制。另发现用户 live 配置里 `desktop_observe`/`mouse_control`/`keyboard_control`/`desktop_session`/`form_fill_workflow` 五个工具名在本仓库任何位置都未注册（全量 grep 无命中）——整体加载后它们仍不会出现，属既有配置漂移，与本次改动无关。因此“工具加载不到”确实是门控造成的，不是 Agent 配置缺工具。
- 剩余风险：①**未做真机验证**。CDP 当前不可用（运行中的应用未带 `--remoteDebuggingPort`），且不能重启用户正在使用的应用；“进行改造吧”这类请求现在会拿到完整工具目录，但模型是否真的动手改文件仍取决于模型本身，需在运行中的应用里实跑一轮确认。②每个请求都携带完整工具定义（含 MCP 工具），提示词体积与注意力成本上升；deepseek-v4-flash 的输入预算（约 987k tokens）下可忽略，但 MCP 工具很多时会放大。③编排类工具（`delegate_to_team`/`run_goal`/`create_execution_plan`/`apply_spec_template`）现在对普通对话也可见（此前仅命中关键词时可见），编排调用触发率可能上升；能力边界未变，仍受 Agent 配置与审批约束。④`context.ts` 的“仅审查任务”作用域是文本层面的（把规则并入审查那一段），没有代码分支可断言，只能靠提示词审查保证。⑤用户报的另一半问题——`Model deepseek-v4-flash returned an empty response.`——本次未处理：`openai.ts` 只映射 `stop`/`tool_calls`/`length` 三种 `finish_reason`，`showThinking: false` 时 reasoning 被丢弃使 `reasoningHint` 形同死代码，空内容检查又排在 `length` 续写检查之前，因此截断型空回复既拿不到证据也走不到恢复路径。

## 2026-09-22：中止落盘去重修复与第 2 批真机验证（#23/#24 收尾）

- 影响文件：`src/main/services/assistant-turn-content.ts`、`tests/unit/assistant-turn-content.test.ts`。
- 问题：真机打断验证暴露出上一批第 6 项（停止落盘）的缺陷。中止存在竞态：run 可能已经产出携带完整回复的终态事件，而渲染侧的流式缓冲里是同一段文本，此时 `completedContent` 与 `provisionalContent` 指向同一次输出，原实现把两者拼接后落盘，用户看到正文被完整存了两遍再加停止标记（`agent-run-events.jsonl` 里该轮有 `turn_completed`/`run_completed`、没有 `turn_interrupted`，据此定位到“中止晚于模型写完”这一窗口）。
- 变化：`resolveAssistantTurnContent` 在中止分支改为“终态内容已包含流式文本时不再追加流式文本”，只保留不重复的部分；注释写明该竞态。停止标记与 `cancelled` 状态语义不变——用户按下停止即视为要停止本轮，即便这轮恰好已写完，也仍标注为已停止、正文只存一份。
- 验证：`npx vitest run`（88 文件 / 504 测试通过，较上一批 +2）；`tsc -p tsconfig.node.json` 无错误；`tsc -p tsconfig.web.json` 仍只有既有的 3 处未提交工作报错（`MessageList.tsx:448/459`、`TaskWorkspacePanel.tsx:404`）。真机（CDP 驱动运行中的 dev 应用，探针会话在 rust-web 工作区，用后已删除）：
  - #24 中止落盘：中止时机扫到 `done` 之前 6800ms 命中窗口，`streamedAtAbort: 1332`、`doneBeforeAbort: false`，落盘 `executionStatus: 'cancelled'`、长度 1396、停止标记恰 1 处、正文未重复、assistant 行数 1。
  - #23 重复发送：`currentConversationId: null` 时同步连发两次 `sendMessage()`，结果只建 1 个会话、只落 1 条用户消息、只回 1 条（`window.eva` 经 contextBridge 冻结，探针里替换 `chat.send` 的尝试静默失败，因此实际跑的是真实模型链路，验证强度不低于替身）。
  - 探针残留（5 个探针会话、`tmp/probe/`、`tmp/eva-dev.log`）已清理，`activity-log.json` 未改动。用户工作区里另有会话 `702aeb82`（标题“用户打招呼问好”，内容“你好”）非本次探针所建，未做处理。
- 剩余风险：①中止落盘的判定依赖“终态内容是否包含流式文本”这一字符串包含关系，若终态内容被截断/归一化（如首尾空白或 Markdown 归一化差异）而与流式文本不完全可比，会退化为多存一次尾部文本（有界、可见、不再重复整段）；②剩余风险见下一节条目，其中“未做真机打断验证”已由本次覆盖，其余仍成立。

## 2026-09-22：汇总恢复阶段不再重跑已执行过的工具调用

- 影响文件：`src/main/agent-engine/agent-runner.ts`、`tests/unit/agent-runner-adaptive-budget.test.ts`。
- 问题：最终汇总阶段的“有界恢复批次”会执行模型在这一阶段返回的任何工具调用。该批次的前提（模型上下文里已有工具结果）说明这些调用属于重复请求，因此同一 `write_file`/`execute_command` 会在工具循环已判定“工具工作完成”之后被再执行一次。`tests/unit/agent-runner-adaptive-budget.test.ts` 中“重复写批次”用例原本已记录循环内会执行 2 次，恢复批次使其变成 3 次。
- 变化：run 内新增 `executedToolSignatures`（记录本次 run 真正执行过的调用签名，按参数精确到具体调用），汇总恢复批次只执行“本次 run 尚未执行过”的调用，重复调用连同说明一起回灌给模型（“本次 run 已执行过，结果已在对话中，不要再重试，直接给出最终答案”）。读取类调用不受影响（本来可走 `readOnlyToolCache`）。顺带把 `name:args` 签名抽成 `toolCallSignature`，供批次重复判定、恢复去重与执行记录三处复用。
- 边界：**只挡重复，不挡首次**。本 run 未执行过的副作用调用在恢复批次里仍会执行——这是该批次存在的意义（覆盖“先读、再写”这类在汇总阶段才提出动作的流程），也保持了改动前的既有能力。
- 验证：`npx vitest run`（88 文件 / 502 测试通过）；`tsc -p tsconfig.node.json` 无错误；web 端仅剩 3 处既有报错（`MessageList.tsx:448/459`、`TaskWorkspacePanel.tsx:404`，属未提交的进行中工作）。新增两项单测：重复调用被拒（写执行 2 次而非 3 次，且回灌文本包含 “already performed them”）、未执行过的调用仍被恢复（写执行 1 次）。把恢复过滤临时改回改动前的“全量执行”后，重复用例以 `expected 3 to be 2` 失败，确认该用例是有效回归防护。
- 剩余风险：恢复批次里“首次出现”的副作用调用仍会执行（与改动前一致），若模型在汇总阶段凭空提出删除/覆盖动作，仍会被执行一次；根治需要产品层面决策（如汇总阶段只允许只读工具），本次未做。另外循环内“重复批次”本身仍会多执行一次（既有行为，见 `still stops after an unchanged repeated write batch` 用例），本次只处理汇总阶段。

## 2026-09-22：路径逃逸、远程广播、审批队列、重复发送与中止落盘（第 2 批）

- 影响文件：`src/main/services/file-service.ts`、`src/main/tools/search-tools.ts`、`src/main/services/conversation-notify.ts`（新增）、`src/main/services/remote-conversation-executor.ts`、`src/main/services/app-server/server.ts`、`src/main/services/tool-approval-policy.ts`、`src/main/ipc/conversation.ts`、`src/main/services/assistant-turn-content.ts`、`src/renderer/stores/use-chat-store.ts`，以及对应单测。
- 问题与变化：
  1. 目录遍历只校验起点路径：搜索/递归列表会跟着 junction、符号链接或挂载点走出授权根（Windows 上 junction 的 `isDirectory()` 为假、`isSymbolicLink()` 为真，实测确认） → `FileServiceImpl` 暴露 `resolveAuthorizedPath`，遍历时跳过链接项并对每个要下沉的目录重新做一次授权校验；`search-tools.ts` 同步适配。
  2. 远程会话与 app-server 路径的会话变更不通知渲染进程，界面不会刷新 → 抽出 `conversation-notify.ts` 的 `notifyRendererConversationChanged`，两条路径补齐 `CONVERSATION_CHANGED` 广播。
  3. 同一会话的并行工具批次会同时发起多张审批卡片，而渲染层只支持一张：先到的会顶掉/丢失后到的，审批超时后工具被拒 → `tool-approval-policy.ts` 改为按会话串行展示（`displayedApprovals` + `approvalWaiters` FIFO），前一张结束后递补下一张；`rejectAllPendingApprovalsForConversation` 供中断/超时清理。
  4. 新一轮 `CHAT_SEND` 不会释放上一轮遗留的审批槽位，导致本轮审批排在一张过期卡片后面 → `CHAT_SEND` 里对旧 run 一并 `rejectAllPendingApprovalsForConversation`。
  5. 输入框在一次提交的会话创建窗口内可以再次提交：`sendMessage` 先 await 建会话再翻 `isStreaming`，第二次提交会穿过该守卫把同一提示词发两遍（`chat.send` 是 fire-and-forget，无法用 promise 结算释放锁） → store 内增加同步 `sendStartInFlight` 闩锁 + `try/finally`。
  6. 用户主动“停止”的轮次不落盘已流式文本：`CHAT_ABORT` 先删 run token 使 `isCurrentRun()` 为假，持久化被整体跳过，用户看到的话随气泡一起消失 → 记录 `userStoppedChatRunTokens`，落盘时保留“工具周期前回收的段落 + 停止前流式文本”并追加 `（本轮已由用户停止）`；同时落盘状态取 `cancelled`（不能依赖异步写入的 `executionStatus`），活动日志记为 `agent.cancelled`。
- 验证：`npx vitest run`（88 文件 / 502 测试通过）；`tsc -p tsconfig.node.json` 无错误；web 端仅剩上述 3 处既有报错。新增单测：审批展示队列 4 项、重复发送 1 项、中止轮次落盘 3 项（含“不存在无标记的中止文本”）。
- 剩余风险：①审批卡片串行化后，同一会话的第二个审批要等前一张结束，工具侧的审批超时会拒绝它（有界，非静默）；②`sendStartInFlight` 是渲染进程 store 级闩锁，跨窗口对同一会话的并发提交仍由主进程的 supersede 逻辑兜底；③中止轮次落盘的“已停止”文本会成为下一轮上下文里的上一轮回复（已带显式标记）；④第 5、6 项已由 2026-09-22 条目“中止落盘去重修复与第 2 批真机验证”在运行中的应用里真机验证（中止落盘发现并修掉了重复落盘缺陷），此处不再列为未验证项。

## 2026-09-22：失败轮次不再落盘空回复或半截前缀

- 影响文件：`src/main/services/assistant-turn-content.ts`（新增）、`src/main/ipc/conversation.ts`、`tests/unit/assistant-turn-content.test.ts`（新增）。
- 问题：`AgentRunner` 的每条失败路径都以 `done {content: ''}` 收尾（`agent-runner.ts` 502/528/566/1078/1111/1129），因此失败轮次的 `assistantContent` 最多只包含工具周期前被 `answerPrefixSegments` 回收的结构化前缀，否则为空。原持久化条件 `runError && !assistantContent && allToolCalls.length === 0` 只在“无工具调用且无正文”时写入错误提示：有工具调用时落盘 `content: ''`（空气泡），有前缀时把半截前缀当作完整回复落盘，下一轮会把这段残句当成模型的原回复继续推理。
- 变化：抽出纯函数 `resolveAssistantTurnContent({ completedContent, provisionalContent, runError })`：成功时原样返回；失败时保留已完成内容，若为空则退回用户已看到的流式文本，并统一追加“本次回复未完成…”提示。`userFacingRunError` 一并移入该模块。
- 验证：`npx vitest run`（87 文件 / 488 测试通过）；`tsc -p tsconfig.node.json` 无错误。新增 5 项单测覆盖：成功原样返回、无内容只落提示、保留半截前缀并标注未完成、退回流式文本、中文诊断首行回显。
- 剩余风险：**未做真机失败注入验证**。该分支只能由真实 provider 失败触发，实测需要为用户配置一个必然失败的模型（会改动 agents/供应商配置），因此仅以单测 + 类型检查覆盖；若后续要复现，建议用一次性 Agent + 独立会话，不要动真实会话。另外“中止”轮次仍不落盘半截回复（`CHAT_ABORT` 会先删 run token，`isCurrentRun()` 为假直接跳过持久化），这是既有设计，若要保留中止时的可见文本需单独决策。（**已过时**：该决策已在 2026-09-22 条目“路径逃逸、远程广播、审批队列、重复发送与中止落盘（第 2 批）”第 6 项执行，中止轮次现会保留可见文本并标注停止。）

## 2026-09-22：回复链路与工具调用问题批量修复

- 影响文件：`src/main/tools/file-tools.ts`、`src/main/tools/terminal-tools.ts`、`src/main/tools/index.ts`、`src/main/tools/web-tools.ts`、`src/main/tools/web-url-policy.ts`、`src/main/services/tool-approval-policy.ts`、`src/main/services/file-service.ts`、`src/main/services/terminal-service.ts`、`src/main/services/sandbox/scope.ts`（新增）、`src/main/agent-engine/agent-runner.ts`、`src/renderer/lib/stream-reveal-queue.ts`、`src/renderer/lib/collapse-tool-history.ts`、`src/renderer/stores/use-chat-store.ts`、`src/renderer/hooks/use-streaming.ts`、`src/renderer/components/chat/MessageList.tsx`，以及对应单测。
- 问题与变化：
  1. `read_file` 同名兜底会读到与请求路径不同的文件却不告知模型 → 结果前置一行替换说明（请求路径 + 实际路径）。
  2. 工具审批名单用的是未注册的工具名（浏览器/若干检索工具因此落到“无需审批”） → 改为按真实注册名登记，浏览器控制收敛为 `browser_control`。
  3. `write_terminal` 提交的命令未走沙箱判定（`writeInput` 与面板原始按键共用） → 在 `submitted` 分支调用 `checkSandboxCommand(text)`。
  4. 私网判定把 `fc`/`fd` 开头的公网域名误判为 IPv6 唯一本地地址 → 收紧前缀识别。
  5. 搜索源请求无超时；`Retry-After` 可被服务端放大到任意等待 → 统一 deadline + 重试退避夹取（`MAX_RETRY_DELAY_MS = 30s`）。
  6. 沙箱上下文原为 `FileService`/`TerminalService` 模块级单例，并发 run 会互相覆盖 → 改为按 run 的 `scope.ts` 注册表，最严格作用域生效，`agent-runner` 在 finally 关闭。
  7. 逐字显示队列原为全局 FIFO，后台会话的动画会阻塞前台新回合 → 改为按会话隔离；工具轮隐藏正文时不再按逐字节奏空等（`setRevealPacingCheck`）。
  8. 失败轮次的乐观用户行无快照可对账而永久残留；被中断回合落盘的 `role: 'system'`（含 `<turn_aborted>` 协议标签）被当成助手气泡渲染 → `error` 分支与 `sendMessage` catch 清理 `pendingMessageIds`，`collapseToolHistoryMessages` 跳过 `system` 行。
- 验证：`npx vitest run`（86 文件 / 483 测试通过）；`tsc -p tsconfig.node.json` 无错误；web 端仅剩 3 处既有报错（`MessageList.tsx:448/459`、`TaskWorkspacePanel.tsx:404`，属未提交的进行中工作）。逐项改动均补充了对应单测（沙箱作用域 5 项、逐字队列 8 项、终端策略、file/web 工具等）。
- 剩余风险：并发不同沙箱等级的 run 会按更严格的一档执行（偏保守、会在工具结果中显式说明，非静默）；本轮未处理“中止后半截回复不落盘”与“失败轮次落盘空回复/半截前缀”两处较大改动，单独作为下一批处理。

## 2026-09-22：跨轮串流残留修复

- 影响文件：`src/renderer/lib/stream-reveal-queue.ts`（新增）、`src/renderer/hooks/use-streaming.ts`、`src/renderer/stores/use-chat-store.ts`、`src/main/ipc/conversation.ts`、`tests/unit/stream-reveal-queue.test.ts`（新增）、`tests/unit/chat-stream-store.test.ts`。
- 问题：回复持久化后，字符逐字显示队列仍按 42ms/字符 排空（2000 字约 84 秒）。用户在此期间发出下一轮消息时，上一轮的残留文本会通过 `isStreaming` 守卫落进新一轮气泡，显示成从单词中间开始的碎片；真实会话 `699ec294` 的消息快照与 `agent-run-events.jsonl` 记录了这一过程。
- 变化：①逐字显示队列抽为独立模块（`setRevealSink` 注入 sink，store 只依赖其 `dropQueuedItemsFor`），新一轮/停止/清空时丢弃该会话残留；②主进程把 `done` 事件推迟到 assistant 行落盘后发送，并携带该行 id；③store 的 `done` 分支先按 id 判断"回复已在屏幕上"→ 只收尾不重复追加，若该 id 属于更早一轮则不打断正在流式的新一轮。
- 验证：`npx vitest run`（85 文件 / 459 测试通过）；把 id 分支临时改为恒空后新增的 3 个 store 测试全部失败，恢复后通过；`tsc -p tsconfig.node.json` 无错误；web 端仅剩 3 处既有报错（`MessageList.tsx`、`TaskWorkspacePanel.tsx`，属进行中的未提交工作，非本次改动引入）。另在运行中的应用里用 CDP 探针跑了真实两轮链路（3650 字长回复 → 回复刚落盘立刻追问）：发出第二轮前队列仍残留 3464 字（正是复现条件），`sendMessage` 后残留归 0，第二轮只出现 1 个流式样本并持久化为干净的"收到"，`leakCount = 0`、气泡数 = 持久化回复数 = 2，无碎片、无重复。探针会话已删除。
- 剩余风险：`refreshConversation` 仍以"持久化内容以流式内容开头"决定是否收尾，若持久化内容不是流式内容的超集，则依赖 messageId 分支兜底；实测还看到长回复落盘后渲染侧会直接切到已持久化全文（`text_delta` 的 `!isStreaming` 守卫丢弃剩余逐字字符），这是既有守卫行为，与串流残留无关。

## 2026-09-22：保留工具周期前写出的答案段落

- 影响文件：`src/main/ipc/conversation.ts`。
- 问题：ReAct 每个工具周期开始时（`text_reset`），周期前已流式写出的文本会被降级为 thinking 进展卡片并从最终回复中清空。当模型把正式答案的一部分（标题、编号列表等结构化段落）写在调用工具之前时，持久化的最终回复从句子中间开始，前半部分散落成零碎的思考片段。
- 变化：新增 `isAnswerLikeContent` 判定（标题/编号列表/表格/代码围栏或长段落）；命中时该段文本按顺序并入最终回复（`answerPrefixSegments`），不进入 thinking 进展；协议修复等 `discardProvisionalText` 场景仍按原样丢弃。
- 验证：`npm run typecheck`；`npm test` 全量通过。
- 剩余风险：以短编号/要点形式出现的"执行计划叙述"可能被并入最终回复；若出现可收紧判定条件（如要求同时包含标题或超过长度阈值）。

## 2026-09-21：建立仓库级工程记忆

- 目的：把 Eva 项目的修改记录、架构边界和回归约束集中保存，避免后续修改重新引入旧问题。
- 新增：`AGENTS.md`、`PROJECT_MEMORY.md`、`docs/project-memory/`。
- 关键边界：仓库工程记忆不属于 Eva 运行时长期记忆，不注入用户对话，也不由运行时 Memory Agent 自动改写。

## 2026-09-21：对话回复策略自适应

- 影响文件：`src/main/agent-engine/context.ts`、`src/main/agent-engine/agent-runner.ts`。
- 变化：按普通问答、解释、分析、执行、审查、规划和混合任务选择最小回复结构；最终汇总增加去重和压缩要求。
- 约束：不能把代码审查格式或执行报告格式应用到所有问题。
- 验证：`npm run typecheck`；`npm test`（84 个测试文件，449 个测试通过）。

## 2026-09-21：消息虚拟滚动位置同步

- 影响文件：`src/renderer/components/chat/MessageList.tsx`。
- 问题：自动滚到底部只更新了 DOM 滚动位置，没有同步虚拟列表的 `scrollTop`，流式期间可能出现历史消息暂时消失和空白占位。
- 变化：统一通过 `scrollToBottom` 更新真实滚动位置和虚拟列表状态。
- 验证：`npm run typecheck`；相关流式测试；`npm test`（84 个测试文件，449 个测试通过）。

## 2026-09-21：工具活动区独立限高

- 影响文件：`src/renderer/index.css`。
- 问题：工具时间线和最终回复位于同一轮消息中，工具内容可能在长回复或多工具调用时无限占用纵向空间。
- 变化：工具活动区设置独立最大高度、内部滚动和独立 overscroll 行为；最终回复正文不会继续拉长工具区域。
- 约束：工具摘要保持可扫描，详细工具结果仍按需展开，不把原始输出直接铺满对话。

## 2026-09-21：隐藏工具执行中的未完成最终回复

- 影响文件：`src/renderer/components/chat/MessageList.tsx`。
- 问题：工具执行完成后，模型最终汇总仍在流式生成时，界面直接展示半成品 Markdown，可能从破折号、编号或代码片段中间开始，看起来缺少前因后果。
- 变化：检测到本轮已有工具调用时，执行中只展示真实工具活动、公开进展和状态；稳定的最终回复在 `done` 后展示。
- 目的：让执行过程和最终答案有明确边界，避免用户把生成中间态误认为最终结果。

## 2026-09-21：补强记忆系统边界校验

- 影响文件：`src/main/storage/long-term-memory-store.ts`、`src/main/storage/memory-agent-queue-store.ts`、`src/renderer/components/settings/LongTermMemoryPanel.tsx`。
- 问题：损坏的记忆记录可能在读取后进入渲染层；搜索上限未被约束；没有当前项目时仪表盘可能错误统计全部项目；队列恢复可能丢失已达到重试上限的失败记录。
- 变化：严格校验记忆记录结构、限制搜索数量、修正无项目时的统计，并保留不可恢复队列记录供诊断。
- 验证：新增记忆存储和队列回归测试。

## 2026-09-21：补充今日改动说明和维护说明

- 新增：`docs/2026-09-21-今日改动说明.md`，面向使用者说明对话展示、消息流、统一长期记忆和工程记忆的变化。
- 新增：`docs/project-memory/2026-09-21-工程变更与维护说明.md`，面向后续开发 Agent 记录代码边界、验证方式和待处理风险。
- 重要风险：终端权限、跨会话 sandbox 上下文、搜索路径 canonicalization 和 PTY 超时/退出码仍需单独修复，本文档没有将其标记为已完成。

## 既有重要决策

- 工具执行展示使用真实 timeline/progress 事件，不保留人工拼装的假执行轨迹。
- 最终回复长度达到 provider 上限时，从截断位置续写，避免半句结束。
- 项目级知识和用户级长期记忆在产品运行时统一管理，但开发记录仍保存在本仓库工程记忆中。

## 2026-10-30：运行引擎的执行可靠性、调度与日志优化

- 影响文件：新增 `agent-engine/{run-journal,run-working-state,tool-runtime-policy}.ts`；修改 `agent-engine/{agent-runner,goal-planner,team-orchestrator,tool-dispatch,tool-result-context}.ts`、`services/{agent-os-scheduler,tool-dispatcher,remote-conversation-executor,symposium-execution-service}.ts`、`storage/agent-run-event-store.ts`、`ipc/{conversation,task}.ts`、`shared/types/runtime-run.ts`；新增 `tests/unit/{agent-runner-reliability,orchestrator-reliability,run-working-state,tool-runtime-policy}.test.ts`，更新既有 runner/事件存储/调度器/上下文压缩测试。更新架构、回归防护并新增 `docs/2026-10-30-Eva-运行引擎优化说明.md`。
- 执行：重复批次判断前移至派发前，调用参数采用键序无关的哈希签名；当前 run 内的操作调用 ID 防重放，失败操作保守停止，失败观察不缓存且最多原样重试一次。普通聊天读取后直接保留工具继续，不再额外发起无工具的完成检查；Goal 阶段预算检查保留。受控「读、改、回读、回答」由五次模型请求减少为四次。
- 调度与上下文：统一观察/操作、并发、缓存和工作区失效策略；审批仍独立校验。最多四个只读操作在途，按完成顺序回传，取消后不启动排队读取；消费者关闭先取消再等待。缓存限 128 项 / 30 秒，实时状态不缓存，潜在修改操作即使失败也失效文件缓存。旧事务压缩后注入有界工作参考，保留原请求、真实观察、待回读文件及证据定位，不持久化或替代验收。
- 生命周期与恢复：统一所有终态日志，调度器 ID 和子运行 `parentRunId` 接通；QQ、群聊及嵌套执行接入日志。JSONL 首次恢复序号后异步串行追加，兼容破损尾部且失败不毒化队列。已中断任务若存在操作记录或缺失日志，保留检查点手动继续；有只读证据时仍可自动恢复。Goal/Team 和队列不在操作后整步重试；修正 Team 不可重试错误仍进入下一次尝试、Goal 有失败步骤仍标完成的路径。
- 验证：先定向测试，再 `npm run typecheck`（node/web），最终全量 `npm test` **126 文件 / 1034 项通过**，较本轮开始新增 28 项。`npm run verify:ipc-boundary`、115 项打包文件规则、`git diff --check` 与 `npm run build` 均通过；构建保留既有 streamdown `use client` 忽略提示。测试覆盖真实临时 JSONL 的 100 次并发追加只读一次历史、写失败/破损尾部/重启序号、真实执行器的请求次数/取消/失败状态/缓存失效，以及 Goal/Team 在操作后的网络失败不重放。
- 剩余边界：模型测试使用受控 provider，未调用用户账号，不能宣称真实模型延迟、成本或长任务完成率已经改善。去重限当前运行，未提供跨进程外部副作用 exactly-once；恢复采用检查点手动继续保护不确定操作。日志仍假定单进程写入，首次载入/恢复查询仍读取历史，未增加归档/数据库/独立运行进程。工作参考为有界确定性整理，不等于语义总结或任务验收。保留本轮开始前全部未提交改动；未提交、推送或生成安装包。

## 2026-10-30：补充当日功能成果与技术交接文档

- 新增 `docs/2026-10-30-Eva-功能成果说明.md` 与 `docs/2026-10-30-Eva-技术实现与验证记录.md`，分别说明用户可感知的行为变化，以及执行循环、调度、日志、恢复、上下文和测试边界。
- 核对当前基线 `4541030`、代码实现、测试文件及本轮已完成的 126 文件 / 1034 项验证记录；区分今日基线中提交的既有循环修复、本轮未提交的优化和 10 月 29 日已有工作，不将全部工作区差异归为今日新增。
- 验证：检查两份 Markdown 的本地链接、内容与代码记录一致性及差异格式。本次仅新增文档并更新工程变更记录，未修改代码或新增运行约束，不重复运行应用测试。
- 剩余边界：真实模型长任务、实际耗时与费用对照仍未验收；未提交、推送或生成安装包。

## 2026-11-03：接入 Pi / DeepSeek Harness 与执行引擎切换层

- 新增真实框架引擎：Pi core / pi-ai 1.5.0、DeepSeek Harness core 0.2.1-rc.5、Cordis 4.0.5；全局配置默认 Eva，在通用设置中切换，新运行生效，子任务继承父运行快照。模型、上下文、工具授权、审批沙箱、流式事件、用量与日志继续由 Eva 管理，不加载框架原生 shell/凭据插件，不在失败后静默换引擎重试。
- 文件：新增 `shared/types/execution-engine.ts`、`main/agent-engine/execution-engine-worker.ts`、`resources/execution-engines/worker.mjs`、`renderer/components/settings/ExecutionEnginePanel.tsx`；修改 runner、Goal/Team、conversation/task/system IPC、config-store、App Server、远程会话、群聊与 SettingsDialog，所有生产 runner/orchestrator 构造均显式传入引擎。新增构建/独立探测脚本并更新 package/lock；新增引擎集成测试，更新配置与隔离浏览器检查。
- 运行：外部 Node >=22.19.0 独立进程承载框架循环，JSON 行回调模型和工具；API Key、完整输入历史及供应商私有思考保留主进程。外部工具串行，沿用共用观察缓存、失效/实时策略、详细模式、写后回读、截断续写、失败操作防重放、Goal 阶段检查和上下文压缩；模型请求有硬上限，取消结束框架进程。`run_started` 元数据记录引擎 ID，统一终态日志保留。
- 验证：先定向测试，再 Node/Web 类型检查，最终全量 **127 文件 / 1071 项通过**，其中新增真实框架集成测试 35 项、配置测试 2 项。三主题/宽窄 Electron 浏览器检查、受信 IPC 检查、115 项打包文件规则、生产构建及差异格式检查通过。构建生成包含 120 个已安装包的 asar 外资源，两框架在仓库外临时目录完成「模型 → 工具 → 模型 → 结束」。首轮并行检查有一个既有 ACP 测试 5 秒超时，18 项定向复测及最终全量均通过；未放宽超时。保留既有 streamdown 指令忽略提示。
- 文档：新增 `docs/2026-11-03-Eva-多引擎使用说明.md`、`docs/2026-11-03-Eva-多引擎实现与验证.md`，更新 PROJECT_MEMORY 索引、架构及回归防护。系统 npm 11.19.1 启动异常，使用忽略目录内的 npm 10.9.4 CLI 验证，未修改系统安装。
- 剩余边界：仅验证 Windows / Node 24.22.1，Node 可执行文件由用户环境提供；未生成安装包、未测试其他操作系统。测试运行真实框架但模型响应受控，未调用用户账号，不能宣称长任务完成率、延迟或费用已改善。框架会话按运行重建，不迁移在途状态，不提供完整 Pi coding-agent / DSH CLI 或跨进程副作用 exactly-once。保留既有未提交改动；未提交或推送。

## 2026-11-03：Pi / Harness 原生提示词、上下文与核心工具接管

- 用户要求切换引擎后使用框架自己的核心执行实现。原生分流前移到 Eva 提示词/ContextManager 构建之前；Pi 使用 coding-agent 原生提示词、Agent、内存 SessionManager、compaction、read/edit/write/ls 和平台 shell；Harness 使用原生 Session/Projection、文件工具/观察策略、平台 shell/Subprocess、附件和 compaction-basic。Eva 保留界面、模型连接/密钥、权限、审批、沙箱、统一日志及显式扩展工具；Eva 模式保持原逻辑。
- 影响文件：新增 `main/agent-engine/{native-engine-runner,native-tool-policy}.ts`、`shared/tool-semantics.ts`、`resources/execution-engines/{pi,harness,model-codecs}.mjs`；改造 `agent-runner.ts`、`context.ts`、`execution-engine-worker.ts`、worker、`file-service.ts`、`providers/{base-provider,openai}.ts`、`shared/types/provider.ts`、`tool-runtime-policy.ts`、conversation IPC、MessageBubble、ToolCallView 和 ExecutionEnginePanel。更新构建/独立探测脚本、package/lock、引擎集成及 provider/工具语义测试，新增原生权限和来源展示测试；同步两份多引擎文档、架构和回归防护。
- 边界：真实原生 I/O 先经过能力、canonical 路径/链接、只读目录、精确可写范围及审批检查；命令使用沙箱包装后的 argv，由 SDK 执行，精确文件范围运行不提供 shell。Harness 在解析和实际写入分别重检。无项目会话提供运行 cwd，但不新增目录授权；根 AGENTS.md 经授权、有界读取。保留 Pi PowerShell UTF-8 初始化。原生模式不使用 Eva 的文本工具信封修复、缓存、截批、强制回读或完成探针；网页/MCP/表格等 Eva 扩展仍明确标识。
- 恢复和记录：损坏或非对象工具 JSON 交给原生参数错误处理并继续本轮，历史传输保留原始参数，禁止执行补猜参数；同时验证无必填参数的扩展不会被误调用。原生/扩展来源来自真实协议，不由所选引擎猜测。保留失败操作/调用 ID 防重放、供应商诊断和上层 Goal/Team。原始模型响应可在框架内部回放，API Key 不进入 worker，也不把思考写成执行证据或工程记忆。
- 验证：先定向测试，再 Node/Web 类型检查，最终全量 **129 文件 / 1104 项通过**（`--maxWorkers=2 --minWorkers=1`），其中真实原生后端集成 55 项、独立权限 6 项、来源展示 4 项。测试把 Eva 核心执行体替换为抛错函数，仍由 SDK 实际读改文件、运行命令，并覆盖图片、原生压缩、越界/审批、参数同轮恢复、消费者关闭及切换。完整回归发现 Windows 强制取消过早返回的竞态，修正为有界等待 taskkill 收尾；保留真实 PID 退出和延迟写入不存在的断言，未放宽测试超时。受信 IPC、115 项打包规则、格式检查、隔离 Electron 浏览器检查和生产构建通过；构建包含 217 个已安装依赖包及全部 worker 模块，保留既有 streamdown 指令提示。构建使用忽略目录内 npm 10 CLI，未改系统 npm。
- 剩余边界：所有模型响应受控，未调用用户模型账号，不能据此承诺真实长任务完成率、延迟或费用；仅验证 Windows / Node 24.22.1。Node 本身仍需外部安装；原生会话按运行重建，未自动载入完整 CLI 配置、用户插件或独立凭据，不提供在途状态互迁及跨进程副作用 exactly-once。未生成安装包、提交或推送，保留既有未提交工作；当前已启动的 Eva 需重启才能加载新主进程。
- 独立产物：最终构建复制到仓库外临时目录后，Pi 和 Harness 均通过「原生读取 → 编辑 → 原生命令 → 回读验证 → 结束」探测，校验真实修改及命令生成文件，未借用开发仓库的依赖。

## 2026-11-04：Agent 宿主的原生会话、公开事件与前端适配

- 问题：此前虽已调用原生核心工具，但会话仍逐轮重建，适配器收齐响应后才发原生流，桌面 IPC 仍重组为 Eva 进度摘要；默认角色、轮数、并发和缺少原生长任务插件也会影响体验。本轮以 Eva 画板/插件宿主为边界，让执行与公开展示语义来自所选 SDK。
- 运行和持久化：改造 `resources/execution-engines/{worker,pi,harness,model-codecs}.mjs`、`agent-engine/{agent-runner,native-engine-runner,execution-engine-worker,native-tool-policy}.ts`，新增 `native-session.ts`。模型传输与原生事件并行推进，终态等待用量收尾；Pi SessionManager 文件、Harness JSONL/附件/检查点保留原生状态。游标在正式模型请求通过 SDK 检查点后确认，原生续接不重建渲染历史；生命周期服务在删除/截断时失效状态。原生预算默认 1000 次/16384 输出 Token，显式内部预算保留；不强制 SDK 串行，显示设置不关闭慢思考，未修改内置角色不注入原生模式。
- Harness：增挂原生 todo、goal/goal-round-driver/tool-goal、llm-retry 和持久化插件。原生目标/待办替换相应 Eva 入口，连续回合由 SDK 驱动；临时模型请求重试不重放工具。工具结果取最终 `tools/result`，工具展示定义来自 `presentCall/presentResult`。更新 package/lock，SDK 版本继续固定为 Pi 1.5.0 / Harness 0.2.1-rc.5。
- 公开展示：新增 `shared/types/native-agent.ts`、`shared/native-agent-transcript.ts`、`chat/NativeAgentView.tsx`；修改共享 Agent/会话/引擎类型、tool-semantics、conversation IPC、chat-store、MessageBubble、MessageList、TaskWorkspacePanel、ExecutionEnginePanel 和局部主题 CSS。公开文字不经 Eva 摘要或源文本重写，消息/工具 ID 隔离并保留重复尝试，连续增量无损合并。原生 Goal/待办在聊天和任务区显示，旧 Eva 扩展记录另行标识；过程限高、最新事件跟随及用户上滑优先，答复独立呈现，暗色原生正文使用主题文字色。布局状态不持久化，私有推理不进入公开事件。
- Windows 兼容：新增 `resources/execution-engines/windows-fs-compat.mjs`，定位到 SDK 在读后立即编辑时可能返回 ReplaceFileW 1175。仅在原/暂存文件元数据身份不变时，以累计不足一秒的有界退避重试未提交的原子发布，保留零标志/DACL 与 SDK 读改/版本逻辑；1176/1177、未知错误、文件变化和取消不重试。没有切回 Eva 文件执行器或重跑整个编辑动作。
- 验证：定向测试后 Node/Web 类型检查通过，最终全量 **132 文件 / 1134 项通过**（`--maxWorkers=2 --minWorkers=1`）。原生集成由 55 增至 68 项，新增展示投影/卡片 8 项、游标 3 项、原子发布 5 项及流状态 1 项；真实 SDK 验证跨轮续接、供应商结束前文字到达、Goal 无需新用户消息自动续轮、待办、网络恢复且写入只执行一次、原生展示定义、权限/图片/压缩/取消。受信 IPC、115 项打包规则通过；隔离 Electron 浏览器验证现有设置/工作台及两后端三主题、360/620px、完整输出、答复分区、对比度和用户上滑优先，并目视复核截图。Windows 发布错误与模型用量收尾竞态在回归中修复，未放宽旧测试超时。
- 文档：新增 `docs/2026-11-04-Eva-Agent宿主使用说明.md` 与 `docs/2026-11-04-Eva-Agent宿主实现与验证.md`；旧多引擎说明标记历史版本并链接当前说明，更新 PROJECT_MEMORY、架构及回归防护。
- 最终产物验证：更新 `scripts/{prepare-execution-engines,verify-execution-engines}.mjs`，生产构建通过，包含 234 个依赖包及 5 个 worker 模块；正常仓库外探测 exit 0，资源与用户项目分别位于独立临时目录，Pi/Harness 各完成 6 次模型请求、5 次原生工具调用并核对实际文件内容。首轮独立探测曾复现 1175，累计 100ms 退避不足；最终累计 910ms、相同身份检查和取消保护下，重新通过全量 132/1134、类型检查、构建及独立探测。未确定临时发布拒绝的具体来源，未扩大可重试错误范围。
- 剩余边界：模型响应受控，未使用用户账号测真实长任务完成率、耗时或费用；不是完整 Pi TUI/Harness Web 与所有插件、凭据、CLI 配置或附件展示组件的移植。仅验证本机 Windows / Node 24.22.1，Node 仍外部安装；SDK 文件发布接口升级须复核，不提供跨进程副作用 exactly-once。保留既有未提交工作，未提交、推送或制作安装包；运行中的旧 Eva 主进程需要重启。

## 2026-11-04：澄清全部磁盘与工具审批，修正审批目录显示

- 根因：会话 `full-access` 只控制文件访问范围，全局审批默认 `safe`；标题栏固定英文 `Full access` 容易被理解为所有工具免确认。原生工具仍走 Eva 宿主审批，不是 Harness 自行重复询问。
- 修改 `chat/ChatPanel.tsx`、`renderer/lib/ui-copy.ts`：标题栏复用输入框的本地化文件范围文案，提示独立的工具审批入口和沙箱限制。修改 `services/tool-approval-policy.ts`：写入/编辑卡片使用宿主请求的工作目录，忽略模型参数里的同名字段，避免真实工作区显示成 `(default)`。未改用户配置、审批默认值或权限语义。
- 测试：`native-tool-policy.test.ts` 新增 Pi/Harness 各自全部磁盘范围下 `safe` 拒绝、`off` 不出卡的 4 项；`tool-approval-policy.test.ts` 新增 2 项真实请求目录展示，防止模型参数误导。浏览器夹具验证标题栏中文文案及审批说明；更新宿主使用说明和回归防护。
- 验证：定向 3 文件 / 51 项及 Node/Web 类型检查通过；全量 **132 文件 / 1140 项通过**（`--maxWorkers=2 --minWorkers=1`）。隔离 Electron 验证文件范围标签和审批说明，既有设置/工作台及原生展示检查均通过，并目视核对截图；首轮界面检查被文档保存触发开发服务重载打断，文件静止后按原断言重跑通过。生产构建（234 个依赖包）与 `git diff --check` 通过，保留既有 streamdown 指令提示。
- 剩余边界：审批和沙箱按运行快照生效，修改配置不会替已经展示的卡片作决定；启用沙箱仍会组合出至少 `safe` 的审批，规划模式仍只读。未更改正在运行的用户会话。

## 2026-11-04：按用户要求将完全访问扩展为工具免审批

- 需求变更：用户明确要求权限菜单的完全访问同时放行工具，取代上一条记录中“仅文件范围”的语义。本地 `full-access` 会话的已启用文件、命令、浏览器、MCP/技能等工具免逐次审批；其他档位恢复全局策略。
- 文件：`services/execution-policy.ts` 根据本地会话快照生成独立审批配置；`ipc/{conversation,task}.ts`、`symposium-execution-service.ts` 接入所有本地运行入口，子 runner 沿现有通道继承。`shared/types/conversation.ts`、InputBar、ui-copy 更新权限语义/名称/说明；同步浏览器夹具、执行策略及原生集成测试和两份宿主文档、架构、防护。
- 边界：只覆盖本次运行的审批，原始文件授权布尔值不能触发覆盖；不改全局偏好、不增加 session 类别授权。沙箱、规划只读、精确路径、禁用工具及取消保留；App Server/ACP 与 QQ 的远程审批未放宽。切换按下一次运行生效，旧 `accessScope` 兼容但显式档位优先。
- 验证：定向 5 文件 / 132 项、Node/Web 类型检查、全量 **132 文件 / 1149 项**、隔离 Electron 界面检查及生产构建（234 个依赖包）通过，`git diff --check` 通过。新增 7 项策略/继承测试及 2 项真实原生 SDK 集成，验证文件、命令、扩展免审批、切回恢复、全局配置不变、规划/取消与子 runner；同步接线守卫要求所有本地入口提供会话快照。目视核对「完全访问」标签；保留既有 streamdown 指令提示。未主动决定用户在途审批，未调用真实模型账号、提交或推送。

## 2026-11-04：模型选择旁增加实际生效的思考档位

- 新增 `shared/model-reasoning.ts` 与 `renderer/lib/reasoning-copy.ts`；扩展 provider 类型/能力、typed IPC/preload、ConfigStore、ProviderRegistry 和各协议适配器。InputBar 按连接能力显示档位并保存，编辑连接保留偏好；注册/热更新保留 transport、思考元数据。原子保存连接/模型/档位，替换 provider 使在途运行保持快照。
- 修改 Eva runner 与 native runner，选择独立于过程显示，默认不强制接口参数；OpenAI/Responses effort、DeepSeek thinking+effort、Anthropic 自适应/预算分别转换。预算不超输出上界，网关拒绝显式档位不静默删除；未知能力不展示同一套按钮。上游模型列表的真实 effort 元数据优先，DeepSeek 新别名及旧别名按已核对文档支持思考。
- 新增 `model-reasoning.test.ts`，扩展 provider/config/真实 SDK 集成及浏览器夹具，验证参数、存储恢复/隔离/失败、协议差异、provider 快照、三个引擎与窄布局。初轮定向暴露夹具缺少 Anthropic usage、测试环境安全存储不可用以及旧 DeepSeek 别名断言，修正测试输入/预期后相关 67 项通过，原生 78 项通过；没有放宽执行断言。
- 更新两份宿主文档、架构及回归防护。官方接口参考见技术文档；未调用用户模型账号、未改凭据或全局工具授权。完整验证收尾后补记。
- 兼容：发现旧工具探测留下 `source: probed / supportsReasoning: false`，但未测试思考；以独立 `reasoningSource` 刷新推断，保留明确声明，菜单和运行档案同步。首轮浏览器夹具只记录保存调用、未在再次读取时返回保存值，补齐模拟存储后按原断言重跑。
- 界面回归发现通用 Select 的图标模式隐藏当前标签，思考控件改为图标与档位文字一同显示，保留切回模型后能看见已保存档位的断言。
- 最终验证：Node/Web 类型检查、受信 IPC、115 项打包规则、隔离 Electron 界面检查及生产构建（234 个依赖包）通过。最终独立全量 **133 文件 / 1173 项通过**（`--maxWorkers=1 --minWorkers=1`）；没有放宽超时、权限或工具效果断言。浏览器覆盖档位菜单、保存/切回、三主题、360/620px 与 4.5:1 文字对比度，已目视核对亮色窄屏和暗色菜单截图。
- 仍需观察：一次并行全量在既有 Harness 文件编辑上复现 ReplaceFileW 1175；两引擎的 2 项实际读改回读定向复验及最终独立全量均通过，未修改原子发布守卫或扩大重试范围。不能据此声称 Windows 间歇性发布拒绝已根除；真实模型延迟、费用和思考质量仍未使用用户账号验收。未提交、推送或生成安装包。

## 2026-11-04：统一对话阅读规范，保留各引擎原始结果

- 用户边界：只治理前端展示，不修改 Eva/Pi/Harness 的执行、提示词、公开事件或原始答复。新增 `docs/CONVERSATION-READING.md` 固定层级、间距、强调、引用、表格、代码及执行记录规则；不从关键词猜测重点，不生成语义摘要。
- 影响文件：新增 `chat/ExecutionDetails.tsx`、`styles/conversation-reading.css`、`tests/unit/conversation-reading.test.ts`；修改 `chat/{MessageBubble,NativeAgentView,ToolCallView}.tsx`、`agents/OutputFormatPanel.tsx`、原生浏览器夹具与 runner，同步架构和回归防护。新阅读作用域仅用于聊天正文/公开汇报/原生旁白，其他 Markdown 文档视图保持独立。
- 三种静态渲染器与流式展示共用主题文字色、标题比例、600 强调字重、统一间距和中性边线；保留字体与字号，聊天不再叠加旧艺术字/配色/格式装饰。处理 Streamdown 使用 span 表示强调及自带表格/列表/代码容器的差异；代码限高滚动并统一主题配色。目检修正浅色代码文字和深色表头继承旧主题导致的对比度问题。
- 执行记录与用量/耗时默认折叠，运行中正文持续可见。展开保留完整工具参数、反馈、公开旁白和原生来源，原生活动继续限高滚动并保留用户上滑优先；侧栏的原生目标/待办不折叠。展开状态仅属 DOM/renderer，不改会话和 SDK 日志；复制返回原始 Markdown。摘要只统计工具调用、报错和停止后的未确认项，不据此宣称任务完成；已结束未确认工具不转圈，空字符串结果不误判为执行中。
- 设置：所有渲染器均提供字体/字号；旧外观偏好保留并折叠，说明当前聊天由统一规范控制。只修改展示文案和布局，没有写回用户配置或改变生成规则。
- 验证：定向 **4 文件 / 28 项**、Node/Web 类型检查、全量 **134 文件 / 1182 项**（单 worker）、受信 IPC、115 项打包规则及生产构建通过，构建仍含 234 个引擎依赖包，保留既有 Streamdown use-client 提示。确认生产 CSS 包含最终规范。隔离 Electron 检查 Eva/Pi/Harness × 三渲染器 × 三主题 × 360/620px，验证计算样式一致、表头/代码主题配色、无横向溢出、默认收起、源数据/复制不变、流式正文可见、字体字号及原生活动跟随。最终截图 `tmp/ui-check/reading-{renderer}-{theme}-{width}.png`，已目检深色窄屏与静态/流式浅色宽屏；早期断言修正为实际元素可见性及应用 rem 基准，没有放宽原始内容和执行断言。
- 边界：原文自身冗长或强调结构欠佳时仍完整保留；前端不能替代引擎做语义取舍。界面使用受控公开事件，未调用用户模型账号，不代表真实任务质量验收；既有 Windows 原子发布风险不因展示回归通过而消失。本轮未提交、推送、生成安装包或重启用户正在运行的 Eva。

## 2026-11-04：柔和对话字体与真实字号

- 问题：Windows 下原标题实际落到 MicrosoftYaHei-Bold；默认字号标签为 15px，正文却在 14px 应用根上使用 0.9375rem（实际约 13px）。原生深色配色规则还会覆盖新阅读墨色，形成更强亮度。此次只调整前端字体/字级/字重/墨色/留白，不修改引擎、提示词或原始内容。
- 新增 `styles/typography.css`，用 local 字体映射本机 HarmonyOS Sans SC Regular 与独立 Medium 字体族；UI 默认栈优先真实 CJK 字形，未安装时回退平台无衬线。阅读正文 400，标题/强调/表头 500，关闭合成字重；正文默认 15px，行高 1.88、微量字距及 70ch 阅读宽度，正文石墨色/深色雾白色。没有使用模糊、描边或阴影处理字形。
- 新增 `lib/reading-typography.ts`，由聊天与 OutputFormatPanel 共同消费实际 13/14/15/16/17/18/20px；不更改应用根 14px 或写回用户字体配置。更新 `index.css`、`conversation-reading.css`、MessageBubble、OutputFormatPanel；原生旧深色规则排除统一阅读作用域，显式衬线/等宽/macOS 偏好保留。同步展示规范、架构与回归防护。
- 验证：定向 **4 文件 / 29 项**、Node/Web 类型检查、全量 **134 文件 / 1183 项**（单 worker）、完整隔离 Electron 界面检查通过。增加 `reading-runner.cjs` 与 `verify-ui.mjs --reading`，通过 Chromium 实际 glyph 字体验证三渲染器/三主题/360与760px：标题实际 HarmonyOS_Sans_SC_Medium，正文实际 HarmonyOS_Sans_SC；400/500 字重、禁用合成、实际15px、根14px及统一墨色均有断言。完整界面检查继续覆盖 Eva/Pi/Harness、原始复制、布局与360/620px；已目检亮色宽屏和深色窄屏。截图及字形记录为 `tmp/ui-check/typography-{theme}-{width}.png` 和 `typography-fonts.json`，保留前版截图供对照。
- 生产构建通过（234 个引擎依赖包），保留既有 Streamdown use-client 提示；确认输出 CSS 包含本地字体映射，`git diff --check` 通过。
- 边界：使用本机字体，不下载、安装或打包字体文件；其他机器的字形会受已安装字体影响。界面夹具不代表真实模型质量验收；未提交、推送、生成安装包或重启用户现有会话。

## 2026-11-04：公开说明与连续工具批次交替展示

- 按用户提供的简约工具行参考调整展示：移除整轮执行面板，公开说明始终位于工具列表外；说明之后的工具另起一组，只有相邻工具合并。每组独立折叠/限高滚动，工具与命令使用无卡片边框的轻量行，命令摘要保持原样，完整参数、SDK 卡片/原始反馈及真实来源仍可展开。保留已调整的字体规范。
- 文件：新增 `renderer/lib/execution-activity.ts`、`chat/ToolActivityList.tsx`、`tests/unit/execution-activity.test.ts`；修改 NativeAgentView、MessageBubble、ExecutionDetails、ToolCallView、conversation-reading.css、原生浏览器夹具/runner/reading-runner，扩展 native-tool-view 测试，同步展示规范、架构和回归防护。
- 原生显示沿用已有 SDK 消息/工具投影顺序；Eva 公开汇报与工具用已有时间戳合并，同刻汇报优先、各流保持原顺序。分组键取首个工具，追加不会重建已有列表。每组独立跟随新增工具，用户上滑优先；说明不进入滚动/折叠容器，侧栏原生目标/待办继续直接显示。私有供应商推理不进入公开链路，未改变引擎、工具执行、提示词、授权、原始事件或会话 schema。
- 验证：定向 **5 文件 / 48 项**、Node/Web 类型检查、完整隔离 Electron 检查及最终 `--reading` 检查通过。新场景覆盖三引擎 × 三主题 × 360/620px，断言“说明/工具组/说明/工具组/说明”顺序、说明不被折叠、独立展开、命令摘要、原始对象不变、无横向溢出和无卡片边框；30 个工具的真实滚动夹具验证内部限高、跟随及用户上滑。目检 `tmp/ui-check/activity-{engine}-{theme}-{width}.png`，补齐 Eva 命令摘要并让其文字继承可读的次要文字色。源文本、复制、字体与既有工作台检查继续通过。
- 全量结果：**135 文件中 134 通过，1190 项中 1189 通过**；Harness 的真实 read/edit/read 再次遇到此前记录的 Windows ReplaceFileW 1175。随后两引擎的同名真实读改回读定向 **2 项通过**；未修改 SDK/原子发布守卫，未放宽断言，不能据单项复验宣称间歇故障消失。其余前端/运行回归通过。
- 生产构建（234 个引擎依赖包）与 `git diff --check` 通过，保留既有 Streamdown use-client 提示；新工具列表与分段规则已进入生产产物。
- 边界：历史记录缺少更细顺序时仅使用已有时间戳，不伪造新执行序号；“思考放外面”指原本公开的说明，不展示模型私有思维链。界面为受控事件验收，未调用真实模型账号；未提交、推送、生成安装包或重启用户正在运行的会话。

## 2026-11-04：整理本地改动并提交至 develop

- 按用户要求提交并推送本地项目工作：范围覆盖此前尚未提交的原生 Pi/Harness 引擎与会话、执行可靠性、权限与思考档位、技能/确定性代码生成、对话阅读及分段工具展示、测试和相应文档。版本保持 0.1.206，不生成安装包或标签。
- 提交准备基于 `4541030`，当前 develop 与新获取的 origin/develop 一致；沿用现有远程分支，使用普通推送。
- `.gitignore` 增加 `.tmp-design/`，排除与产品代码无关的本地文档设计脚本、图片和 Python 缓存；文件保留本地。候选共 144 个文本文件，约 3.3 MB；检查未发现疑似凭据，构建输出、依赖和临时验证产物继续忽略，差异空白检查通过。
- 复用本轮既有验证，不宣称重新运行：48 项定向、Node/Web 类型检查、隔离界面和生产构建通过；全量 1189/1190 通过，Harness Windows ReplaceFileW 1175 的单项复验两引擎均通过。该间歇风险未解决，详细记录保留在上一条。
- 暂存检查补齐两份 2026-10-21 文档的格式：元信息行的双空格换行改为显式 Markdown 换行，保留渲染效果；144 个暂存文件的空白检查与候选凭据扫描通过。

## 2026-11-05：真实聊天背景与代码格式对齐预览，版本 0.1.207

- 问题：独立消息预览显示外壳渐变，真实 ChatPanel 的近白背景却覆盖了它；未标语言的代码围栏还被按行内代码处理，叠加灰底/小字，路径可能误成标签。本轮聚焦背景与字体格式，不改变已有字号偏好或引擎输出。
- 修改 `src/renderer/index.css`，实际聊天区域与预览共享淡紫蓝 `--conversation-canvas`，保留深色/星空覆盖；`chat/MessageBubble.tsx` 用块级上下文区分围栏与行内代码，并移除 code 元素上的 HAST node 属性。真正的行内路径、原文和复制语义保持不变。
- 验收补齐真实 `App → ChatPanel → MessageList → MessageBubble`，不再只用独立气泡截图。新增 `tests/browser/reading-content.ts` 共用演示内容，修改 native-agent/workspace 夹具和 reading-runner；三主题、三渲染器比较实际背景、字体、墨色、围栏格式与窗口版本，检查溢出/界面错误。截图 `tmp/ui-check/real-{app,chat}-{theme}.png` 为真实组件树的演示内容，已目检亮色实际页面；不是模型执行质量证据。
- 版本同步递增为 **0.1.207**：`package.json`、lockfile 顶层/根包、`src/shared/constants.ts`。新增 `tests/unit/application-version.test.ts` 守住一致性；AGENTS.md、PROJECT_MEMORY.md 记录每批交付递增版本号及当前暂停安装包，同步展示规范、架构和回归防护。
- 验证：未标语言围栏先复现红灯，再修正；定向 **4 文件 / 23 项**、Node/Web 类型检查、最终全量 **136 文件 / 1192 项**（单 worker）、`verify-ui.mjs --reading` 与普通 electron-vite 生产构建通过。构建日志 `tmp/ui-check/source-build-0.1.207.log`，保留既有 Streamdown use-client 忽略提示；生产主进程/renderer 已包含 0.1.207 和共享渐变。
- 打包边界：用户暂停前，基于已推送的 `3edf2af` 曾生成旧版 `dist/2026-11-05-windows-x64/Eva Setup 0.1.206.exe`；未运行安装器，目录已用 NOT_CURRENT.txt 标明旧版。暂停后只做源码验证/普通构建，**没有生成 0.1.207 安装包**，没有重启用户会话、提交或推送本轮修改。
- 剩余边界：字体仍取本机安装与用户偏好，其他机器字形可能不同；未调用用户模型账号。全量本次通过不等于此前 Harness Windows ReplaceFileW 1175 已解决，本轮未修改执行运行时。

## 2026-11-05：聊天与右栏共用连续画布，版本 0.1.208

- 问题：0.1.207 只对齐独立消息与聊天背景，工作区仍有自己的渐变，右栏还有近白底；相同渐变若各列重画，也会因坐标起点不同产生色块边界。此次把 App 外壳设为唯一背景所有者，聊天、workspace、桌面右栏及展开工作区透明，移除深色/星空的重复半透明叠底。
- 文件：修改 `src/renderer/index.css`、`tests/browser/reading-runner.cjs`，同步 package/lockfile/共享版本常量为 **0.1.208**；更新展示规范、架构与回归防护。输入框和紧凑便签保留独立表面，窄屏模态抽屉使用主题表面与原遮罩；未改变字号、字体偏好、会话数据、引擎或工具执行。
- 验收：浏览器检查先在旧版复现工作区重复渐变红灯；改为检查共同外壳背景、各结构层透明和聊天/右栏空白边界的实际像素。采样避开滚动条、便签阴影和输入框；覆盖三主题/三渲染器、1440/1680px、右栏开关/展开/还原，以及 620px 模态抽屉。截图 `tmp/ui-check/real-app-{theme}.png` 已包含打开的右栏，目检亮色真实 App 组件树及暗色背景；内容为演示数据。
- 验证：定向 **3 文件 / 34 项**、Node/Web 类型检查、`verify-ui.mjs --reading` 与完整隔离 Electron 界面检查通过；最终独立全量 **136 文件 / 1192 项通过**。普通 `npm run build` 通过，包含 234 个已安装引擎依赖包，保留既有 Streamdown use-client 忽略提示；日志为 `tmp/ui-check/{canvas,ui,tests,build}-0.1.208.log`。`git diff --check` 通过；没有生成安装包、提交、推送或重启用户会话。
- 剩余边界：截图/像素验证基于当前 Windows/本地字体与演示数据，不代表真实模型任务质量或其他平台的字形验收；原有 Harness Windows 原子发布风险不属于本次展示修复。

## 2026-11-05：恢复浅色画布的淡紫与冰蓝透光层次，版本 0.1.209

- 用户反馈连续画布仍显灰、缺少参考预览的水晶质感。取色对比发现大部分空白底色接近，主要差异在桌面尺度的颜色分布；此次仅调整 `src/renderer/index.css` 的 `--conversation-canvas`，以宽幅淡紫/冰蓝径向光色场叠加珠光线性底色，仍由 App 外壳统一绘制，未恢复各列独立背景。
- 同步 package/lockfile/共享版本常量为 **0.1.209**，更新展示规范、架构、回归防护。字体、字号、文字清晰度、引擎输出/数据以及深色/星空的外壳配色不变；没有下载纹理、加文字模糊或改写原始回复。
- `tests/browser/reading-runner.cjs` 在实际 App 的阅读区空白与右栏空白取样颜色/亮度；先在 0.1.208 复现紫色层次缺失，再验证 1440/1680px、右栏打开及窗口缩放后的配色。记录 `tmp/ui-check/crystal-palette.json`：1440px 下阅读边缘由 RGB 241/243/254 调整到 235/232/254，右栏样本为 237/247/255；样本避开头像、文字、滚动条与卡片。颜色断言仅防止层次退化，不能证明主观质感完全一致。
- 验证：定向 **3 文件 / 34 项**、Node/Web 类型检查、`verify-ui.mjs --reading`、最终独立全量 **136 文件 / 1192 项**及普通 `npm run build` 均通过，`git diff --check` 通过；原有三主题/三渲染器、字体、围栏、版本、连续边界、开关/展开与窄屏抽屉检查继续通过。构建含 234 个引擎依赖包，保留既有 Streamdown use-client 忽略提示。已目检真实 App 组件树，交付截图为 `tmp/ui-check/crystal-{app,chat}-0.1.209.png`，保留旧版对照 `canvas-before-0.1.208.png`；均为演示内容。继续暂停安装包，未生成 0.1.209 安装器。
- 剩余边界：仅在当前 Windows/显示缩放验证，其他显示器与平台的颜色、字形及低位深渐变需实际设备验收；未调用真实模型账号，原有运行时风险未在本轮修复。没有提交、推送或重启用户会话。

## 2026-11-05：按用户确认打包 Windows 0.1.209

- 用户确认当前视觉效果并明确恢复打包。本轮只将已验收的 **0.1.209** 制作为 Windows x64 NSIS 安装包，不改产品代码或递增同一版本；更新 AGENTS.md、PROJECT_MEMORY.md、架构及回归防护中的暂停状态与分发规则。
- 产物：`dist/0.1.209-windows-x64/Eva Setup 0.1.209.exe`，226,915,713 字节（216.4 MiB）；安装器 ProductVersion/FileVersion 均为 0.1.209。附 `checksums.sha256` 与 `package-verification.json`，SHA-256 为 `5b732dc914bea4108c00deaa11f2e2c140cfdc02a76884be45dc0d738b75bde5`；保留旧版目录，不将 0.1.206 标成当前产物。
- 命令：electron-builder 25.1.8 `--win nsis --x64 --publish never --config.directories.output=dist/0.1.209-windows-x64` 成功。复用刚完成的 0.1.209 类型、界面、1192 项测试及普通构建结果，没有宣称本轮重复执行；重新通过 115 项打包文件规则。
- 产物验证：ASAR 中 manifest 为 0.1.209，全部 9 个 out 文件与当前构建逐文件 SHA-256 一致，含最新水晶配色；所有 worker 模块与资源源文件一致。打包后的 Electron 33.4.11 以已确认启用的 RunAsNode 模式加载 ASAR 内 node-pty/koffi 成功，不启动产品主进程。另从实际打包资源复制到仓库外临时目录，两引擎均完成原生读取、编辑、命令、回读及结束，临时路径按既有守卫清理；模型响应受控，不涉及真实账号。
- 边界：沿用现有未签名 NSIS 配置，未运行安装器或改动用户数据/现有会话；未验证真实安装升级流程和其他平台。Pi/Harness 仍要求外部 Node >=22.19.0，Node 本身不在安装包内；既有字体与 Windows 原子发布风险保留。没有提交、推送或发布远程版本。

## 2026-11-05：整理当日两份 Markdown 交付文档

- 新增 `docs/2026-11-05-Eva-更新成果说明.md` 与 `docs/2026-11-05-Eva-技术实现与验证记录.md`，分别面向使用者/产品评审和开发维护/发布交接；PROJECT_MEMORY.md 增加索引。
- 依据当日 0.1.207—0.1.209 变更、代码、既有验证日志与包内报告，记录真实页面/预览、连续画布、水晶配色、普通围栏、版本规则和 Windows 安装包；明确原生引擎、柔和字体和工具分组属于此前能力，不重复计作今日新增。
- 本轮仅归档已交付的 0.1.209，不修改产品代码/应用版本或重建安装包，不重复运行应用测试。文档验证包括本地链接、版本/测试数量、安装器大小与 SHA-256 的一致性及差异格式检查。
- 剩余边界：临时截图/日志与 dist 产物不随 Git 分发；真实安装升级、跨平台显示、真实模型长任务及既有 Windows 原子发布风险继续保留。没有提交或推送。

## 2026-11-06：探测误判修复、全局图像路由与 generate_image 缩略图，版本 0.1.210

- 问题：接入生图模型后界面显示「不支持工具调用」。旧探测把一次瞬时失败（超时、429、5xx、网络中断）直接写成 `supportsTools: false` 的永久结论，运行器据此整轮拦截，模型连普通工具都无法调用。同时仓库还没有生图工具，用户需要「全局单独设置图像连接+模型」并把生成的图「在对话里直接显示缩略图」。
- 探测判定：新增 `src/main/services/model-capability-probe.ts`，只有 400/404/422 且响应明确提到 tools 并带拒绝措辞时才记为 `unsupported`；其余失败一律 `inconclusive` 并保留 `lastError`，不写 `supportsTools: false`。`src/main/storage/config-store.ts` 的 `repairTransientProbeVerdicts()` 在启动时迁移已落盘的瞬时误判（`probeStatus: 'unsupported'` 但错误可复现为瞬时类），运行器只拦 `supportsTools === false`。真机确认 `gpt-image-2.6` 的能力档已变为 `inconclusive` 且该模型能正常跑原生一轮。
- 生图工具：新增 `src/main/tools/image-generation-tools.ts` 的 `generate_image`，读全局 `imageGeneration`（`providerId` + `model`），与聊天路由完全独立；经 provider 的 `generateImage` 走 `/images/generations`，校验魔数（png/jpeg/webp）后写入工作区 `.eva/generated-images/image-<时间戳>-<随机>.<ext>`，审批类别为 `workspace-write`；`TOOL_CATALOG_VERSION` 升到 36。设置页新增 `src/renderer/components/settings/ImageGenerationPanel.tsx`（连接下拉 + 模型输入 + 保存/清除），`RENDERER_CONFIG_KEYS` 放行 `imageGeneration`。
- 缩略图链路：`ToolResultImageRef` 经原生运行器（`native-engine-runner.ts` 的扩展工具 `tool_end`/`tool_result` 携带 `images`）、`ipc/conversation.ts`（`toolResultImages` → `ToolCall.images`）落到会话；`NativeAgentView` 汇总结果图并在折叠工具组外侧渲染 24×24 缩略图（`ToolActivityList` 新增 `attachments` 槽，批次收起时仍可见）。`native-agent-transcript.ts` 的 `tool_end` 改为合并而非覆盖，避免 SDK 后到的完成帧抹掉 Eva 结果里的图片。
- 验收：真机选择图像连接与 `gpt-image-2.6` 并保存；原生引擎一轮触发审批「允许（本次）」→ `generate_image` → 工作区生成 PNG → 会话落盘 `toolCalls[].images` → 收起状态下缩略图可见（证据截图 `tmp/evidence-generate-image.png`）。随后删除测试会话与生成的图片/空目录。定向新增 `tests/unit/model-capability-probe.test.ts`、`tests/unit/image-generation.test.ts`，并补 `execution-engines`、`native-agent-transcript`、`config-store`、`tool-catalog`、`tool-approval-policy` 用例；`npm run typecheck` 通过，全量 **138 文件 / 1219 项**通过。
- 版本：`package.json`、lockfile 顶层/根包与 `src/shared/constants.ts` 同步为 **0.1.210**。
- 剩余边界：仅以一个网关的 `gpt-image-2.6` 实测出图，其他供应商的返回格式/尺寸差异未覆盖；魔数校验只认 png/jpeg/webp；未生成安装包、未提交或推送。

## 2026-11-06 RMSD 阶段放行与 Java/Maven 领域模块，版本 0.1.211

- 需求工程按当前工作树与运行选择产物。发布回执绑定文档、上游和 SHA-256，重跑上游使后续阶段失效。保持原始需求全文，附件不完整或超限时阻断。模型续写保留源事实，空续写失败。Spec 审核最终正文，DSL 校验语法、规格编号和业务覆盖。清单原子落盘，互斥运行，支持取消澄清与重试中断阶段。
- `/coding java-domain` 生成 Java 17 Maven 模块，实现状态迁移、角色检查、守卫及类型化事件。发布前在隔离目录运行 JDK 编译和行为测试。生成键包含契约、Spec、DSL 与目标配置。核对逐文件摘要，补齐缺失产物并拒绝覆盖不同内容。保持 Java 参考主源文件字节兼容，代码生成调用模型数为零。
- 影响范围包括 `requirement-engineering-service.ts`、`requirement-run-repository.ts`、`requirement-prompt-factory.ts`、`document-attachment-service.ts`、`domain-dsl.ts`、`rmsd-path.ts`、`deterministic-coding-service.ts`、`codegen/`、原子写入、需求 IPC 与聊天命令及澄清卡片。同步更新三个版本位置、需求流水线说明和回归防护。
- 验证覆盖五阶段公开入口、磁盘改动、较新阻塞运行、目标切换、文件补齐、并发和工作树边界。定向回归 66 项，全量 139 文件 / 1229 项，Node/Web 类型检查、Electron Vite 构建、浏览器界面及 IPC 边界检查通过。生成的订单模块通过 JDK 17 和独立 Maven/JUnit 测试，故意违背守卫的示例被拒绝。
- 剩余边界是模型阶段使用受控回复联测，真实项目需求仍需验收。Java 目标需要本机 JDK，生产范围限于 DSL 可表达的领域行为，宿主负责认证上下文、持久化和集成。旧 Spec/DSL 需走新放行，历史包不参与新生成键复用。

## 2026-11-06 独立 Spec 验收、检查点与变更影响，版本 0.1.212

- `/spec` 审查并发布结构化 `acceptance-contract.json`，每条 FR 具有条件、结果和可执行验收或人工验收缺口。契约哈希进入发布回执与生成键。DSL 核对命令与 FR 绑定。Java 领域目标把 Spec 用例独立编入验收入口，使用 JDK 检查期望状态、事件和准确拒绝原因。历史发布可继续读取，重跑 Spec 可生成独立用例。
- Spec 与 DSL 中间阶段按同一未完成尝试、模型、输入及本地和工作树文件内容恢复。最终审查重跑。生成报告对比当前运行、相同目标的上次验证产物，列出受影响的规则、命令、用例及文件变化。保持完整 Java 模块编译与验收。
- 影响范围包括 `spec-contract.ts`、`requirement-engineering-service.ts`、需求共享类型、确定性生成入口、`codegen/java-domain.ts`、`tests/unit/requirement-pipeline.test.ts` 及生成说明、架构和回归防护。同步三个版本位置。
- 定向回归 65 项、Node/Web 类型检查及全量 139 文件 / 1234 项通过。高额审批的 4 条独立用例通过真实 JDK 和 Maven/JUnit。将 `>=` 改为 `>` 时，DSL 自带正例仍可通过，独立边界用例阻断发布。联测另覆盖篡改的契约与检查点、缺少规则、重复用例、精度保护和单一用例变动的文件差异。
- 模型回复为受控联测，审批规则为样例。增量范围覆盖报告及中间成果复用，Java 发布仍验证整个生成模块。现有业务仓库的隔离补丁交付属于后续工作。

## 2026-11-06 用户选择卡片可见性与等待恢复，版本 0.1.213

- 复现 0.1.212 长原生回复已挂载选择卡，但卡在流式正文之前，滚到本轮尾部时无法点到。将选择卡移至输入框上方，限制卡片高度，保留单击选项交互和手动滚动位置。
- 卡片事件立即提交本会话已有流事件并按顺序显示。提问槽位统一结算一次，超时与取消按提问 ID 关闭，窗口送达失败立即结束等待。
- 影响范围包括 `ask-user-policy.ts`、共享流事件类型、`InputBar.tsx`、`MessageList.tsx`、`AskUserCard.tsx`、揭示队列和聊天 store。同步三个版本位置、架构和回归防护，增加提问队列和真实 App 长回复浏览器回归。
- 定向 72 项、Node/Web 类型检查和完整浏览器检查通过。真实 App 的 Pi 与 DeepSeek Harness 长回复测试使用受控事件，主进程单测验证提问结算。全量首轮 1237 项通过，旧会话存储用例遇 Windows 临时文件重命名 EPERM，单独复测存储 23 项全部通过。
- 边界为源码修复，0.1.212 的已分发安装器保留原行为。

## 2026-11-10 Java 生产验收契约第 2 版与 PAC 宿主试点，版本 0.1.214

- 新 Spec 发布要求第 2 版验收契约。每个生产命令须有成功和拒绝用例。数值守卫核对独立声明的字段、比较符和阈值，并要求覆盖实际可到达的边界。成功用例检查事件字段集合和字段值。历史契约仍可读取，重新生成 Java 生产产物前须重发 Spec 和 DSL。生成键契约升至 4。
- 影响文件为 `spec-contract.ts`、`requirement-engineering-service.ts`、`codegen/java-domain.ts`、两个需求流水线测试、`tests/fixtures/approval-codegen.ts`、版本常量及包元数据。更新生成流程说明、架构和回归防护。
- 64 项定向用例和 Node/Web 类型检查通过。全量回归 139 文件 / 1242 项通过。定向验证包含阈值比较符改错、边界用例缺失、事件字段或值错误及旧契约阻断。
- PAC 试点基于固定提交 `0afac9a8980f6978ca6362ed9f91e359e3d092c5` 的独立副本，复用现有物料属性调整防重复审批规则。补丁包含宿主审批处理器接入、生成代码和用例，通过 Git 应用预检。生成模块通过 JDK 17 验收及独立 Maven/JUnit。宿主离线构建缺 `fsm-sdk:1.0.0` 和 `xcerp-app-pac-index-builder:1.0.3`。配置的私有仓库连接超时，在线构建在依赖解析阶段终止，宿主测试待依赖可用后验证。
- 剩余边界为契约仍需确认与真实业务需求一致，试点契约取自现有审批代码。Java 领域验收仅证明声明的规则，事务与数据库等集成行为需宿主环境验证。

## 2026-11-10 关键规则确认、工作树取证与 Java DSL 前置校验，版本 0.1.215

- Spec 第 3 版契约逐项匹配正文中关键规则的 BR 编号、FR 归属和类型。角色、起始状态与布尔条件各有配对拒绝用例，保留数值边界与事件验收。复用规格处置卡确认关键规则与例外，发布前复核待确认的 Spec、契约摘要和建模来源。历史契约可读取，Java 生产目标需重新确认。
- `/dsl java-domain` 提前选定 Java 目标，在 DSL 语义审查及发布前执行生成器的结构校验。保留 `/coding` 的目标切换、重复校验和真实 JDK 行为测试。生成键契约升至 5。
- `requirement-code-evidence.ts` 检索当前 Git 工作树或非 Git 项目，按路径、符号和内容定位源码。对实际读到的片段标注相对路径、行号和文件 SHA-256。使用 PAC 隔离副本确认可检出深层审批处理器及准确摘要。
- 影响 `requirement-engineering-service.ts`、`spec-contract.ts`、`codegen/java-domain.ts`、共享需求类型、聊天输入及规格确认卡、需求工作区、版本和流程说明。定向 74 项、全量 139 文件 / 1247 项、Node/Web 类型检查和 IPC 边界检查通过。Electron 浏览器回归通过，确认卡提交和 `/dsl java-domain` 参数传递使用受控 IPC。
- 剩余边界为结构检查依赖已确认的业务规则与例外，检索结果受候选文件及片段预算限制。模型阶段以受控回复验证。PAC 验证覆盖源码检索，宿主构建与事务验收仍依赖可用的宿主环境。

## 2026-11-10 Java/Maven 宿主预检、补丁预览与隔离验收，版本 0.1.216

- 增加 `/verify-host preflight`、`/verify-host` 和 `/verify-host run`。从当前需求运行读取固定 Git 提交、Maven 模块、宿主测试和可选适配补丁。预览导出实际新增或修改的 Java 文件差异，验收核对宿主配置、领域产物和补丁摘要。隔离副本先执行原始提交的离线测试编译，再应用差异和执行 Maven `verify`。
- 宿主通过以本次指定宿主测试及生成验收测试的 Surefire 报告为准。需求工作区分别显示领域模块和宿主结果，并能打开补丁。生成重新放行时使旧补丁验证失效，原始提交的独立预检结果可保留。
- 影响 `maven-host-verification.ts`、`maven-host-process.ts`、`requirement-engineering-service.ts`、需求共享类型、可信 IPC 和 preload、聊天命令与需求工作区、版本和流程说明。定向 70 项、Node/Web 类型检查、可信 IPC 和 Electron 界面回归通过。首轮全量有 3 项既有 Git 指纹测试超时，单独复测和常规全量复跑通过。常规全量为 139 文件 / 1248 项，另有 1 项真实 Maven 联测通过 `EVA_VERIFY_MAVEN_HOST=1` 单独执行。
- 可复现的订单审批宿主在隔离副本中实际通过 2 项原宿主测试和 1 项生成模块验收，确认拒绝未双签订单、正常订单把事件编号交给原保存入口。回归覆盖补丁或配置变更、指定宿主测试未运行及原工作目录存在未提交修改。
- PAC 固定提交 `0afac9a89` 使用新预检，仍缺 `fsm-sdk:1.0.0` 和 `xcerp-app-pac-index-builder:1.0.3`，私有仓库连接再次超时。宿主验收范围为 Git 仓库中的 Maven 模块、离线可用依赖和标准 Surefire 报告。PAC 实际审批与持久化测试待环境依赖齐备后执行。

## 2026-11-10 源码启动保留终端诊断，版本 0.1.217

- 桌面源码快捷方式的 npm 日志只记录退出码 1。沿该 Windows PowerShell 启动脚本复测，Eva 0.1.216 正常打开。`package.json` 的 `dev` 和 `dev:debug` 增加 `--no-clearScreen`，保留开发启动输出，三个版本位置同步。
- Eva 0.1.217 在经 Electron 参数明确指定的临时数据目录中实际起窗。用缺失配置文件触发测试故障，终端显示具体 Vite 报错并返回 1。版本测试、Node/Web 类型检查及差异检查通过。原始退出未复现，现有日志无法确定首次失败的具体原因。

## 2026-11-10 整理当日两份 Markdown 文档

- 新增 `docs/2026-11-10-Eva-更新成果说明.md` 与 `docs/2026-11-10-Eva-技术实现与验证记录.md`，分别整理 0.1.214 至 0.1.217 的用法、实现与验证。核对本地源码、工程记录和留存日志，检查文档链接与差异格式。
- PAC 领域模块已验证，真实宿主验收仍依赖私有 Maven 依赖。主线多会话记忆列为后续设计。本次为文档整理，沿用应用版本 0.1.217。

## 2026-11-11 主线多会话记忆与交接，版本 0.1.218

- 「记录交接」支持勾选同主线最多六个会话，AI 起草总结、阻塞、下一步和带来源的需求规则、决策、发现、验证记录及待确认事项。用户可以编辑、补充或撤回草稿，可选的脱敏引用片段默认关闭。人工保存时校验 revision、活动执行、引用摘要和片段，记录 Git 指纹并写入项目主线。
- 新会话从项目主线读取最新审阅记忆，沿用本机模型与项目权限。后续交接保留先前记忆并可继续编辑。覆盖 `purpose-memory.ts`、`purpose-draft-service.ts`、`purpose-service.ts`、`purpose-store.ts`、共享类型与可信 IPC/preload、`PurposePanel`、`PurposeHandoffForm`、定向测试、浏览器夹具和版本元数据。同步使用说明、架构和回归防护。
- 39 项定向测试、Node/Web 类型检查和可信 IPC 检查通过。全量 139 文件 / 1252 项通过，按默认配置跳过 1 项 Maven 宿主联测。Electron 回归验证多选两个会话、生成时未写入、编辑后保存和接手续接。真实本地存储验证项目文件复制到不同目录和全新应用存储后，新会话获得审阅记忆和下一步。回归覆盖伪造引用、跨主线引用、版本冲突及缺少原会话时沿用引用。
- 模型起草使用受控回复验证。长会话采用开头和近期采样，中段决定需人工补入。脱敏覆盖常见凭据，保存前由用户审阅。后续编辑当前记忆时保留历史交接。跨人移交依赖项目文件同步，真实账号和多人网络协作待团队环境验证。

## 2026-11-12 工作区外文件审批与 ZIP 附件预览，版本 0.1.219

- `file-service.ts`、`tool-dispatcher.ts`、`native-tool-policy.ts` 与执行/审批策略接入一次性路径授权。桌面卡片显示目标及读写范围，确认绑定会话和窗口。批准后继续同一调用，不保存会话授权，也不改变工具启用清单。远程入口保持原授权边界。
- `agent-runner.ts`、`context.ts` 指导三种引擎在工具不可用时尝试已授权的替代方案，并指出需要用户补充的输入或设置。`NativeAgentView` 显示实际运行引擎，`ToolApprovalCard` 仅提供一次性路径决定。
- `document-attachment-service.ts` 为聊天提供标准 ZIP 的受限清单和 UTF-8 文本预览，损坏、缺失或不支持的附件提示补充。无磁盘解压。ZIP64、加密及需要完整读取的 RMSD 流程需要用户提供解压后的文件。
- 定向回归覆盖桌面审批归属、文件真实读取、原生调用范围、状态文案和 ZIP 边界。Node/Web 类型检查、可信 IPC 检查和全量 139 文件 / 1262 项通过，跳过 1 项 Maven 宿主联测。Pi 与 Harness 使用真实 worker 和受控模型回复验证，未复现用户原会话或读取截图中的压缩包。


## 2026-11-12 移除侧栏项目主线圆形按钮，版本 0.1.220

- `ConversationList.tsx` 移除项目行重复显示的主线按钮。主线可从聊天标题栏或任务工作区打开。同步版本元数据、架构与回归防护。
- 9 项定向测试、Node/Web 类型检查及差异检查通过。全量 139 文件 / 1262 项通过，默认跳过 1 项 Maven 宿主联测。未在桌面窗口进行视觉复核。


## 2026-11-12 模型图片识别默认设置，版本 0.1.221

- 模型配置为手填模型和已获取的模型提供「图片识别」开关。默认使用现有模型能力，手动选择按连接与模型保存，聊天入口和执行引擎使用同一判断。刷新列表和工具能力探测保留手动选择。
- 影响 `SettingsDialog.tsx`、`provider-profile.ts`、`index.css`、`model-capabilities.ts`、`types/provider.ts`、版本元数据及单元和 Electron 界面测试。
- 35 项定向测试、Node/Web 类型检查及 Electron 界面回归通过。全量 139 文件 / 1264 项通过，默认跳过 1 项 Maven 宿主联测。界面使用受控供应商数据验证默认状态、保存及重新打开。缺少视觉元数据的网关别名仍依赖现有推断或人工开启，未调用截图中的真实网关。


## 2026-11-12 统一模型列表图片识别开关位置，版本 0.1.222

- `SettingsDialog.tsx` 为所有列表模型在本行显示图片识别开关，包括默认模型。手填 ID 未出现在列表中时，开关显示在模型 ID 输入框旁。同步 Electron 回归、版本元数据和回归防护。
- 13 项定向测试、Node/Web 类型检查、Electron 界面回归及差异检查通过。全量 139 文件 / 1264 项通过，默认跳过 1 项 Maven 宿主联测。界面回归使用受控数据，未调用真实网关。


## 2026-11-12 按模型设置单次输出预算，版本 0.1.223

- 连接编辑器按模型显示上游输出上限和请求预算。留空为自动，填入正整数可覆盖引擎默认预算。模型列表读取 OpenAI 兼容字段和 Anthropic 的上限声明。刷新保留手动值，工具探测保留输出信息。
- Eva/Pi/Harness 共享预算计算，受已知上游上限与上下文约束。Eva 给配置的输出预留上下文，原生引擎保留上下文四分之一的输出限制和 SDK 提供的较小预算。
- 涉及 `SettingsDialog.tsx`、`index.css`、共享模型能力和常量、OpenAI/Anthropic 供应商、Eva/原生运行器、版本及定向与界面回归。未使用真实网关账号。上游未声明的路由仍需用实际请求确认可接受的最大值。
- 115 项定向测试、Node/Web 类型检查、Electron 界面回归和差异检查通过。全量 139 文件 / 1270 项通过，默认跳过 1 项 Maven 宿主联测。请求断言覆盖 Eva、Pi 与 Harness，界面覆盖上游上限展示和预算保存后恢复。

## 2026-11-12 整理当日两份 Markdown 文档

- 新增 `docs/2026-11-12-Eva-更新成果说明.md` 和 `docs/2026-11-12-Eva-技术实现与验证记录.md`，覆盖 0.1.219 至 0.1.223 的使用方法、实现、验证与本地诊断。复用 0.1.223 已完成的源码验证，并复查文档链接与差异格式。

## 2026-11-17 RMSD 放行与宿主验收修复，版本 0.1.224

- Spec 验收契约升至第 4 版。最终 Spec 的可执行条件与契约逐项匹配，确认卡显示相同条件。Java 目标独立验证工作流初始状态、角色与命令起始状态，支持空载荷事件。旧契约保留读取能力，新 Java 生产生成与宿主验收使用重新确认的规格。生成键契约升至 6。
- 需求审计在 `READY` 与阻塞项矛盾时停止放行。模型首轮、续写和重试使用共享输出预算计算，检查点绑定有效预算。同工作树续接时进度、确认与取消绑定发起会话，续接会话失效时原会话可恢复待确认操作。
- `/verify-host` 对固定提交验收原始补丁字节。预检、正式验收和宿主调用对照使用独立副本，核对 HEAD、暂存树与已跟踪文件实际字节。正式验收需要新的 Surefire 通过报告，对照运行需要证明所选测试经业务入口调用生成工作流。旧通过结果标为历史。
- 涉及 `requirement-engineering-service.ts`、`spec-contract.ts`、`domain-dsl.ts`、`codegen/java-domain.ts`、`codegen/maven-host-{verification,process}.ts`、原子文件写入、需求共享类型、聊天确认组件及相关 Vitest 和 Electron 夹具。同步三处应用版本、流程说明、架构和回归防护。
- Node/Web 类型检查、可信 IPC 检查和 Electron 界面回归通过。定向用例覆盖门槛错配、初始状态错配、无载荷事件、跨会话续接、输出预算、旧编码补丁和源码一致性。Windows 并行回归遇到测试超时和一次 Pi 进程退出断言失败，隔离复测后单 worker 全量通过 141 个文件、1287 项。默认跳过的 Maven 联测单独开启并通过。真实 Maven 中，已接入宿主通过，继续走旧实现的宿主被阻断。
- 模型阶段使用受控回复。Maven 以本机当前用户权限运行宿主构建，对照增加一次测试构建并仅验证所选测试覆盖的调用路径。PAC 私有依赖与真实宿主验收本次未复跑。

## 2026-11-17 需求澄清待补材料与决定续接，版本 0.1.225

- `RequirementEngineeringService` 区分业务选择、待补材料与需复核。混合澄清保存选择后如仍缺材料，保留轮次且不调用模型。同会话 `/requirement` 追加正文或已完整解析的附件，按来源标识与逐字引文检查待补项是否可关闭。低分和评测格式矛盾不再生成泛化业务问题。
- `requirement-clarification-state.ts` 从新决定记录和旧答复读取当前选择，复评优先依据最新决定，只有确认后入档的来源可支持重新提问。复评省去重复生成的提问文档和全量历史分析输入。旧运行在读取时识别明确的待交付材料，已答复的中断运行可原地复核。
- 更新 `requirement-prompt-factory.ts`、需求共享类型、运行服务、聊天确认卡与需求工作区、回归和 Electron 夹具、流程说明及三处应用版本。定向 45 项、Node/Web 类型检查、可信 IPC、Electron 界面及全量 141 文件 / 1289 项通过，默认跳过可选 Maven 联测。
- 模型语义使用受控响应验证，未在用户的真实需求运行中提交材料或调用供应商。新措辞的同一事项依赖模型沿用问题键或与已确认问题文本匹配，材料充分性和语义冲突仍由模型评测。

## 2026-11-25 对话增量淡入与统一渲染，版本 0.1.226

- 参考 New API 的增量呈现方式，保留 Eva 基础 UI、画布、字体及字号。`stream-reveal-queue.ts` 改为按会话 16ms 合并相邻正文包，保留工具、重置、SDK 与终态事件顺序；不再额外逐字排队。可见前台回复仅等待固定 180ms 淡入收尾，后台/重复回复不等待。取消、新轮次与选择卡的清理边界保留。
- `MessageBubble.tsx` 的聊天阅读作用域在流式/完成后统一使用 Streamdown，每块独立记录已显示字符数，仅新增文字透明度淡入。历史静态，支持 reduced-motion；超过 20,000 个 UTF-16 字符时保留完整 Markdown、停用字级动画。`NativeAgentView.tsx` 传递当前公开旁白的真实流式状态，不展示私有推理、不改变 SDK 事件或工具证据。文档预览与旧渲染偏好独立。
- `conversation-reading.css` 使用 78ch 阅读上限、1.8 行高及 1.4/1.2/1.08 倍标题；实际 px 字号、400/500 字重和主题墨色保留。聊天代码组件沿用原复制栏、保留字面换行并提供 highlight.js 高亮；插入的高亮 HTML 仅来自库的转义输出。
- 涉及 `hooks/use-streaming.ts`、`lib/stream-{reveal-queue,presentation}.ts`、`stores/use-chat-store.ts` 的说明、聊天组件及阅读样式，`stream-reveal-queue.test.ts`、`conversation-reading.test.ts`、浏览器夹具与 `reading-runner.cjs`、三处版本元数据、阅读规范和工程记忆。保留工作区原有 RMSD 等未提交修改。
- 验证：68 项定向测试、`npm run typecheck`、`npm run verify:ipc-boundary`、`npm run verify:ui`、`node scripts/verify-ui.mjs --reading` 与差异检查通过；单 worker 全量 141 文件 / 1290 项通过，默认跳过 1 项可选 Maven 联测。界面验证覆盖三引擎、三主题、窄屏、真实 App 画布、新段落/未闭合加粗、旧文字不重播、结束前后几何、长回复、代码换行/高亮/复制及减少动态效果。SSR 测试等待懒加载解析器完成。
- 剩余边界：界面与流式回归使用受控内容，未向用户真实网关发起模型请求；实际首字与输出速度仍取决于供应商。当前是参考交互的 Eva 实现，未复刻整套 New API UI。未生成安装包。

## 2026-11-25 回复格式收敛与移除统计入口，版本 0.1.227

- 按用户要求移除回复下方的用量/耗时折叠入口及其专用组件、格式化函数和聊天累计计算。`ChatMessage.usage/timing`、主进程计量、持久化及其他统计/诊断页面保留。
- 回复正文采用参考 New API 的标题与段落/列表间距，保留实际字号、字体、主题和既有流式淡入。已完成回复下方改为常显的复制、重新生成、引用与收藏小图标，保留多语言 title/aria-label、键盘焦点和收藏状态；重新生成仍只针对最新持久化回复，流式与停止留存副本继续无操作。
- 影响 `MessageBubble.tsx`、`MessageList.tsx`、`styles/conversation-reading.css`、阅读单元测试、浏览器夹具及两份 runner、阅读规范、工程记忆与三处版本元数据。保留既有未提交变更。
- 验证：71 项定向测试、`npm run typecheck`、`npm run verify:ui`、`node scripts/verify-ui.mjs --reading` 和差异检查通过；单 worker 全量 141 文件 / 1293 项通过，默认跳过 1 项可选 Maven 联测。界面覆盖三种引擎/主题、360/620px、统计入口消失、图标常显/可访问、原文复制、数据不变及增量/完成排版。
- 界面使用受控消息验证，未调用用户真实网关；未生成安装包。实际模型回复的语义组织仍由模型决定，展示层不补写标题、结论或执行证据。

## 2026-11-25 参考加载、字体、思考与特殊文本框，版本 0.1.228

- 统一 MessageBubble 的等待状态为灰色辐条转圈与固定“正在回复…”文案，删除轮换文案与重复的原生空态图标。助手回复改为无头像/紫色作者标签的文档列；原始作者数据、外层导航和画布保留。聊天默认使用平台无衬线，Windows 实测为 Microsoft YaHei；用户指定字体/实际 px 字号继续有效。正文自然换行、用户气泡、思考侧线、表格、引用及行内代码采用参考式排版。
- 新回复只展示模型 API 实际返回、主进程标记为 `reasoningSource: provider-response` 的内容，置于独立思考区，不作为工具证据。生成时展开、正文开始后收起一次，可手动重新展开并独立滚动。未标明来源的历史材料与 SDK 内部/compaction 推理继续隐藏，不虚构内容或计时，也不改变已选模型思考档位。来源贯通 AgentEvent、IPC、stream store 与持久化消息。
- 原生模式通过 host-only provider-reasoning 队列项转发 API 响应字段；worker 无权提交该方法。原生框架消息、核心执行、审批与上下文管理保持原链路。代码框保留原始换行/高亮/复制，语言栏采用图标操作，长代码默认 24 行高度、可展开至 48 行高度后内部滚动；展开和跟随状态只属 renderer。
- 涉及 AgentRunner、execution-engine-worker、native-engine-runner、conversation IPC、Agent/Conversation 共享类型、MessageBubble/MessageList/NativeAgentView、chat-store、conversation-reading 样式、三处版本元数据、对应单元/浏览器夹具、阅读规范与工程记忆。保留工作区原有 RMSD 等未提交变更。
- 验证：101 项定向测试、Node/Web 类型检查、可信 IPC 检查、完整界面回归和阅读专项通过；全量 141 文件 / 1296 项通过，默认跳过 1 项可选 Maven 联测。界面覆盖三引擎/三主题、窄屏、等待/思考/答复、折叠再展开、历史内容隔离、长代码展开和逐字复制、实际 glyph 字体、统一画布和原始数据不变。异步折叠检查等待实际 DOM 状态，避免依赖固定截图延时。
- 使用受控模型响应和真实 SDK/本地界面验证，未调用用户真实网关；接口没有返回相应内容时不显示思考区。未生成安装包。

## 2026-11-25 用户气泡恢复、思考渐显与紧凑工具记录，版本 0.1.229

- 撤销上一版对用户消息的专用样式覆盖，恢复 Eva 原有透光渐变、圆角及字重。新增正文与接口思考字素采用 500ms 透明渐显和短暂柔光，稳定文字保持清晰；每个 Markdown 块独立持有动画与处理器缓存身份，新包不再直接取消未完成渐显。代码、空白和组合 emoji 保留，静态消息及减少动态效果沿用既有边界。
- 未选思考档位时跟随模型默认，不再因旧过程显示开关显式发送关闭；明确 none/default/其他档位及空回复重试仍优先。OpenAI 兼容流接受字符串 reasoning_content/reasoning，忽略不透明对象；思考仍仅展示带 provider-response 来源的真实响应，不读取 SDK 内部材料。
- 聊天隐藏原生 session 接入/续接提示，源事件及任务侧栏诊断保留。新增 ConversationActivity：默认只突出当前工具批次，已结束调用收进一条可展开操作记录；各组原始顺序、全文反馈、错误/未确认状态及可见图片保留，展开状态不落盘。收紧工具组和消息垂直间距，不改虚拟滚动容器内边距。
- 影响 MessageBubble、MessageList、NativeAgentView、ConversationActivity、ink-reveal、stream-presentation、chat-store、AgentRunner、native-engine-runner、OpenAI provider、相关单元/浏览器夹具、阅读规范、工程记忆及三处版本元数据。保留既有 RMSD 等未提交变更。
- 验证：定向动画/活动/接口/流式/原生思考测试、Node/Web 类型检查、可信 IPC 检查、完整界面与阅读专项通过。全量 142 文件 / 1304 项通过，默认跳过 1 项可选 Maven 联测。界面覆盖三引擎/主题、用户气泡恢复、接口思考渐显、活动结束自动收起、完整记录再展开、未确认提示、窄屏、实际字体、代码复制及统一 App 画布。透明画布断言按实际 alpha 检查，避免等价透明 RGB 的差异误报。
- 验证使用受控响应、真实 SDK 与本地界面，未调用用户真实网关；是否返回思考仍取决于实际模型接口及用户思考档位。未生成安装包。

## 2026-11-25 修复数字范围误触删除线，版本 0.1.230

- 复现 GFM 默认 singleTilde=true 将不同数字范围中的单个波浪线配对，导致范围之间整段正文被错误渲染为删除线。MessageBubble 的 Streamdown 与 ReactMarkdown 统一使用 singleTilde=false；明确双波浪线的删除语义保留，代码、源文及持久化消息不改写，Streamdown 其余默认插件继续启用。
- 影响 MessageBubble.tsx、conversation-reading.test.ts、reading-runner.cjs、三处版本元数据、阅读规范与工程记忆；保留原有未提交变更。新增覆盖单个/多个范围、生成中/已结束、三种预览偏好、明确删除标记及行内代码的回归检查。
- 验证：34 项定向测试、Node/Web 类型检查、阅读界面专项和差异检查通过；全量 142 文件 / 1311 项通过，默认跳过 1 项可选 Maven 联测。界面核对三引擎生成/结束后的实际 DOM、完整文字及原始 Markdown 一致，并复查主题、字体、代码复制与画布布局。
- 剩余边界：单波浪线包裹文本现在按字面显示，明确删除应使用双波浪线；测试使用受控内容，未调用真实用户网关，未生成安装包。

## 2026-11-25 移除重复的底部操作记录，版本 0.1.231

- 按用户反馈撤销 0.1.229 新增的底部总“操作记录”按钮、重复汇总计数及跨位置隐藏工具组的逻辑。该按钮原来控制上方批次，内容并不在按钮下方展开，导致重复入口及看似空展开。ConversationActivity 改为无状态的顺序容器，每组只保留原位置的工具/命令调用入口，默认折叠并就地查看完整反馈。
- 工具真实状态、报错与未确认数量由各组原有 ToolActivityList/ExecutionDetails 展示，停止后不继续转圈；相邻分组、公开说明、生成图片和原始事件顺序保留，折叠状态继续仅属 DOM。紧凑间距、思考与 Markdown 阅读规则沿用现有实现。
- 影响 ConversationActivity、MessageBubble、NativeAgentView、conversation-reading 样式、execution-activity 单元测试、两份浏览器 runner、阅读规范与工程记忆及三处版本元数据；保留原有未提交变更。
- 验证：30 项定向测试、Node/Web 类型检查、完整界面回归、阅读专项及差异检查通过；全量 142 文件 / 1311 项通过，默认跳过 1 项可选 Maven 联测。界面验证三引擎运行/停止/历史状态中不存在总入口，各组仅一份、独立展开、完整反馈、未确认提示与来源不变，并覆盖三主题及窄屏。
- 验证使用受控事件及本地界面，未向用户真实网关发起任务，未生成安装包。

## 2026-11-25 需求材料模拟接入与流程展示收敛，版本 0.1.232

- typed requirements.submit 新增绑定 runId 的 simulate-materials 操作，仅接受当前工作树的等待材料运行。一次模型请求生成当前缺口的模拟材料与规格草稿，保存 modeling/material-preview 及运行引用；通过输入、模型及文件摘要校验复用相同草稿。它不是 source/supplement，不关闭真实材料、不发布正式回执。补充真实资料重新评测时清除旧预览入口。
- 等待卡提供模拟按钮和默认折叠的草稿查看，错误保留在聊天状态中。当前会话等待材料时，窄范围自然语句可路由至此操作，其他模拟话题、否定句及带附件请求不自动改路由。已通过的需求支持连续建模/规格，已通过规格支持连续 DSL/代码；保留关键规则确认和全部上游发布校验。
- 初轮移除同输入的无条件第二次评测，保留最终需求独立放行审计。阶段文档完整内容仍落盘，聊天改为批次文档索引；进度文档默认折叠并使用统一阅读样式。正式验收和模拟草稿在 UI 中分别标注。
- 涉及需求共享类型、RequirementEngineeringService、InputBar、MessageList、RequirementClarificationCard、requirement-intent、相关单元与浏览器夹具、版本元数据及工程记忆；保留既有未提交修改。
- 验证：定向需求/完整性检查与模拟幂等测试通过，Node/Web 类型检查、可信 IPC 检查、完整 UI、阅读专项、差异检查及构建通过；全量 143 文件 / 1320 项通过，默认跳过 1 项可选 Maven 联测。新增测试检查模拟归属、缓存、真实待补项及发布边界，以及自然输入范围。阅读长文检查改为等待实际 DOM 就绪，避免并行构建时固定延迟误报。
- 边界：这批提供规格草稿预览及已放行阶段的连续入口，没有让模拟数据绕过正式代码发布校验。未修改用户实际需求运行的状态或调用真实模型网关。已生成 out 运行文件，主进程改动需要重新启动 Eva 才会加载；未制作安装包。

## 2026-11-25 修复 Harness 历史导入破坏会话首节点，版本 0.1.233

- Harness 首轮导入历史时直接 session.append 用户参考，会先于 SDK 的 system/message 写入 surface。下一次持久日志恢复因此可能报 protected first surface head / SessionFormatError。改用 agent.inject 暂存历史，再由当前 followup 唤醒，系统首节点与用户事件均由 SDK 正常生成；历史文本和图片继续作为明确标注的参考，不额外触发历史任务。
- Harness 游标新增 harnessImportVersion=2。旧导入协议的代次不再尝试续接，另建代次并导入完整 Eva 聊天参考；旧日志与原聊天保留，不修改原生压缩文件、不自动重跑工具。新协议正常使用原生 SDK 续接，Pi 游标不变。旧代次内部检查点不伪装成已经恢复。
- 本地日志错误的持久化中文提示不再统一归咎模型服务。涉及 harness.mjs、native-session、assistant-turn-content、对应单元/SDK 集成测试、版本元数据与工程记忆；保留已有未提交修改。
- 验证：带非空历史的首次运行再续接、历史确实进入模型上下文、旧协议日志保留及错误分类定向通过。全量 143 文件 / 1324 项通过，默认跳过 1 项可选 Maven 联测；Node/Web 类型检查、差异检查和主进程/前端编译通过，构建目录的 worker 与源文件摘要一致。原生压缩、取消、跨引擎导入和不重放操作的既有回归通过。
- 使用本地 SDK 与受控模型响应验证，未执行用户业务操作、改写其实际会话日志或调用真实网关。重新启动新版后下一次请求采用兼容代次；未制作安装包。

## 2026-11-25 整理当日两份 Markdown 文档

- 新增当日更新成果说明与技术实现/验证记录，覆盖 0.1.226—0.1.233 的最终行为、使用方式、实现、验证与交付。区分本日提交中收录的此前 RMSD 工作，以及后续提出但尚未实现的需求/技术阶段拆分。
- 更新 PROJECT_MEMORY.md 索引。引用现有测试与构建记录，检查文档链接及差异格式；不改变应用版本，不另行运行模型、提交推送或制作安装包。

## 2026-11-26 修复运行权限快照与工具审批等待，版本 0.1.234

- 确认本地会话在任务启动后改为完全访问，旧运行仍沿用启动时审批回调，造成界面权限与后续调用不一致。ConversationLifecycleService 在权限/目录授权成功保存后通知桌面宿主，取消旧快照的运行及等待、清除会话临时审批，提示用户发送“继续”采用新权限；已执行记录和中断正文保留，不自动重放工具。普通元数据、相同授权及授权排序变化不触发中断。
- ToolApprovalCard 从消息滚动区移到输入框上方。主进程实际展示时设置 requestedAt/expiresAt，并按审批 ID 发送关闭事件；前端仅显示真实期限，移除挂载时重新计时和前端倒计时归零主动拒绝。旧决定不清除新卡片，超时提示工具尚未执行与继续方式。
- 单次运行的审批回调对相同目标/调用的超时和用户拒绝去重，排队请求也复核，避免换调用 ID 或文件内容再次等待相同审批；不同目标、新的一轮和取消清理保持独立。共享 tool-failure 给 Eva/Pi/Harness 工具反馈增加审批超时、拒绝、访问、路径、编辑冲突错误码；保留原始错误，审批超时不可作为可自动重试的 I/O 故障，未知错误保持原分类边界。
- 涉及 conversation-permissions、conversation-lifecycle-service、conversation IPC、tool-approval-policy、tool-dispatcher、native-engine-runner、共享流事件、InputBar/MessageList/ToolApprovalCard、stream store/queue、单元与浏览器夹具及版本元数据。同步更新架构和回归防护，保留此前两份 Markdown 文档与索引的未提交修改。
- 验证：127 项定向检查、Node/Web 类型检查、可信 IPC 边界检查、完整界面回归及主进程/前端编译通过。全量 145 文件 / 1336 项通过，默认跳过 1 项可选 Maven 联测；随后新增的 3 项真实桌面 IPC→审批/取消→新权限入口集成检查分别覆盖 Eva/Pi/Harness，均通过。界面验证唯一审批卡的位置、主进程关闭、失效决定和权限变化；全量包含真实原生 SDK 的工具/取消/会话恢复回归。
- 边界：验证使用本地 SDK、受控工具与模型响应，没有重放用户业务任务、修改其实际聊天或调用真实网关。旧的已超时操作不会自动执行。主进程更新需要重启 Eva；未制作安装包、提交或推送。

## 2026-11-26 按运行时隔离模型工具，版本 0.1.235

- 按用户要求替代此前混合工具方案。Pi/Harness 不再接收 Eva 工具目录、注册 Eva/MCP/业务扩展或回调 Eva 工具执行器；DSH 目录查询特例一并移除。原生模式的恢复提示不再引用 Eva 工具。Eva 模式保持自身工具与扩展，模型连接、权限审批、沙箱、日志和上层调度仍属宿主。
- Pi 目录使用原生 ls，Harness 目录及两者未单独装载的搜索能力使用已启用的原生终端。未启用终端时不扩大权限或补入 Eva 工具。旧模型调用若引用已移除工具，由 SDK 拒绝，前端标记当前运行时未启用；旧历史中的真实 Eva 扩展来源继续保留。
- 原生游标新增 toolProfile=runtime-only-v1，旧混合配置另建代次并导入本次传入的全部历史参考，保留旧日志，不自动重放操作；新配置成功后正常续接。保留原上下文窗口与 Harness 受保护首节点规则。
- 影响 AgentRunner、native-engine-runner、native-tool-policy、native-session、Pi/Harness worker、工具来源展示、执行引擎设置说明、原生集成/游标/视图测试与版本元数据；新增运行时工具边界说明，更新旧文档提示、架构及回归防护。保留 0.1.234 与此前文档的未提交变更。
- 验证：原生定向 110 项、游标/视图 16 项检查通过；全量 146 文件 / 1344 项通过，默认跳过 1 项可选 Maven 联测。Node/Web 类型、可信 IPC、完整 UI、差异检查及主进程/前端编译通过，三处版本元数据与编译产物一致。独立资源已重新准备，Pi/Harness worker 与源文件摘要一致，仓库外分别完成原生读→改→终端→回读验证。未执行 Eva 核心/扩展的检查包括旧工具名、重复调用、完全访问、无效参数和图像生成入口；原生图像读取回归保留。
- 边界：使用真实本地 SDK 与受控模型响应，未调用用户网关或重放用户业务任务。MCP、图像生成等 Eva 模型扩展仅在 Eva 模式可用，未自动安装额外 SDK 插件。旧日志保留不代表恢复旧内部检查点；模型仍可能请求不存在的工具，运行时会拒绝。重启后新运行生效；未制作安装包、提交或推送。

## 2026-11-26 阅读玻璃材质、字形与画布提亮，版本 0.1.236

- 按用户连续视觉反馈调整，最终采用透明玻璃而非早期彩色渐变/强投影或高遮盖灰色卡片。表格/代码共享低遮盖白色底填充（浅色 .18、深色 .035）、细高光、14px 背景模糊与极轻接触阴影。表头、行色和代码分隔克制处理，保留原始文本、复制、高亮、折叠与窄屏滚动。
- 聊天默认内置 Noto Sans SC Variable 5.3.1 的 101 个原始 woff2 Unicode 子集，正文 450、标题/强调 600；文字调整为较浅的石墨灰/柔银灰，保留合成字重禁用、原字号、用户气泡与显式字体选择。保存来源摘要及 OFL，安装资源配置包含许可；运行时不请求远程字体。
- 上一轮未修改画布变量，高遮盖卡片影响了通透感；最终沿原淡紫/冰蓝色场提亮底色，新增中央白色柔光。App 仍为唯一画布所有者，未在各栏叠加灰雾或重复渐变。
- 涉及 conversation-reading.css、renderer/index.css、字体资源及许可分发配置、版本元数据、浏览器样式断言、阅读规范与工程记忆。UI 校验忽略构建产物、临时文件与文档热更新，防止非界面写入导致夹具中途刷新；保留既有未提交修改。
- 验证：定向阅读/版本检查、Node/Web 类型检查通过。本轮全量 146 文件 / 1344 项通过，默认跳过 1 项可选 Maven 联测；最后玻璃/画布调整重新完成阅读专项和源码编译。浏览器覆盖三引擎、三主题、窄屏、真实 App/独立预览、实际内置字体、字重/墨色、低遮盖玻璃与模糊、代码复制和画布连续性；浅色空白像素采样保留紫/冰蓝亮色。已目检浅色与深色演示截图。
- 打包按用户后续要求停止继续：较早样式的 0.1.236 候选安装包在暂停前已生成，不对应最终玻璃版，不作为本轮交付；最终只更新源代码与 out 构建，未重新生成安装包。未修改真实用户聊天、调用用户网关或提交推送。本机全局 npm 出现依赖兼容错误，验证使用本地 CLI，曾用 tmp 内隔离 npm 完成早期候选打包，未修改全局安装。

## 2026-11-26 缩小回复操作图标，版本 0.1.237

- 按用户反馈将回复下方复制、重新生成、引用、收藏四个图标由 17px 缩至 15px，保留按钮 30px 点击区域、键盘焦点、无障碍名称及原操作逻辑。仅调整 chat-reply-actions 的 svg 尺寸，不改其他控件或玻璃/画布样式。
- 影响 conversation-reading.css、package/lockfile 根包与 APP_VERSION。保留既有未提交变更。
- 验证：23 项阅读/版本定向检查、Node/Web 类型检查及源码编译通过；全量 146 文件 / 1344 项通过，默认跳过 1 项可选 Maven 联测。未新增镜像式单元测试、调用用户网关、打包或提交推送。

## 2026-11-26 按用户要求打包 0.1.237

- 将已验收的 0.1.237 制作为 Windows x64 NSIS 安装程序，按打包规则保留版本；输出 `dist/0.1.237-windows-x64/Eva Setup 0.1.237.exe`，231,483,216 字节。未修改产品源码或提交推送。
- 清空已核实的 out 目录后重新编译，115 项分发文件模式检查通过；使用 tmp 内隔离 npm 配合本地 electron-builder 完成构建，未修改故障的全局 npm。复用并核对已暂存原生运行时文件。
- 安装包内 package/主进程版本一致；实际 renderer 资源包含 15px 回复图标、透明玻璃及提亮画布，98 个独立 woff2 资源（其余小子集内联），字体许可一致。Pi/Harness worker 与源码 SHA-256 一致；安装程序 PE 头、latest.yml 版本/长度/SHA-512 校验通过。
- SHA-256：`d2f3edbb508d5057613d30d30ee6798de00b9467b98dad118586f58a6f31d0c4`，同目录附 SHA256SUMS.txt。沿用本版本已通过的 146 文件 / 1344 项全量测试（1 项可选联测跳过）。未运行安装程序、覆盖用户安装或调用真实模型；安装实机流程未在本次验证，未配置代码签名。

## 2026-11-26 长需求完整导入与模拟分支续接，版本 0.1.238

- 需求附件完整读取不再复用聊天的单文件 24,000/总计 80,000 字符摘录预算，新需求及补充材料不再被 48,000 字符门槛拦截。原文完整存档，单次导入保留 2,000,000 字符本地资源边界；32 MB/40 文件、ZIP 完整需求拒绝及符号链接检查保留。空正文与导入超限分别说明原因。
- 新增 requirement-source-reader：按段落/行边界无损切片，不拆 Unicode 代理对；超过模型工作预算时逐段整理并递归汇总，显示序号/字符位置，保存来源索引和可校验笔记检查点。输入预算依照当前模型上下文、输出预算与安全余量计算；多语言 Token 估算从 ContextManager 提取共用，首轮和续写均预检。分段失败/取消或无效笔记不继续评测；已存档的失败长需求空 `/requirement` 可在新轮次重试，复用有效读取记录。现行用户决定置于摘要之外，笔记不当作原文或验收证据。
- 修复模拟材料仅生成预览后停住的问题：同一运行依次生成材料预览、业务建模草稿与实施规格草稿，旧预览可继续，中断时复用已完成产物。新增可选 materialDraftDocumentIds；卡片展示进展及可展开草稿，待补真实材料默认折叠，明确无需重输原需求。原始 source、pendingMaterials 与正式发布门禁保持；模拟分支不生成正式需求/建模/规格回执，真实材料复核清除草稿指针。
- 影响附件/需求服务、新读取模块、共享 Token 估算与聊天 ContextManager、共享需求类型、澄清卡片/消息进度、版本元数据、相关单元与浏览器检查、架构/回归记忆。保留其他未提交变更。
- 验证：58 项定向通过（1 项可选联测跳过），147 文件 / 1355 项全量通过（1 项可选 Maven 联测跳过）；补充的旧预览/下游中断续接检查与幂等检查 2 项通过。Node/Web 类型、可信 IPC、主进程/前端干净编译及版本产物核对通过；完整浏览器检查通过，覆盖同卡片续接、两个下游草稿、材料折叠及原有阅读/工作区场景。更正通用浏览器检查沿用旧表头次色的断言，使其与已交付玻璃材质 caption 色一致，未因此更改产品配色。
- 边界：分段摘要为模型派生参考，仍可能需要语义核对；未调用用户网关、修改用户已有需求或真实聊天。未生成安装包、提交或推送；原 0.1.237 安装程序不包含本轮修复。

## 2026-11-26 整理当日两份 Markdown 文档

- 新增 2026-11-26 更新成果说明与技术实现/验证记录，覆盖 0.1.234—0.1.238 的工具审批、运行时隔离、阅读视觉、长需求及模拟续接。区分已推送的 0.1.238 源码与已生成的 0.1.237 安装包，记录验证范围、未完成事项和真实业务验证边界。
- 更新 PROJECT_MEMORY.md 索引；依据现有代码、工程记录、测试/构建与分发核对结果编写。仅整理文档，不改变应用版本，不运行模型、重新打包或自动提交推送。
- 验证：两份正文格式与 32 个本地文档链接检查通过，记忆索引完整，差异检查通过；应用版本仍为 0.1.238。未因纯文档更新重复执行产品测试。

## 2026-11-27 模拟试验分支实际阶段推进，版本 0.1.239

- 修复模拟规格生成后仍仅能更新草稿、被正式 awaiting-materials 状态挡在 /spec 外的问题。新增独立 materialTrial 执行阶段/状态：旧模拟规格可由 /spec、/dsl、/coding 或显式 continue-material-trial 操作继续规格交接、DSL 与参考代码，同一运行的正式材料待补状态保留。卡片显示规格/DSL/代码实际阶段，并提供采用当前假设继续的主操作、输出目录与实际校验结果。
- 试验交接补齐 FR/AC 追溯编号，DSL 经严格解析、编号覆盖与语义核对后才进入确定性生成。只允许 reference 生成器；产物隔离在当前需求包 trial/<输入摘要>/<DSL 摘要>/<生成器>/，记录假设与未实现适配。Java 使用现有 JDK 隔离编译。/coding 不调用模型，不修改正式 releases、verifiedCoding 或 codingOutputPath，不覆盖应用源码或清除 pendingMaterials。
- 输入摘要绑定原文、当前决定、待补项及材料/建模/规格草稿；读取前核对存档、工作区字节与已有检查点。规格/DSL 可复用，坏语法或语义失败不能被坏检查点锁住；取消、重试及同运行归属保留，submit 绑定 runId 支持定向取消。修改上游、生成文件或跨工作树时阻断；变更模拟草稿和真实材料复核时失效试验入口，历史文件保留。
- 影响需求服务、共享需求类型、澄清卡片/MessageList、版本元数据、流水线及浏览器夹具，更新架构、回归防护和确定性流程说明。保留此前两份 11 月 26 日总结文档及索引修改。
- 验证：57 项定向通过（1 项可选联测跳过），覆盖三命令/按钮推进、真实 Java 编译、模型零调用的 /coding、取消/重试、错误 DSL、上游/输出篡改和正式门禁。最终单 worker 全量 147 文件 / 1361 项通过，默认跳过 1 项可选 Maven 联测；Node/Web 类型、可信 IPC、完整浏览器检查、主进程/前端干净编译及 0.1.239 产物核对通过。此前并行验证出现多项超时、一次重跑被中断且构建未完成，均未计为通过；最终按顺序完成构建与全量验证。
- 边界：默认 java-reference 仅生成实体参考代码，未实现的命令/事件/状态/规则适配按实际报告，不能将编译成功当作业务验收。生产 java-domain 等目标仍需正式规格及契约。本轮未调用用户网关、重放用户任务、打包或提交推送。

## 2026-11-27 现有项目业务实现入口，版本 0.1.240

- 新增已确认需求/显式采用假设的业务实现入口，主路径不要求先生成 DSL；原领域模块生成移入可选入口。实现输入复核完整来源和发布摘要，未决业务决定继续阻断。输入、源码指纹、任务与启动消息关联持久化，重复打开不自动重放已执行操作。
- 使用专用 Git 工作树，纳入原项目当前已暂存/未暂存/删除/未忽略新文件作为基线；原分支和索引保持。目录链接、快照限量和源变化明确停止。实现会话使用项目范围权限及现有桌面聊天入口，沿用当前运行时、工具、审批、取消和真实日志，不另建原生执行循环。
- 差异使用临时索引包含新文件，完整补丁原始字节原子保存并计算 SHA-256，预览有界。界面区分执行结束和待业务验收，不自动合并/推送/部署。宿主任务关联字段拒绝普通会话更新写入。
- 原生 SDK 实测发现外部程序未执行却返回空成功：worker 缺少 Windows 命令解析环境，Pi 还以空环境覆盖 SDK 默认值。白名单补齐 ComSpec/PATHEXT 等 OS 元数据，Pi 从已过滤 worker 环境合并，保留凭据隔离和沙箱覆盖。以真实外部脚本的输出、断言及落盘结果验证两种 SDK 的读→改→测试链路。
- 实现会话即使暂时没有消息也显示任务与审查卡片，避免空白状态隐藏已准备任务。界面回归修正夹具的新会话列表刷新，等待真实 App 就绪，并隔离后端/单元测试文件的热更新干扰；不更改聊天持久化数据。
- 影响新 implementation-worktree/requirement-implementation-service/desktop-chat-starter、需求服务与 IPC、会话关联、preload/shared 契约、MessageList/新实现卡片、execution-engine-worker/Pi shell 环境、定向与浏览器测试、版本元数据和流程文档；保留 0.1.239 及此前文档的未提交修改。
- 验证：隔离 Git/任务归属/IPC 定向 9 项、启动去重 2 项及两种真实 SDK 的读→改→外部测试脚本联测通过。最终全量 150 文件 / 1375 项通过，1 项可选 Maven 联测跳过；Node/Web 类型、可信 IPC、完整界面回归及干净构建通过，115 项分发文件模式检查通过。核对三处版本、编译入口/界面/OS 环境与独立 Pi worker 源文件摘要一致。日志见 tmp/full-tests-240.log、ui-240-final-pass.log、typecheck-240-final-pass.log、compile-240-final.log。此前环境异常、被中断、超时和热更新干扰的尝试均未计为通过；SDK 联测暴露的问题已修复并在全量重验。未调用真实模型网关或改写用户业务运行。
- 剩余边界：v1 提供真实 Agent 实现、检查记录及差异交付，独立业务验收执行器仍未实现；依赖缓存/忽略文件不自动复制，环境缺失须按实际报告。尚未制作安装包、提交或推送。

## 2026-11-27 整理当日三份 Markdown 文档

- 按用户最终要求新增更新成果说明、技术实现与验证记录、使用与交接指南，覆盖 0.1.239—0.1.240 的模拟试验推进、现有项目实现、原生命令环境修复、差异审查及使用边界。
- 核对已推送提交 6c19a9026c3921a7cda38c48f1f2fe3ca5c42553 和两版全量/界面/类型/构建记录，区分已推送产品代码、其后新增总结文档与尚未生成的新版安装包。更新 PROJECT_MEMORY.md 索引。
- 仅整理文档，应用版本保持 0.1.240；不修改产品代码、不重复运行产品测试，不自动提交推送或制作安装包。
- 验证：三份正文格式、32 个本地链接、记忆索引与版本一致性检查通过，差异检查通过；当前改动限三份新文档及索引/变更记录。

## 2026-12-01 修复会话可靠性并加入逐项业务验收，版本 0.1.241

- 会话存储区分已有消息页读取失败和新页初始化，读取失败保留原页并返回错误。桌面发送在用户消息尚未保存时恢复对应会话草稿，保护较新的输入。
- 会话的正文、附件、图片、引用和 Skill 草稿按会话隔离。重新生成追加一次完整输入的尝试，保留原答复和当前草稿。桌面会话首屏读取最近 100 条原始记录，上滚或点击按钮加载旧页；用量面板按需读取完整统计数据。
- 实现审查卡增加验收条件、人工补充、工具记录关联、确认和撤回。主进程从已发布验收契约或需求快照提取条件，将人工确认绑定任务、补丁摘要及修订号。代码变化或引用证据消失时重新核对，试验清单仅用于试验任务。
- 影响对话存储和 IPC、聊天状态与输入框、历史列表和滚动、用量面板、需求实现服务与审查卡、共享契约、版本元数据及相关测试。保存设定与边界见架构和回归防护。
- 验证：93 项定向检查、Node/Web 类型检查、可信 IPC、Electron 界面回归通过。用 5,000 条临时记录核对读取路径，完整读取访问 50 个页文件，最近 100 条访问 1 个页文件。应用构建通过，并核对主进程、预加载和界面产物。本轮最终全量 1378 项通过、1 项跳过、1 项失败。失败为 Harness 隔离工作树编辑的已知 Windows ReplaceFileW 1175。随后单独复跑执行引擎套件，92 项全部通过，包含该用例。
- 剩余边界：草稿随当前应用窗口生命周期保留。验收由用户逐项确认，工具记录供人工核对。验证使用测试夹具和临时工作树，未调用实际模型网关或生成安装包。

## 2026-12-02 DeepSeek Harness 可选浏览器控制，版本 0.1.242

- 当前桌面会话可从输入框地球图标启用 Harness 浏览器并指定本地开发来源。工具须在当前智能体权限中启用，默认 Native 配置保留。Harness 注册浏览器定义，复用 Electron browser_control，并经主进程分派与展示真实操作、错误和截图。文本模型使用结构观察，图片模型可收到截图。
- 浏览器窗口绑定会话与授权快照。当前观测必须包含目标，点击、选择和按键沿用桌面一次性审批。切换许可关闭会话的旧浏览器窗口并停止旧运行。本地窗口的网络请求限指定来源，原生会话工具配置变化保留旧文件并导入参考，不重放操作。
- 涉及 Harness worker、原生 runner 与游标、对话存储/IPC、浏览器执行与审批策略、输入框权限界面、版本元数据及浏览器与单元用例。使用流程见《运行时工具边界》。
- 验证：39 项定向检查、Node/Web 类型检查、可信 IPC、完整 Electron 界面回归通过。Harness 与 Electron 联测完成本地表单打开、填值、审批、提交、回读和截图，另核对其他端口、跨会话访问、未经观测目标和撤销关闭。全量 151 个文件，1381 项通过，1 项可选 Maven 联测跳过。生产构建通过，核对主进程、预加载、界面和独立 Harness worker 产物。
- 边界：联测使用本地服务和受控模型响应。首版支持 DOM 与可访问节点操作，截图可供浏览和模型验证，暂未接入 Playwright、坐标操作与弹窗登录流程。

## 2026-12-02 桌面右侧浏览器，版本 0.1.243

- 普通聊天明确打开单个网址时由桌面宿主直接导航并保存实际工具结果。HTTP/HTTPS 页面显示在当前对话右侧，也可从聊天标题栏打开，通过地址栏、前进、后退、刷新及关闭操作。
- 真实网页单独使用 WebContentsView 和浏览器分区。右栏尺寸、对话切换和浮层继续由 renderer 管理，布局状态不进对话存储。由用户打开的 HTTP 来源可供同会话工具使用，浏览器导航不会把页面权限交给其他会话。
- 涉及桌面聊天、可信 IPC 与 preload、浏览器执行与会话来源判断、右栏和聊天标题、版本元数据及 Electron、单元用例。保留此前 0.1.242 改造。
- 验证：38 项定向检查通过。真实 Electron 验证本地 HTTP 页面挂载在主窗口，核对位置、同窗导航、关页及同会话工具观察。完整 Electron 界面回归、Node/Web 类型检查、可信 IPC 和生产构建通过；全量 152 个文件，1383 项通过，1 项可选 Maven 联测跳过。前次 Electron 界面断言通过后退出异常，最终独立复跑正常退出。
- 边界：每个会话当前显示一个网页，隔离网页弹窗仍关闭。测试使用临时本地服务和测试模型响应。

## 2026-12-02 修复右侧浏览器续接登录，版本 0.1.244

- 桌面聊天识别明确的打开页面及交给用户登录指令。优先重新显示当前会话已打开的右侧页，保留网页和登录状态。无当前页时，可根据近期用户正文里唯一的明确地址打开网页，缺少地址或不能消歧时直接询问。可直接执行的请求在模型和终端之前处理。
- 只把实际打开或重新显示记作浏览器工具事件；仅请求补充网址时直接保存普通回复。带额外任务的请求沿用模型路径，桌面原生提示要求使用内置浏览器交接登录。
- 涉及共享浏览器指令识别及来源解析、桌面聊天 IPC、浏览器右栏视图、输入框团队路由、版本元数据和 Electron/单元用例。使用方式见《运行时工具边界》。
- 验证：7 项定向检查、Node/Web 类型检查、可信 IPC、Electron 界面回归及真实 Electron 登录交接通过。全量 152 个文件，1385 项通过，1 项可选 Maven 联测跳过。本地构建通过，主进程产物包含 0.1.244 和新的登录续接提示。完整浏览器联测的截图步骤当前返回显示表面不可用，登录交接由独立真实窗口用例验证。

## 2026-12-02 修复 Harness 任务清单长期停留在旧进度，版本 0.1.245

- 要求原生模型在步骤边界及时提交完整待办清单。两步未更新既有待办后，下次常规模型请求提示核对真实结果，较短清单附上最近的原生快照。无需额外请求，成功提交后重置提醒。
- 聊天与任务区共用原生待办的新鲜度判断。清单两步未更新时停止旧项转圈并标出上次状态；结束后标出未确认完成的条目，已确认完成的状态保留。旁白、命令执行和轮次结束不会自动勾选。
- 涉及 Harness worker、原生事件投影、聊天与任务区、版本元数据、真实 SDK 与界面回归。真实任务更新仍取决于供应商模型调用原生待办工具；本轮未重放用户业务任务。
- 验证：真实 Harness SDK 在受控模型响应下验证快照更新、按原请求提醒与收到更新后清除提醒。Electron 界面回归覆盖聊天和右栏的进行中、未更新、更新及结束状态。Node/Web 类型检查、可信 IPC 和生产构建通过；核对主进程版本、renderer 提示及独立 Harness worker 内容。
- 最终全量 152 个文件，1386 项通过，1 项可选 Maven 联测跳过。首次定向运行遇到已知的 Windows ReplaceFileW 1175，随后两次执行引擎测试均通过；一轮全量因运行环境中断，未计为通过。

## 2026-12-02 由模型调用已注册的右侧浏览器工具，版本 0.1.246

- 移除桌面聊天 IPC 和输入框的浏览器意图正则。自然语言交给所选模型；模型调用 `browser_control` 后，Eva 负责校验参数、打开右栏和记录真实结果。手动地址栏仍可直接导航。
- 新的 HTTP 来源须由桌面工具调用携带近期用户正文里唯一的准确网址，或使用既有来源授权。地址解析仅供权限检查，不决定是否导航。当前会话可用 `reveal` 切回已打开页面，保留人工登录状态。
- 涉及桌面聊天、工具定义及执行、Eva/Harness 运行时桥接、输入框、版本元数据与回归。自然语言需要当前模型及已启用的浏览器工具。登录后的站点行为取决于实际服务；未访问用户内网或账户。
- 39 项定向测试通过。真实 Harness SDK 和 Electron 联测使用受控模型响应与本地 HTTP 服务，确认仅提及网址不导航，模型调用才打开，允许同来源登录跳转并切回同一页面，拒绝同来源未授权路径。
- Node/Web 类型检查、完整 Electron 界面回归、可信 IPC 与本地构建通过。核对主进程版本和登录交接逻辑、独立 Harness worker 与源文件一致。
- 全量首轮中断；复跑中执行引擎 92 项通过，Maven 宿主验证和 ZIP 附件测试出现 Git 及测试超时，未计为全量通过。

## 2026-12-02 完全访问下的浏览器交互免逐次审批，版本 0.1.247

- 浏览器点击、选择和按键先核对所属桌面会话，再根据可信的完全访问权限决定是否免单次确认。其他权限档位仍由所属窗口一次性确认。全局关闭审批、无窗口及远程路径不取得该本地权限。
- 涉及本地执行策略、审批工厂、版本常量及审批/Electron 回归。保留工具授权、取消、规划模式、页面归属和快照校验。
- 定向测试 56 项及 Node/Web 类型检查通过。真实 Harness 与 Electron 联测在全局审批最严格、当前桌面会话完全访问时，以有效快照执行两次点击并核对页面计数，未生成审批卡。
- 可信 IPC 和本地构建通过，核对主进程产物包含 0.1.247 及完全访问的浏览器审批分支。
- 全量首轮进程结束前完成 38 个测试文件。剩余 114 个文件分四批补跑通过，核对全量 152 个文件无遗漏，合计 1386 项通过、1 项可选 Maven 联测跳过。

## 2026-12-02 隔离 Eva 技能来源，版本 0.1.248

- 两套技能根均独立存在。相关记录确认原生文件和终端曾成功读取第三方技能清单。Eva 技能服务只列应用数据技能根及项目技能根。Pi/Harness 现在接收确切的 Eva 路径和显式选择规则，并明确已读取的外部文本不能成为技能来源。
- 技能服务拒绝被重定向的根、越界的技能目录或清单文件。加载和运行前复核缓存的目录；写入和打开文件夹使用受校验的根并校验落盘路径。项目优先级、关闭技能和分阶段写入保持有效。
- 涉及技能服务和设置 IPC、原生提示装配、版本元数据、技能及真实 SDK 用例。通用文件和终端仍按会话权限运行，提示约束不等同于全盘访问隔离。本轮未迁移或改写用户技能和历史会话。
- 技能和版本定向 87 项通过，Pi/Harness 原生会话初始化与续接定向 2 项通过。Node/Web 类型检查、可信 IPC 及本地构建通过，核对主进程产物包含新规则和版本。
- 全量分七批覆盖 152 个测试文件，1388 项通过，1 项可选 Maven 联测跳过。

## 2026-12-03 复杂需求交付流程设计

- 形成复杂需求的阶段设计，覆盖分析、方案、规划、任务、实施及五个检查点。规定两个 Agent 的交接、版本校验、退回恢复和人工验收，并列出需要通过的端到端场景。
- 交付物为 `docs/2026-12-03-复杂需求交付流程设计.md` 和工程记忆索引。与现有实现工作树、适用入口及人工验收的职责核对。设计待实现与联测。
- 将三轮评审意见补入同一设计稿。明确文档权威关系、技术探查、按依赖复查、单写入者交接、补丁及验证证据绑定、验收拒收、目标分支复核、测试环境和界面提示。补充相应端到端验收场景。
- 补充首版单 Git 仓库前置校验、关键验收预期归档及断言独立复核、主进程结构化放行规则。新增三类端到端验收场景。此变更为设计文档补充。
- 更新复杂需求交付设计稿，明确独立入口、运行状态、双 Agent 会话及验收记录的归属，补充入口隔离验收场景。核对设计正文与场景一致，运行实现及联测待完成。

## 2026-12-03 复杂需求交付入口与记录，版本 0.1.249

- 本地项目会话新增「复杂需求交付」。显式提交标题和需求正文后，主进程核对注册项目及 Git 来源，创建独立交付记录。同项目会话可从列表重开，其他项目无法读取该记录。
- 涉及 `ComplexDeliveryEntry`、`ChatPanel`、`complex-delivery` IPC/共享契约、`ComplexDeliveryStore`、存储注册与版本元数据。记录保存在 Eva 用户数据目录，原子写入，同一请求 ID 的重复提交按原正文及来源校验。
- 定向 10 项、Node/Web 类型检查和可信 IPC 边界通过。全量 153 文件执行完毕，1391 项通过、1 项跳过；既有 Harness 的隔离项目写入联测因 Win32 `ReplaceFileW` 1175 失败，单独复跑复现。
- Electron 界面回归通过，使用隔离夹具核对显式创建、重新打开并恢复需求原文、窄窗口布局和关闭后的焦点恢复。已目检交付详情截图。
- 首段状态是待分析。附件导入、完整工作树快照、双 Agent 编排及五个检查点后续接入。

## 2026-12-03 复杂交付需求分析与检查，版本 0.1.250

- 接入独立分析服务、两种 Agent 上下文、固定提交只读源码工具、分析状态 IPC 和交付详情。每个候选 `analysis.md` 带验收编号、源码引用及摘要，检查 Agent 独立取证。保留自动修订、业务决定、停止和恢复操作。
- 涉及 `complex-delivery-analysis`、`delivery-analysis-agents`、`delivery-source`、交付存储与契约、`DeliveryAnalysisPanel`、版本元数据及回归测试。定向 12 项、Node/Web 类型检查及可信 IPC 边界已通过。
- 全量 153 个文件共 1395 项通过，1 项跳过。Electron 界面回归验证显式分析、两阶段状态刷新及打开 `analysis.md`，已目检窄窗口截图。
- 该阶段使用 Eva 当前连接的模型。自动化验证使用受控响应与真实 Git，未调用用户模型账号。固定提交内读取文本，附件、未提交代码快照和方案及后续检查点尚待接入。

## 2026-12-03 复杂交付方案制定与检查，版本 0.1.251

- 增加独立方案启动及复核界面。`solution.md` 保存调用链与技术决策、兼容性、迁移和回退，以及各验收编号的实施与验证方式。分析与方案共用独立交付的双 Agent 检查和持久化状态。
- 方案必须绑定已放行分析的候选编号与摘要，检查前后核对。方案阶段的新业务决定提交后回到分析检查，旧版本继续归档。保留 0.1.250 分析文档路径和历史记录兼容性。
- 涉及 `complex-delivery-workflow`、`delivery-checkpoint-agents`、交付存储与 IPC、`DeliveryCheckpointPanel`、版本元数据及回归用例。方案按登记提交只读取证，未运行源码测试或修改项目。规划、任务与执行检查待接入。
- 定向 15 项、类型检查、可信 IPC 与 Electron 界面回归通过。全量 153 个测试文件共 1398 项通过、1 项跳过。方案验证使用测试模型响应和真实 Git 仓库，界面检查覆盖两阶段切换及两个文档的展示。

## 2026-12-03 复杂交付规划制定与检查，版本 0.1.252

- 在方案检查后显式启动规划。`plan.md` 包含验证基线、里程碑顺序、依赖、交付物、验收编号、验证环境和回退时机，结构化规划随候选保存。检查 Agent 独立核对已通过的分析、方案以及规划候选。
- 涉及交付编排、角色提示与解析、IPC、共享类型、交付详情、版本元数据和测试。启动及放行重验两份上游摘要，拒绝依赖顺序或验收覆盖错误。验证环境未确认、需要外部副作用却缺少隔离证据时，规划受阻。
- 定向 18 项通过。验证使用真实 Git 仓库及受控模型响应，规划阶段仅读取提交中的配置依据。任务拆分与任务检查待接入。
- Node/Web 类型检查、可信 IPC 边界与 Electron 界面回归通过。界面覆盖显式启动规划、编写与复核状态、三份文档展示。全量 153 个测试文件共 1401 项通过、1 项跳过。

## 2026-12-03 复杂交付任务拆分与检查，版本 0.1.253

- 在规划检查后显式启动任务拆分。`tasks.md` 及结构化任务记录包含里程碑归属、目标、依赖、字面改动范围、验收编号、完成条件和预期验证结果。检查 Agent 独立复核，放行前重验分析、方案与规划文档。
- 涉及交付编排和任务解析、共享类型、IPC、交付详情、版本元数据及测试。校验里程碑覆盖、验收归属、任务排序、路径边界与验证副作用，并从规划继承前置关系。
- 定向 21 项通过，使用真实 Git 仓库与受控模型响应。任务阶段只读取证，隔离工作树上的实际执行与执行检查待接入。
- 类型检查、可信 IPC 边界与 Electron 界面回归通过。界面覆盖显式启动任务、复核状态及四份文档展示。全量首轮 1402 项通过、1 项跳过，既有 Harness 两项编辑联测遇到 Windows `ReplaceFileW` 1175，单独复跑两项均通过。

## 2026-12-03 复杂交付隔离执行与检查，版本 0.1.254

- 在任务检查后显式启动执行。按登记的提交创建独立 Git 副本，执行 Agent 分任务使用受限文件工具，生成 `execution.md` 和真实补丁。暂停或验证受阻后，可从已完成任务的补丁继续。源 Git HEAD 变化会阻止继续使用旧基线。
- 测试入口支持仓库内 Node.js 测试或离线 Maven `pom.xml`。相同入口分别运行基线与补丁，记录输出和版本，并核对验证进程是否改变代码。已声明外部副作用的测试需用户确认使用隔离服务。检查 Agent 对真实补丁独立复核，缺测试或验收覆盖时受阻，通过后进入待人工验收。
- 影响执行编排、Git 副本、验证进程、产物存储、IPC 和交付详情。真实 Git 和 Node 测试覆盖越界拒绝、补丁恢复、基线失败到补丁通过与原仓库无改动。Node/Web 类型检查及可信 IPC 已通过。测试副本提供 Git 文件隔离，项目测试仍使用宿主进程权限。人工验收、集成和合并尚待实现。
- Electron 界面回归通过，覆盖选定测试、执行及复核状态、执行文档和补丁预览。全量 153 个测试文件，1405 项通过、1 项跳过。离线 Maven 入口仍待真实业务项目验证。

## 2026-12-03 复杂交付人工验收与合并前检查，版本 0.1.255

- 交付详情按批准的分析场景确认验收，展示执行测试证据和补丁摘要。主进程保存绑定补丁的人工结论。漏实现退回执行并把反馈交给作者和检查 Agent，业务范围调整退回分析。
- 手动触发的合并前检查解析登记的本地分支，在临时 Git 副本试应用补丁并复跑已选测试。记录目标提交、试应用摘要和结果，支持显示冲突、目标过期及中断后重试。实际合并仍是独立待实现操作。
- 影响 `complex-delivery-workflow.ts`、`delivery-integration.ts`、交付 Agent 与 Git 副本服务、交付共享类型、可信 IPC、`DeliveryAcceptancePanel.tsx` 和交付详情。定向 17 项和可信 IPC 校验通过。真实 Git 与 Node 验证旧回执拒绝、退回整改、目标分支推进、目标不同于 HEAD、补丁冲突和篡改阻断。Maven 复跑沿用已选入口，待真实业务项目联测。
- Node/Web 类型检查和 Electron 界面回归通过。界面覆盖逐项勾选才能提交、手动发起合并前检查、在途和通过状态，以及窄窗口布局。
- 全量 153 个测试文件，1404 项通过、1 项跳过、1 项失败。既有 DeepSeek Harness 编辑联测在系统临时目录复现 Windows `ReplaceFileW 1175`。将单项复测进程的临时目录切到工作区后通过。

## 2026-12-03 复杂交付本地合并与回执，版本 0.1.256

- 交付详情在合并前检查放行后提供显式本地合并确认。主进程重验批准文档、补丁、验收、目标及试应用证据，用目标提交作唯一父提交生成本地交付提交。活跃的目标工作树有未提交改动时受阻。
- 合并意向和回执绑定目标分支、前后提交、补丁及验证。Git 提交已到达目标分支而回执保存中断时，可重新打开或重复请求恢复，同一请求不创建第二个提交。
- 涉及 `delivery-merge.ts`、复杂交付编排、Git 副本、存储、共享类型、可信 IPC 和交付详情。真实 Git 定向测试覆盖过期目标、伪造摘要、脏工作树、未检出及关联工作树分支、实际合并与中断回执恢复。发布范围为本地，推送、部署及签名发布仍需独立流程。
- 18 项定向测试、Node/Web 类型检查、可信 IPC 及 Electron 界面回归通过。界面验证检查通过后仍须明确确认，并展示目标分支和前后提交回执。
- 全量回归中复杂交付测试通过。首次运行的既有深层源码取证和项目交接测试在单项复测中通过。短路径临时目录单进程复跑记录了一项既有 JDK 验收用例超时，使用系统临时目录单项复测仍超时。

## 2026-12-03 复杂交付接回项目聊天，版本 0.1.257

- 模型通过注册的 `complex_delivery` 工具启动、查询或继续真实交付。Eva、Pi 和 DeepSeek Harness 使用同一宿主编排。按用户消息幂等创建，运行的列表和工具操作绑定来源项目聊天。
- 分析至任务的已通过检查自动衔接。交付卡片留在当前聊天，展示后台阶段和产物，并承载业务决定、测试配置、人工验收、本地合并及回执。移除原标题栏弹窗。
- 影响注册工具、原生 SDK 桥接、交付编排及存储、可信 IPC、项目聊天渲染和测试。Eva、Pi 和 DeepSeek Harness 的受控模型调用均通过。定向回归覆盖决策后继续及执行前停留，类型、可信 IPC 和 Electron 界面回归通过。
- 全量单进程回归 153 个文件，1410 项通过、1 项跳过。使用短路径临时目录，先前超时的 JDK 验收用例通过。

## 2026-12-03 复杂交付复核结果恢复，版本 0.1.258

- 复核结果解析接受单独一块带 JSON 标记的围栏及前后说明。修正请求传入有界的上次回复及本 Agent 实际取得的证据编号，仍核对裁决、问题字段和证据来源。
- 连续校验失败时保留出错角色和具体原因。复测覆盖带说明的 JSON、矛盾裁决修正、无效字段诊断和继续复核同一份已保存分析。涉及 `delivery-checkpoint-agents.ts`、`complex-delivery.test.ts` 和版本元数据。两个定向用例通过，旧记录无法恢复原回复失败字段。
- Node/Web 类型检查通过。全量 153 个文件，1412 项通过、1 项跳过。本机历史记录仍保存分析候选，实际项目的模型复核待在原交付中重试。

## 2026-12-04 流程恢复与右侧导航，版本 0.1.259

- 交付检查点默认输出预算从普通聊天的 4096 改为 16384 token，移除额外的 8192 上限，继续遵守用户显式值、模型上限及上下文预算。长度截断只重生成一次完整精简 JSON，不执行截断的工具调用；再次截断显示角色、预算和继续方法。复核提示明确字段限制，summary/findings 校验定位字段及实际长度。旧错误在中文界面提供可继续的说明，保留原始记录和已保存文档。
- OpenAI SDK 的流式和非流式请求使用独立的取消信号，结束、异常和提前关闭后移除父信号监听器，避免 SDK 的请求监听器在整轮信号上累积。真实 SDK 配合受控 fetch 连续执行 28 次请求后无父信号残留，并验证取消仍能传递。
- 移除聊天底部常驻交付卡片，在右侧任务便签加入“流程”标签。`DeliveryWorkflowPanel` 展示当前本地项目会话的记录选择、阶段、来源提交、文档及原有决策/继续/验证/验收/合并操作。空态与读取失败分开，选择及异步读取按会话隔离；退回阶段不将历史下游候选打勾。展开和选择只属 renderer。
- 影响 `delivery-checkpoint-agents.ts`、`complex-delivery-workflow.ts`、`providers/openai.ts`、`DeliveryWorkflowPanel.tsx`、`TaskWorkspacePanel.tsx`、`DeliveryCheckpointPanel.tsx`、`ChatPanel.tsx`、`use-app-store.ts`、交付/取消单测、Electron 界面夹具及版本文件。工程架构与回归防护同步更新。
- 定向 3 个文件 79 项通过；`npm run typecheck` 和 `npm run verify:ipc-boundary` 通过。`npm run verify:ui` 最终复验通过，覆盖空流程、右栏迁移、真实组件的阶段轮询、文档、测试配置、人工验收、本地合并及窄屏。全量使用短路径临时目录、单 worker 执行，154 个文件全部通过，1421 项通过、1 项跳过；版本元数据一致性及差异空白检查通过。
- 风险边界：受控模型/SDK 与界面夹具验证不代表用户真实模型已完成原业务交付；历史失败记录需在更新后的“流程”页手动继续，模型持续返回超限/无效内容仍会明确停止。不修改用户原业务项目或运行数据，不生成安装包。

## 2026-12-09 本地历史产物清理

- 用户授权后清除 0.1.209、0.1.212、0.1.236 的打包目录、独立旧 `dist/win-unpacked`、0.1.237 的解包目录、过期打包诊断/顶层更新元数据、Rust `target` 缓存与三个空异常目录；合计删除 6,417,455,842 字节。保留 `dist/0.1.237-windows-x64` 的安装包、blockmap、更新描述及 SHA-256 文件供回退；该安装包不是当前 0.1.259 源码的构建。
- 将未跟踪的临时资料、演示文稿输出、设计中间文件与两份旧文档脚本移到项目旁 `../eva-历史归档/2026-12-09/`，共 370,646,762 字节。完整清单在归档的 `cleanup-report.json`。`tmp` 中三个已跟踪的模型/预览保留；已跟踪的根目录研究、模型和脚本不移动。
- 清理前后对 881 个已跟踪或未忽略新增文件核对 SHA-256，内容均未变；回退安装包与原 SHA256SUMS 一致。`npm run typecheck` 通过，当前开发依赖、`out` 与执行引擎入口仍在。随后仅补充本记录和清理回归约束，没有应用功能、版本或安装包更新。
- 风险：下次 Rust 编译会重建缓存；历史临时文件路径变更，需从项目外归档查找。未清理 `.git`、`node_modules`、`build/execution-engines`、`out` 或应用用户数据。


## 2026-12-09 复杂交付基线确认与分阶段恢复，版本 0.1.260

- 新流程登记 HEAD、分支、未提交文件清单及内容指纹；存在改动时停在分析前，在右侧“流程”选择已提交代码或当前代码的隔离快照。预览变化先刷新，模型工具不能代替用户选基线。快照复用受控工作树，保持原分支、索引和文件；分析、执行读取快照提交，集成仍读取原目标分支。已有快照改动不混入交付补丁，界面说明合并前需纳入目标分支；历史记录维持提交基线且不虚构当时的干净状态。
- 执行复核失败可只重审原候选，测试失败/缺失可从同一补丁创建新验证候选，不调用代码编辑角色。整改由用户选择批准任务，自动带入后续依赖，保留原补丁及其他任务的改动。修订进度绑定原候选、上游、任务集合和已完成项，应用或模型中断后跳过已完成修订；补丁、文档、任务范围及验收门禁继续检查。
- 分析、方案、规划和任务的作者/检查角色支持小段 Markdown、逐项场景/里程碑/任务/问题清单及元数据分块保存、读取和删除。公开产物与真实源码引用原子落盘，以角色、连接/模型、输入、语言和输出预算绑定恢复；日志摘要、源码 blob、行范围、单块字段/引用、完整清单及最终结构全部校验。短结果兼容完整 JSON，编辑任务与执行复核不暴露分块工具，截断工具调用不执行。
- 影响 `complex-delivery-store.ts`、`complex-delivery-workflow.ts`、`delivery-source.ts`、`delivery-execution{,-worktree}.ts`、`delivery-checkpoint-agents.ts`、新增 `delivery-sections.ts`、共享交付类型、模型工具、`DeliveryCheckpointPanel.tsx`、新增 `DeliverySourcePanel.tsx`、交付单测、Electron 夹具及版本元数据。架构和回归防护已同步。
- 已验证：Node/Web 类型检查、可信 IPC 校验与 Electron 界面回归通过，覆盖脏基线选择、复核重试、任务勾选、原验收/合并入口及窄屏。真实 Git/Node 验证快照不改原索引/HEAD/文件、快照与目标分支读取区分、过期预览拒绝、分块网络中断恢复/篡改拒绝、仅验证不编辑、复核保持候选 ID 和测试证据、定向修订及依赖中断恢复。全量单 worker 回归 154 个文件全部通过，1424 项通过、1 项跳过；随后补充修订中断用例及配置比较收尾，复杂交付 31 项完整复验与 Node/Web 类型检查再次通过。版本一致性、可信 IPC 和差异空白校验通过。
- 风险边界：受控模型测试不代表用户真实模型已跑通业务交付；长文仍受模型上下文及单字段上限约束。隔离验证副本仍使用宿主进程权限，原有测试环境确认、人工验收和合并确认保留。未生成安装包。


## 2026-12-09 复杂交付实时过程仪表盘，版本 0.1.261

- 右侧“流程”加入九节点线路，覆盖代码基线、分析、方案、规划、任务、执行、人工验收、集成检查与本地合并。当前摘要显示真实子阶段、当前/后续任务、已完成节点数与成功读取时刻。点击节点检查说明、候选版本和源码引用，可定位现有产物或处理入口；查看本身不触发执行。
- 任务队列展示当前生成的任务、依赖、范围、完成条件、验证预期和实际完成记录，支持全部/后续筛选。尚未生成任务时展示已产生的里程碑或等待说明；未复核内容标草稿。退回上游隐藏旧下游计划，修订任务独立计算完成状态，停止/失败不伪装成运行中。
- 仪表盘提供工作区展开入口，复用现有 renderer 布局状态；宽视图节点与任务并排，便签保留当前及下一任务摘要。使用现有材质、主题和字体；键盘焦点、窄屏与减少动画偏好保留。
- 执行宿主在真实副本准备、基线测试、代码任务、补丁验证和复核边界保存 activity；不改变模型提示、任务范围、补丁验证及验收/合并门禁。详情轮询提升到流程容器统一处理，失败提示正在重试并保留上次状态，恢复后清除提示。
- 影响新增 `DeliveryDashboard.tsx`、`delivery-dashboard.ts`、`delivery-dashboard.css` 及其单测；流程容器、原操作面板、renderer CSS 入口、交付共享类型、执行与编排服务、Electron 夹具与检查脚本、原 Git 联测及版本元数据。界面检查为每次运行分配独立 Vite 缓存并校验清理路径，避免遗留检查进程共用依赖缓存。架构与回归防护同步更新。
- 验证：`npm run typecheck`、版本一致性与差异空白校验通过；短路径临时目录、单 worker 全量回归 155 个文件全部通过，1433 项通过、1 项跳过，包含复杂交付 31 项和仪表盘 8 项。Electron 界面回归验证九节点、未来节点只读查看、断线后保留旧状态并自动恢复、任务实时切换/依赖/筛选、实际验证子阶段、展开双栏、窄屏重开便签，以及既有人工验收/集成/本地合并入口。受控测试和界面夹具不代表真实业务模型已完成用户需求；没有估算耗时、模拟思考或自动验收合并。未生成安装包。


## 2026-12-10 复杂需求生成斜杠入口，版本 0.1.262

- 输入 `/` 可选择 `/delivery · 复杂需求生成`，插入高亮前缀并显示填写提示；正文发送后通过专用可信 IPC 创建复杂交付，自动打开右侧“流程”并定位新记录。可退出命令并保留正文。选择或空前缀不创建；旧需求/DSL 命令、普通消息和同名技能保留各自路由。
- 宿主从持久化本地项目会话解析来源，以命令消息 ID 派生交付 ID，保存原文字请求和实际创建回执；重复请求和回执保存失败可幂等重试。清洁基线按现有编排推进，未提交代码仍等待用户选择，验收、验证和本地合并门禁不变。
- 提交期间按会话防重复；失败保留草稿及重试 ID，成功只清除原提交快照，用户新输入和其他会话不被迟到结果覆盖。直接入口当前接收文字需求，附件、图片、引用或技能会被明确提示移除并整理到正文；不静默消费。
- 影响命令目录、`InputBar.tsx`、新增 `use-delivery-command.ts`、renderer 导航状态与流程容器、交付服务与可信 IPC、共享协议/preload、版本元数据及命令/存储/交付测试、Electron 夹具与界面回归。架构与回归防护同步更新。
- 定向 3 个文件 50 项、Node/Web 类型、可信 IPC 与差异空白检查通过。Electron 回归覆盖菜单选择/空命令、保留正文退出、实际提交、失败重试 ID、重复 Enter 防重、新草稿保留与新记录定位，并保持旧流程、验收合并及其他界面检查通过。全量执行会话中断后根据已通过文件清单补跑剩余 115 个文件，逐文件合并核对全部 155 个测试文件，1439 项通过、1 项跳过；完整核对摘要保存于本地验证日志目录。真实模型生成仍受现有连接、上下文及检查门禁约束；没有生成安装包。


## 2026-12-10 复杂需求命令字体统一，版本 0.1.263

- 将斜杠菜单的命令 token 与附加中文名称分开排版：`/delivery` 保持和其他命令一致的等宽字体、字号与字重，中文名称及说明继承原界面字体，消除整行等宽字体造成的中文回退不一致。命令文案、选择与提交路由不变。
- 影响 `InputBar.tsx`、版本元数据、界面检查中的菜单预览截图及工程记忆。没有新增测试用例。Node/Web 类型检查和 Electron 界面回归通过，并检查了菜单实际预览；全量执行后既有深目录取证用例使用短临时路径复测通过，逐文件核对 155 个测试文件、1439 项通过及 1 项跳过。差异空白与版本一致性检查通过。受限环境中的 Electron 无法正常启动，界面与原生子进程回归已通过自动审批在正常本地环境完成；没有生成安装包。


## 2026-12-10 复杂流程活动显示与等待状态刷新，版本 0.1.264

- 修复等待状态停止轮询造成其他入口启动后画面不更新的问题：同一流程保持串行读取，在途 900ms、等待 3 秒，继续保留刷新错误提示、重试和迟到结果隔离。轮询更新不重置文档展开、节点选择或任务筛选。
- 主进程活动句柄公开当前作者/复核角色的实际模型请求、工具调用/结果及结构校验边界，最多保留最近八条事件，并提供当前角色的真实引用和已保存分块数量；分块恢复计数来自校验后的日志。角色返回、失败或中断即清除，不写入运行 JSON，不包含模型正文、工具参数或私有推理。
- 仪表盘顶部显示活动及当前请求等待秒数，等待时明确基线选择、业务决定、测试配置、人工验收及合并待办，并可定位原有操作区。旧阶段/角色或已停止的活动不会显示。完成节点仍只按原文档、复核和验收依据计算，没有模拟进度或绕过人工门禁。
- 影响交付共享类型、`complex-delivery-workflow.ts`、`delivery-checkpoint-agents.ts`、`DeliveryWorkflowPanel.tsx`、`DeliveryDashboard.tsx`、新增 `DeliveryLiveActivity.tsx`、仪表盘推导/CSS、相关单测与 Electron 夹具、工程记忆和版本元数据。
- 定向 2 个文件 44 项、Node/Web 类型检查、可信 IPC 与 Electron 界面回归通过；界面覆盖等待后无消息事件的后台启动、真实活动计数/时间线、刷新失败恢复及原验收合并入口，并检查实际截图。沙箱临时目录的 Git 所有权和路径长度错误已在普通本地短路径环境复验通过。
- 全仓验证未完成：首轮保留 68 个通过文件，6 个文件失败/超时，另 81 个文件尚未完成。失败涉及既有事件存储、回环 HTTP、附件、Maven、主线代码指纹及 Spec 验收测试，期间普通日志读取也显著变慢。按原标准发起六文件复测后仍未收齐结果；已精确识别并停止两次本次 Vitest 进程树，保留 `tmp/validation-0.1.264/` 日志和继续核对清单，不宣称全量通过，没有放宽测试阈值。需要在稳定的本地验证环境补齐这 87 个文件。
- 风险边界：真实用户流程仍须确认基线及原有人工门禁；当前请求耗时表示客户端等待时间，不能解释为完成比例。未操作用户业务项目或应用运行数据，未生成安装包。

## 2026-12-11 复杂交付生命周期、计划预检、材料与历史，版本 0.1.265

- 复杂交付接入共享调度器、运行注册表和工作区资源锁，统一停止覆盖排队、执行及自动衔接阶段。权限变化、删除来源会话、应用退出均取消对应交付；验收、集成及本地合并也使用同一生命周期。禁止失败阶段自动重放，执行时限从实际出队起算。修复运行状态误映射为失败、重复取消将终态改回取消中的问题，保留已真实完成的合并回执。
- 团队计划在首次执行和恢复前检查任务 ID、重复/缺失依赖、自依赖及循环。新规划只允许修正一次，无效计划不分派工作，不猜测依赖或生成兜底任务。
- `/delivery` 支持文档、独立图片、可信会话引用及所选技能参考。主进程完整读取并冻结材料，摘要绑定候选与分块恢复；长文本通过只读窗口读取，分析作者必须覆盖全文。图片按当前模型能力检查，技能及上传材料不扩权；失败保留草稿，幂等重试不覆盖旧材料。修复真实 PDF 在 worker/VM 边界传入 Buffer 时解析失败，保留有效 PDF 夹具回归。
- 每次阶段尝试及验收/集成/合并保存独立头部与公开活动日志，保留旧错误、实际模型、候选 ID 和每轮复核摘要。右侧流程新增执行历史、尝试切换与更早活动分页；重启未完成记录显示中断，旧版本活动不补造，日志不包含原始响应、私有推理或工具参数。
- 影响 `agent-os-scheduler.ts`、`task-execution-queue.ts`、`run-registry.ts`、`run-lifecycle-coordinator.ts`、应用服务/退出及会话 IPC；团队编排与新增 `team-plan-validation.ts`；交付服务、角色工具、存储与新增材料/历史模块；共享类型/IPC/preload；命令提交、流程面板、新增 `DeliveryHistory.tsx`、仪表盘/CSS；对应单测、PDF 夹具及 Electron 回归。架构、回归防护和三处版本元数据同步更新。
- 验证：关键运行链路四文件 63 项通过，新增的排队超时起算和复核留档检查通过；最终 Node/Web 类型、可信 IPC、版本一致性及差异空白检查通过。普通本地短临时路径、单 worker 全仓回归 157 个文件全部通过，1462 项通过、1 项跳过，已覆盖上一版本未收齐的测试文件。Electron 全界面回归通过并目检历史截图，覆盖附件/引用失败重试、历史分页及复核摘要；末轮首次在既有菜单焦点检查处失败，未改断言的完整复验通过。日志保存在 `tmp/validation-0.1.265/`，未放宽超时标准。
- 边界：文档只导入可提取正文，扫描件无正文会明确拒绝；独立图片需要视觉模型。长材料仍受实际模型上下文限制。测试夹具不代表真实业务需求已由模型交付；没有运行用户业务项目、自动验收合并或生成安装包。

## 2026-12-11 模型等待检测、取消与聊天恢复，版本 0.1.266

- 为三个模型传输接入统一请求生命周期：首个有效响应 3 分钟、流中连续无有效数据 2 分钟、非流式请求 5 分钟。有效数据包括真实推理和工具参数增量，不包括保活/空角色声明；不响应取消的 SDK 或迭代器也不能挂住宿主等待。清理保留原始网络/超时原因，不以 AbortError 覆盖。
- 禁用 SDK 隐藏重试，适配器和 Harness 各在其拥有的请求内最多重试两次，Harness 不再叠加适配器重试。退避立即响应取消，恢复 HTTP 408/5xx 分类。请求等待、接收、重试次数/倒计时及完成通过宿主状态事件公开，避免作为模型内容或传入 SDK。
- 输入框上方按真实模型/工具事件显示等待对象，长命令在记录折叠时仍显示命令及等待时长，超过一分钟提示可停止，不生成假日志/完成比例。错误区增加可展开和复制的脱敏诊断、模型连接入口及“保留结果并继续”；继续须等失败结果保存完毕，只提交核对旧结果后继续的新指令，保留已有消息与无关草稿。
- 影响新增 `providers/request-lifecycle.ts`、三个 Provider、错误分类与诊断、Harness 重试策略、AgentRunner/原生宿主/worker 及 IPC 事件映射、共享类型与新增 `diagnostic-redaction.ts`；聊天状态、ChatPanel、新增 `ChatRunStatus.tsx`/`ChatErrorPanel.tsx`、等待推导及局部主题样式；模型、原生引擎、聊天恢复单测及 Electron 夹具/回归，工程记忆和版本元数据同步更新。
- 验证：模型等待/取消/真实 SDK 重试及恢复定向检查通过，真实 Pi/Harness 状态旁路检查通过；最终类型、可信 IPC、版本一致性及本地构建通过。全仓首轮受执行环境中断，保留 30 个通过文件后补跑其余 129 个，逐文件合并核对 159 个文件、1482 项通过及 1 项跳过，无未完成文件或未处理的异步异常；日志及清单保存在 `tmp/validation-0.1.266/`。沙箱原生写入验证出现环境限制，按原断言在本地短临时路径复验通过，未放宽超时。最终 Electron 全界面回归通过，覆盖折叠命令等待、重试倒计时、可展开的脱敏诊断、保留草稿继续及浅色/深色/星空窄窗口，并目检实际截图；本地构建产物为 0.1.266，未生成安装包。
- 边界：时间表示宿主等待时长，不能证明远端服务或命令进程仍健康；请求时限可能中断长期无输出的慢请求，已有结果可继续。未对用户业务项目执行命令，未修改运行配置或生成安装包。


## 2026-12-11 移除固定自动输出预算，版本 0.1.267

- 按用户要求移除自动模式的 4096/8192/16384 输出默认值及原生四分之一上下文输出限制。共享策略优先尊重模型手动预算、原生显式预算及上游声明上限；未知上限时省略 OpenAI/DeepSeek 和 Responses 的输出参数，不猜测新数值。需求工程和复杂交付同步采用，输入估算与真实输出额度分开，保留上下文边界。
- Messages 的必填额度由已有能力或模型发现取得并缓存，发现不可用/未声明时给出明确配置方法；移除协议层 4096 回退。设置自动显示为空/由模型服务决定，清空原生预算真正恢复自动，移除旧原生输入框的 131072 数字上界，保留明确预算和思考选择。
- 原生模型达到实际输出上限时明确报告未完成并保留返回内容；共享原生解码器不执行截断回复中的工具，即使单个工具参数完整也不执行，不自动重放动作。
- 真实 Pi/Harness 持久化续接回归覆盖 16384 → 自动 → 60000，确认下一轮使用新额度且保持同一原生历史；无需为预算变化迁移或删除旧日志。
- 影响共享预算/输入估算/版本常量、执行引擎配置类型、Agent 原生宿主与原生模型解码器、Provider 请求字段和 Messages 元数据、需求工程/复杂交付/检查点、模型连接与引擎设置 UI，以及对应预算、Provider、原生引擎、交付与 Electron 回归。架构和回归防护同步更新；包/锁文件版本为 0.1.267。
- 验证：首批预算/Provider/普通 Agent 定向 120 项通过；交付/原生/Provider 定向 197 项通过；最终新增自动预算、较大元数据与截断工具检查通过，类型及可信 IPC 检查通过。全仓、界面与本地构建结果核对后补记。
- 边界：模型服务自身默认额度、真实上限及上下文边界仍适用。必填额度而无元数据的连接需明确配置，不承诺无限输出；本轮不改变用户的思考档位，不运行用户业务任务，不生成安装包。

## 2026-12-11 按用户要求打包 0.1.267

- 将当前工作区（含 0.1.267 未提交改动）制作为 Windows x64 NSIS 安装程序，按打包规则保留版本 0.1.267。编译阶段 `npm run build` 通过（清理 out、同步执行引擎、主进程/预加载/渲染层构建），随后用本地 `node_modules/.bin/electron-builder --win` 输出 `dist/0.1.267-windows-x64/Eva Setup 0.1.267.exe`，231,574,682 字节，同目录含 blockmap、`latest.yml` 与 `SHA256SUMS.txt`。
- 环境失败模式：本机 `npx electron-builder` 在 npm 11.19.1 / Node 24.22.1 下崩溃（`minipass-flush` 的 `Class extends value undefined`，位于 npm 自带依赖），与项目依赖无关；改用本地 CLI 直接打包成功。后续本机打包不要依赖 npx。
- 校验：安装包内 `app.asar` 的 package/版本为 0.1.267，`latest.yml` 版本/大小与产物一致；`resources/execution-engines`（harness/pi/worker 等）与 `searxng` 已随包；`SHA-256 86aa6b1dd0974652ca5b3e81ef1502984ba7c7531aed8f057b889e79dacca159`。沿用 0.1.267 已记录的测试结果，本轮未重跑全量测试。
- 边界：未运行安装程序、未覆盖用户已有安装、未配置代码签名；安装完成后不调用真实模型。安装包包含当前未提交源码，未提交或推送。

## 2026-12-17 补齐 0.1.267 验证收尾记录

- 接续中断会话，核对 `tmp/validation-0.1.267/verified.json` 与当前 159 个单测文件及其引用日志：无缺失或多余文件，合计 1498 项通过、1 项跳过。原生引擎的 105 项既有用例与 2 项新增预算续接用例分次通过，未将筛选运行的跳过项计为未验证。
- 2026-12-11 保存的最终 Node/Web 类型检查、可信 IPC、Electron 界面回归及本地构建日志和退出码均通过；界面最终复验包含此前失败的仪表盘展开/收起及窄窗口切换，以及自动输出额度显示和保存检查。三处版本元数据保持 0.1.267。
- 本次仅补记工程文档，未修改应用源码、版本或已有构建，未重新执行全仓测试或生成安装包。既有受控回归不代表真实模型服务已完成业务验收；已有未提交改动继续保留。

## 2026-12-17 Lean 形式化验证接入系统设计（未实现）

- 新增 `docs/2026-12-17-Lean形式化验证接入复杂交付流程方案.md` 并在 `PROJECT_MEMORY.md` 建立索引。依据现有交付类型、执行/验证/验收/集成/合并服务、存储、可信 IPC 及右侧仪表盘，设计前置性质契约、执行复核后独立验证节点和最终集成树复验。
- 明确模型证明与源码对应证据分层、首版受限 TypeScript 适配器、隔离 Lean 执行器、公理/命题身份审计、版本绑定、组合门禁、失败恢复、历史兼容、运行时角色边界及分期验收。外部技术事实核对 Lean 官方文档及 Kiro 实践，默认策略与资源参数均标为设计建议。
- 验证仅为文档结构、引用/代码位置及差异检查；没有运行 Lean、修改应用逻辑或证明任何现有业务模块。应用版本仍为 0.1.267，未生成安装包。实现风险主要为模型/性质与业务及源码语义的对应关系、语言支持范围及 Windows 隔离环境可用性；现有运行时回归规则不因本设计改变。

## 2026-12-17 需求标准化与澄清接入设计（未实现）

- 只读检查用户提供的 `erp-req-clarifier` skill 与九章 PRD+FS 模板，新增需求标准化设计文档及工程索引，补充同日 Lean 方案的前置阶段与需求发布依据。压缩包与两个源文件的内容摘要在设计文档记录，不安装或执行附件。
- 设计原始材料归档后、代码分析前的标准化/澄清/独立复核/发布门禁，最多三问、来源与建议分离、正反向流程检查、稳定 BR/AC 编号、非阻断默认确认、过期回答防护、下游版本失效及领域模板。原模板具体科目/精度/转资数据保持示例，不作为用户业务事实。
- 本轮仅文档结构、来源指纹、链接、设计一致性及差异检查；没有修改运行时代码、实际验证模型流程或运行 Lean。应用仍为 0.1.267，未打包。风险为模板业务污染、材料遗漏及上下游契约错配，设计待实现验证，既有运行时回归约束保持。

## 2026-12-17 Spec / DSL 混合生成设计补充（未实现）

- 新增 `docs/2026-12-17-Spec与DSL约束下的混合代码生成方案.md`，同步前两份设计稿和工程索引。Spec 结合标准需求/方案/源码约束；DSL 仅表达支持的局部语义，生成器与 AI 按已批准任务分工，未覆盖规则仍需实现与验证。
- 明确生成文件所有权、AI 修改后的再生成保护、独立验收、生成器版本与最终源码证据绑定；保持现有 `/coding` 零模型调用及旧管线状态归属，Java 生成能力不冒充 Lean Java 适配能力。
- 仅核对文档结构、链接和设计边界；未实现或运行新生成路径，应用仍为 0.1.267，未打包。剩余风险包括语义转换偏差、生成器能力缺口、产物覆盖及模型/真实实现对应，需按方案验收。

## 2026-12-17 统一为 Spec / DSL 驱动的 AI 实现设计（未实现）

- 新增 `docs/2026-12-17-基于Spec与DSL的AI代码实现方案.md`，原混合生成文档替换为兼容链接说明；更新需求标准化、Lean 方案和工程索引，取消新复杂交付默认的生成器/AI 双路径选择。
- 统一为 Spec 与 DSL 契约包发布后由 AI 结合完整规格及真实代码实施；不支持 DSL 表达的要求保留覆盖与任务，不能丢弃。区分业务 DSL 与 Lean 性质 DSL，形式化依据显式绑定 Spec/DSL/验收发布版本；旧独立 `/coding` 的确定性、零模型调用约束保留。
- 检查文档结构、链接、活动设计中旧路径表述及依据一致性；未修改或运行应用代码，版本仍 0.1.267，未打包。主要风险仍是规格/DSL 翻译偏差、AI 实现违约与真实代码验证边界，需在实现后按验收矩阵验证。

## 2026-12-17 明确原始需求输入与完整阶段顺序（设计未实现）

- 更新 AI 实现主方案及需求标准化方案，将原始输入、原件归档、标准化初稿、澄清复核和确认发布分开展示；明确原始材料与标准需求/Spec/DSL 分别保存，不能以派生产物覆盖输入。
- 固定完整交付顺序并补充输入至标准需求的交接表；人工业务验收、最终集成检查和用户确认合并继续独立。核对文档结构、链接与差异；未更改运行时代码或版本，未执行新流程验收，原版本 0.1.267 保持。

## 2026-12-18 标准需求、Spec/DSL 与形式化验证首版接入，版本 0.1.268

- 新建交付保存 `contract.version=1`，在原始材料归档后后台生成九章标准需求、逐轮最多三问、独立复核及人工发布。确认绑定当前文档摘要与真实回答；文本引用校验字符区间，图片引用绑定原件摘要，不能把模板示例、模型建议或泛称“按默认”升级为业务决定。基线确认前角色只有材料工具且不启动源码枚举；原始需求不被派生文档覆盖。
- 技术方案通过后自动发布 Spec 和业务 DSL，覆盖账本保留 DSL 不能表达的规格项。宿主沿用标准需求 AC 与独立验收预期；AI 读取完整标准需求、Spec、DSL 和真实项目后实施，不增加固定业务生成器。直接启动与自动衔接均核对不可变产物、复核与上游摘要；历史无 contract 的记录及独立 `/coding` 保留原行为。
- 测试/执行复核后进入形式化节点；首个适配器限 TypeScript/JavaScript/MJS 的有限、同步、无 import 纯 reducer。宿主生成终态吸收/无动作/任意有限事件序列保持定理，穷举真实源码与完整转换表对应并执行比较器负对照；计划在隔离容器内运行 Lean、公理审计与同内核 leanchecker 重放。结果、模型、驱动、源码输入和工具链回执绑定补丁。所需性质未完成、反例、环境缺失或证据过期均阻断；无适用性质经独立复核后只记 not-required。最终试应用树单独复验，合并回执记录其摘要。
- contract 阶段复用共享调度、工作区锁、运行注册表、取消和历史；修复停止后衔接、业务验收退回遗漏标准化，以及执行后形式化启动前中断的恢复。需求补充与业务退回单独留存回答，清除确认和 Spec/DSL/证明，必须重新发布；旧产物保留归档。renderer 新增契约面板及四个导航节点，输入草稿和视图状态不进入业务持久化。
- 影响新增 `shared/types/delivery-contract.ts`、`delivery-contract-{schema,store,agents}.ts`、`delivery-formal-runner.ts`、`DeliveryContractPanel.tsx` 和容器配方；调整交付共享协议、工作流、检查点角色、源码/集成服务、存储与工具、流程/历史/仪表盘、单测与 Electron 夹具。更新四份设计稿、实际使用说明、工程架构/回归防护与三处版本元数据。
- 验证：新增契约端到端与仪表盘共 20 项通过，覆盖真实 Git 副本、真实文件工具修改、Node 测试、人工验收、最终集成检查及业务退回；模型响应为受控夹具，不代表真实模型完成业务交付。首轮全仓 160 文件中 25 项因 TEMP 正反斜杠不同失败，改用 Windows 标准路径后原断言 25 项通过；合并最终契约/仪表盘报告逐文件核对为 160 文件、1509 项通过、1 项跳过，无缺项，清单在 `tmp/validation-0.1.268/verified.json`。后一次全仓执行中途无完整 JSON/总结，不以其退出码作为全量成功证据；其中旧工作进程/新用例的恢复衔接失败已由最终契约报告覆盖。
- 最终 Node/Web 类型检查、本地构建、可信 IPC、版本一致性及差异空白检查通过；本机 npm 在脚本前失败，使用项目本地 TypeScript、Vitest 和 electron-vite CLI 执行等价校验。Electron 全界面最终复验通过（`tmp/contract-ui-delivery-final.log`），覆盖无默认选中、问题阻断发布、回答内容/当前修订绑定和 360/620px 窄面板，并目检契约面板。先前一次复验在既有仪表盘缩放/面板切换处失败，保留日志；未放宽断言的完整复验通过。
- 剩余限制：开发机没有可用 Docker/Lean 容器，未实际执行容器内证明、重放及源码对应；镜像配方也未构建验收，不宣称已证明任何业务程序。首版新契约角色使用有界完整 JSON，尚未扩展既有逐字段分块恢复、更多语言/性质及结构化 Lean 依赖遍历；当前固定证明文本用输出公理审计。未运行用户业务项目、安装系统工具链、打包、提交或推送。


## 2026-12-18 内置 Lean 工具链，移除 Docker 部署要求，版本 0.1.269

- 按用户要求将 Lean 作为 Eva 随包能力，删除首版 Docker 执行与镜像输入；用户不需要 Docker/WSL/Lean/elan/lake/额外 Node，也不配置路径。`delivery-lean-toolchain.ts` 从固定应用资源读取原生 Lean 4.28.0 和 leanchecker，验证平台、归档身份、逐文件摘要、路径及必要许可，缺失/损坏时明确提示修复安装，不搜索 PATH、不运行时下载或切换外部后端。
- 新增 `delivery-reducer-interpreter.ts`，将真实受限状态函数源码解析成封闭的指令数据，穷举声明域并执行比较器负对照，不 eval、导入、转译执行或启动生成的 JavaScript。严格拒绝调用、全局、循环、赋值、属性访问、方法/访问器、展开及其他未支持语法（包括不可达分支）；限制输入、结构和计算步数。该机制的可信边界包含 TypeScript 解析器和 Eva 解释器，不冒充目标 JS 引擎执行或 OS 沙箱。
- 原生进程仅接收宿主固定证明模板，无用户项目 Lean/Lake 配置、插件、#eval 或脚本；隔离临时目录，使用最小环境，Lean 编译进程限制内存/心跳/线程，所有工具进程限制时长/输出。取消与超时后终止进程，等 close 后再清理；不产生目标项目子进程。实际验收发现旧 simp 证明带入额外公理，改为显式 Eq.trans/congrArg 归纳推导，三个指定定理均要求无公理并真实重放。
- `resources/formal/toolchains.json` 固定官方发布各平台归档 SHA-256；新增准备、文件清单与实际验证脚本。构建者首次显式下载已固定归档，普通 build 使用缓存并核验，extraResources 携带精简运行库、Init 模块及 LICENSE/LICENSES。当前 Windows x64 为 2077 文件、731676792 字节（含清单，约 698 MiB），完整开发模块与原生编译工具不随包；其他平台归档已固定但未实机验收。构建时重复版本探测后 Windows 扫描器曾短暂占用目录，增加有界重命名重试。
- formal 依据升级为解释器 v2/Lean 4.28.0，旧证明需重验；需求、Spec/DSL 依据保持旧算法避免无关失效。候选与最终试应用树继续分别绑定报告，归档源码、指令、固定证明、工具链身份及审计/重放输出；修改归档或目标依据不能放行。界面仅显示内置能力与真实结果、提供重试，不保留镜像配置。
- 影响新增工具链/解释器服务和原生验证测试，重写 `delivery-formal-runner.ts`，调整工作流、契约依据、共享动作、契约面板、浏览器夹具/断言、构建资源/脚本、Node tsconfig、版本元数据及使用说明/工程记忆；移除旧 Dockerfile。原有 0.1.268 未提交改动保留。
- 定向 2 文件 22 项通过：真实 Lean 证明/同内核重放、错误命题拒绝、源码反例阻断、最终试应用树与过期目标、归档与工具链篡改、运行前/启动后取消；既有标准化到集成的真实 Git/Node 链路保持。精简工具链独立实际烟测通过，最终 Node/Web 类型、IPC 边界、包资源清单及本地构建通过。最终 Electron 全界面回归通过，新增内置 Lean 文案、无镜像输入和验证动作检查通过；首次界面被本轮 PROJECT_MEMORY 编辑触发 Vite 重载后失败，完整复验未放宽断言。全仓完整运行 161 文件中三项超时（首次加载的旧前置校验、原生 Lean 集成及既有工作树快照），保留原报告；修正前置条件顺序后定向两文件 22 项通过，原有工作树文件四项按原断言/时限复验通过。逐文件合并核对为 161 文件、1522 项通过、1 项跳过，无缺失或未处理失败，清单与出处在 tmp/validation-0.1.269/verified.json；不将首轮失败说成单次全量成功。未增加测试超时。
- 边界：只保证当前受限纯状态函数性质，不宣称整个 AI 程序正确。原生 Lean 是随包受信任程序，本路径没有 Windows AppContainer/内核级隔离；任意用户 Lean 或原生代码执行不得进入此路径。没有生成安装包、改动系统工具/用户项目、提交或推送；已准备的是构建资源与可运行验证实现。


## 2026-12-18 需求保真、冻结验收与形式化接入保证，版本 0.1.270

- 按审查建议优先落地四项。新交付默认 contract.version=2，保留协议 1 历史行为。新增宿主 BR/AC/策略差异与回答 scope 约束，只有新回答关联项可变，旧回答不能重新授权；整份修订明确完整范围。发布需要逐项确认真实变更，界面显示版本对照及回答来源。
- 每项 AC 的 required/optional/not-applicable 策略在需求发布时冻结，DSL 不能降级或省略必需性质。Lean 结果明确 satisfied/partial/not-required/blocked，部分完成需要人工逐项知晓可选未证明项；最终树新增未确认例外仍阻断。反例或接入问题可返回原执行修订，冻结预期保留。
- 独立验收作者与复核角色在实现前形成不可变测试套件。宿主在隔离验证副本临时覆盖冻结测试、finally 恢复；Node 以 AC 名称绑定实际顶层 TAP，Maven 以全限定类#方法绑定本轮 Surefire XML，禁止旧报告、跳过、重复、缺失或失败冒充覆盖。结果绑定 suite/源文件摘要/用例/输出摘要/当前补丁；候选、人工验收及最终集成和合并沿用并检查。
- 形式化性质声明业务入口，首版检查相对 ESM 直接调用及同名遮蔽，冻结测试需调用入口且不能直接导入目标；临时替换错误实现必须令关联 AC 逐项真实失败，再恢复代码并核对树。证据只覆盖选定入口/用例，不证明所有调用路径或任意输入条件。
- 影响新增 `delivery-requirement-changes.ts`、`delivery-acceptance-suite.ts`、`delivery-formal-integration.ts` 和 assurance 单测；修改共享契约/验证/验收类型、标准化/DSL/测试角色、契约依据与存储、主编排/执行/集成/验证/形式化、契约和人工验收面板及仪表盘、浏览器夹具/断言、使用说明、工程记忆和版本元数据。验收测试到实现衔接加入取消代次检查，避免停止后继续实施。
- 已完成核心四文件 68 项验证，包含原五阶段历史、协议 2 标准化到人工验收/最终集成、真实 Node 冻结用例、实际 Lean 重放与业务变异、篡改/越界/策略降级/缺失跳过的拒绝。针对同名参数遮蔽发现并修正检查范围。最终 Node/Web 类型、可信 IPC、包资源清单、版本一致性、差异空白及本地构建通过；Electron 全界面回归通过，覆盖需求变更未核对不能发布、部分完成未知晓不能验收，以及历史流程与窄窗口。全仓进程中断后保留 44 个已通过文件，再按精确缺失清单补跑其余 118 个文件全部通过；逐文件核对 162 文件、1528 项通过、1 项跳过，无缺项或未处理失败，清单与日志出处保存在 tmp/validation-0.1.270/verified.json。未放宽原测试时限，不将分次完成表述为单次全量成功。
- 边界：冻结测试正确性仍需独立审查和人工业务验收；TAP/JUnit 来自实际宿主测试进程，不能视为对恶意项目工具链的数学证明。首版业务接入限 TS/JS 相对 ESM 直接导入路径；当前新增 Maven 路径的 XML 绑定有定向解析测试，尚未完成真实企业 Maven 项目的整链验收。未扩展更多 DSL 语义、分块/增量恢复或真实模型试点；未打包、提交或推送。


## 2026-12-18 移除输入框上方重复运行状态，版本 0.1.271

- 按用户标注移除 ChatPanel 输入框上方的 ChatRunStatus 挂载，不再显示模型正在返回内容、等待/最近活动秒数、工具等待及重试倒计时。停止、提问/审批和错误恢复各自原入口继续工作；未更改请求生命周期或持久化聊天数据。
- 影响 ChatPanel.tsx、既有 Electron 状态条检查、版本元数据、架构与回归防护。界面回归改为确认执行和重试时该区域无状态条；没有添加重复实现的单测。
- 验证：聊天恢复与版本定向 7 项、Node/Web 类型检查、完整 Electron 界面回归通过，实际截图确认状态条消失且输入/停止按钮可用。全仓单次运行 162 文件通过，1528 项通过、1 项跳过；日志保存于 tmp/validation-0.1.271/。版本一致性与差异空白检查通过。未打包、提交或推送；此前交付流程改动继续保留。
