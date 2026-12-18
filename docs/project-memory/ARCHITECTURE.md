# 项目架构记忆

## 标准需求与实现契约（0.1.268—0.1.270）

- 0.1.268 引入五检查点外的 contract 协议，0.1.270 新建默认 version=2：原始材料归档 → 九章标准需求/最多三问 → 人工发布 → 基线/分析/方案 → Spec/DSL → 规划/任务/AI 实现 → 项目测试/复核 → 适用形式化验证 → 人工验收 → 最终树复验/显式本地合并。历史无 contract 的记录保留原五阶段行为；独立 `/coding` 不变。
- `delivery-contract-{schema,store,agents}` 负责来源与覆盖校验、双角色语义复核及不可变 JSON 产物。文本引用绑定字符区间，图片引用绑定原件 SHA-256，确认引用真实回答 ID。宿主从已发布需求提供 AC，Spec/DSL 不改写验收预期。候选摘要绑定确认需求及相关 Spec/DSL；完整规格交给 AI，不依赖固定业务生成器。
- 需求标准化与 contract 操作复用交付调度、互斥、停止及历史。命令先持久化原文与回执，后台标准化；基线选择前标准化角色只有材料工具，`DeliverySource` 的 materialOnly 模式不启动源码枚举。修订/人工业务退回单独保存回答并清除确认与下游契约，重新发布后再继续；旧产物归档保留。
- `delivery-formal-runner` 首版只支持 import-free 的同步有限字符串状态/事件 reducer，宿主生成固定 Lean 定理，审计公理并由 leanchecker 同内核新进程重放，穷举真实源码的受限解释语义与 DSL 全表对应并做比较器负对照。源码、模型、解释器指令、审计回执及工具版本归档；不是任意程序证明。验证与最终试应用树分别绑定依据，最终树报告摘要进入合并回执。
- 0.1.269 以随包的 Lean 4.28.0 原生工具链替代 Docker。`delivery-lean-toolchain` 校验平台、固定归档身份、逐文件摘要及路径；只执行宿主生成的固定证明并限内存/心跳/线程/时长/输出，取消后等进程 close 再清理。`delivery-reducer-interpreter` 对真实源码构造封闭指令并穷举，不执行生成的 JavaScript。该限制不是 Windows OS 沙箱。无适用性质只记 not-required，组件缺失/损坏或所需性质未通过则阻断。构建准备/验证脚本从固定官方归档抽取运行库、Init 与许可，extraResources 随包携带；Windows x64 已实际证明与重放。`DeliveryContractPanel` 与仪表盘从宿主结果展示，不补造证明或百分比；选择/输入草稿属于 renderer 状态。

## 逐项交付保证（0.1.270）

- `delivery-requirement-changes.ts` 按 BR、AC、验证策略计算宿主变更清单。回答 scope 从当前问题关联推导，只允许本轮新回答改变其范围内旧项；原有未答问题不能静默消失。明确整份修订记录完整范围。每份需求发布存 answerIds 和变更清单，可信 publish 检查 reviewedChangeKeys 完整一致。
- 协议 2 的标准需求冻结逐 AC 的 required/optional/not-applicable 策略；DSL 不得降级 required，必需项不能以空性质或不适用理由绕过。正式结果区分 satisfied/partial/not-required/blocked；人工接受 partial 必须精确确认未证明的可选 AC，最终树不能新增未确认例外。
- 选择测试入口后、实现前的 acceptance-tests 阶段独立生成/复核 `DeliveryAcceptanceSuite`，不可变发布绑定完整上游和 recipe。`delivery-acceptance-suite.ts` 将冻结测试暂时覆盖至隔离验证副本并恢复原文件；执行作者无法修改宿主预期。Node 按顶层 AC 同名用例绑定实际 TAP，Maven 清除对应旧 XML 后按 classname#method 绑定实际 Surefire 结果。结果摘要绑定 suite/源文件/用例/输出/补丁，人工验收和最终合并均检查全部 AC 的逐项通过。
- `delivery-formal-integration.ts` 对声明入口核对相对 ESM 直接导入调用及同名遮蔽，要求冻结测试通过入口调用且不直接导入证明目标；真实临时变异必须令关联 AC 逐项失败，finally 恢复目标并检查代码树。首版证据仅覆盖声明入口及用例，不宣称全应用可达性或任意输入前提。修复形式化问题返回原执行任务，保留冻结用例。
- 上述步骤沿共享调度、工作区锁与停止句柄；验收用例准备到实现衔接增加取消代次检查。新存储验证协议 2 契约及验收文件结构，旧协议 1 保持原产物与流程，不补造新保护。

## 运行时分层

- `src/main/`：Electron 主进程、AgentRunner、工具执行、持久化和 IPC。
- `src/preload/`：受控的 renderer/main API 边界。
- `src/renderer/`：React UI、Zustand 状态和消息展示。
- `src/shared/`：跨进程类型、协议和常量。
- `tests/`：Vitest 单元测试。

## 对话链路

1. renderer 在发送时立即加入用户消息，并把本轮放入 `streamingByConversation`。
2. main 进程持久化用户消息，AgentRunner 执行模型和结构化工具。
3. IPC 把真实的 thinking、progress、tool call、tool result 和 done 事件发回 renderer。
4. renderer 在流式期间展示临时消息；done 后生成最终 assistant 消息并刷新会话。
5. `MessageList` 的虚拟滚动只负责可见性，不得改变或替代持久化消息集合。

桌面会话首屏通过 conversation.load 的历史窗口读取最近 100 条原始记录，旧页按存储位置向前加载；省略窗口参数仍返回完整历史。草稿保留在当前窗口的 renderer store。重新生成通过同一宿主发送路径追加一次尝试，保留原问题、回复及当前草稿。

现有项目实现的审查卡从已发布验收契约、验收段落或用户手工补充形成清单。主进程在任务目录的 acceptance.json 原子保存逐项人工确认，使用修订号防止旧卡覆盖，校验补丁摘要和本会话工具结果。验收清单独立于 RMSD 正式发布状态。

## 回复展示边界

- 工作台展开复用既有右栏组件树；`useAppStore.workspaceExpanded` 与设置页的分组导航状态均为 renderer 布局状态。展开视图以普通工作区域提供侧栏导航；紧凑抽屉仍使用 modal floating-layer，Select/Dialog 的顶层关闭与焦点规则不变。`ui/Switch` 提供统一的原生布尔控件。
- Renderer 的 `lib/workspace-layout.ts` 统一主列/侧栏/右栏宽度预算；抽屉、可见尺寸和焦点属于 UI 状态，不进入会话持久化。`lib/floating-layer.ts` 统一 Dialog/Select/紧凑右栏的关闭顺序与焦点边界。
- 活跃模型连接与模型通过有类型的 `config:select-model` IPC 一次写入 electron-store，renderer 等保存成功后再切换显示。禁止以两条独立配置写入代替该接口。
- 思考档位存于连接的 `ProviderModelOption.reasoningSelection`，同一 typed IPC 原子保存，按连接/模型隔离。`shared/model-reasoning.ts` 解释真实能力与协议，provider 实例替换仅影响后续运行；Eva/Pi/Harness 使用实际请求参数，显示偏好不覆盖思考选择。能力未知不展示假档位。
- 图片识别设置按连接和模型保存在能力档案的可选 `visionEnabled` 字段。没有手动选择时，配置界面与聊天运行时共用 `supportsImageInput` 的能力默认值。
- 单次输出预算随模型能力档案按连接和模型保存。模型发现记录上游声明的 `maxOutputTokens`，用户值 `outputTokenBudget` 独立保留。配置预览和 Eva/Pi/Harness 共用预算计算，自动采用上游声明的输出上限，未知时不添加请求输出参数；显式值仍受上游及上下文边界约束。

- `ask_user` 通过会话专属的即时流事件进入输入框上方的等待区。前端先提交该会话已到达的正文与结构事件，再显示或关闭卡片。卡片生命周期由提问 ID 驱动，与虚拟消息列表及消息记录分离。
- 工具时间线和最终 Markdown 回复属于同一轮，但必须是两个独立的布局区域。
- 工具时间线只能来源于真实工具事件；不能用模型文本伪造执行记录。
- 最终回复由模型根据任务类型自适应组织，系统提示只提供条件式规则。
- 不展示模型私有思维链；可以展示简短、可验证的公开进展。

## 记忆边界

- 项目任务主线通过 `PurposeStore` 保存为项目内 `.eva/purposes/<uuid>.json`，不属于个人长期记忆或本仓库工程记忆。`PurposeService` 通过本机会话的 `purposeId` 和注册项目定位文档；隐藏工作会话沿父关系查找，跨机器只依赖主线文件，不要求历史会话存在。
- 主线 IPC 使用 trusted facade 与共享类型契约；创建/更新/笔记/人工交接/检查/新会话继续分别暴露。普通会话更新禁止修改 `purposeId`，关联只能通过校验同项目和执行状态的专用操作。
- 桌面聊天、独立 Goal/团队、App Server、QQ 注入有上限的主线参考；Goal 在步骤边界刷新 `GoalStepHandoff.purposeContext`，继续保持步骤会话与父聊天隔离。实际工具元数据与时点代码指纹自动记录，公开 AI 进度报告通过受审批的 `record_purpose_progress` 写入，不能代替人工验收。
- 侧栏项目行不重复显示项目主线入口。主线可从聊天标题栏或任务工作区打开。主线界面使用右栏 `purposes` 标签；选中主线、编辑草稿、接手检查和复核状态为 renderer 局部状态。项目 JSON 的写入采用原子重命名、期望 revision 和目录写锁；活动执行句柄仍由 `activeRunRegistry` 管理，不写入可移交文件。
- `PurposeDraftService` 是无工具、无持久化的辅助模型分析，读取当前选定模型、需求、用户明确勾选的同项目公开会话片段和缓存索引元数据。生成/取消走独立 typed trusted IPC，以 renderer ID 隔离在途请求；取消/60 秒超时不接收迟到结果。`PurposeDraftAssistant` 只填入新建表单并保留撤回快照，`planningNotes` 由用户保存时转成主线的待核实记录，不进入文档 schema 顶层，也不修改既有验收状态。
- `PurposeHandoffForm` 通过同一辅助服务起草交接。来源限用户选定的同项目、同主线顶层会话。`purpose-memory.ts` 从公开文本采样并脱敏，为每条引用保留会话、消息、时间和摘要。人工保存时复核新引用，沿用已审阅的来源可脱离本机聊天。`PurposeHandoff.memory` 为可选的当前记忆快照，最新显式快照用于续接，空快照清空当前记忆。模型上下文优先包含结构化记忆和最新交接，来源片段在界面按需展示。

- `src/main/storage/long-term-memory-store.ts` 等是 Eva 运行时长期记忆能力。
- `PROJECT_MEMORY.md` 和本目录是仓库开发记忆，供后续编码 Agent 读取。
- 开发记忆不通过产品 UI 注入，不参与用户对话上下文，不应被运行时记忆 Agent 自动改写。

## Skill 的两种形态

- Skill 目录格式统一：`<global userData>/skills/<name>/SKILL.md` 与 `<workspace>/.eva/skills/<name>/SKILL.md`，项目同名 Skill 遮蔽全局。
- Eva 校验技能根、技能目录和清单的真实路径，拒绝重定向到外部位置的根与越界链接。Pi/Harness 每轮获得 Eva 技能来源规则与实际根路径，显式选择继续通过现有输入框注入，无需注册新的宿主工具。
- 文本 Skill 只有 `name` / `description`，`load_skill` 返回文本与打包文件清单，不产生进程。程序化 Skill 额外在 frontmatter 声明 `run_command`，模型通过 `run_skill_command` 执行其中一条。
- 声明的解析与参数校验是纯函数（`tools/skill-command.ts`），入口文件解析只有一个实现（`services/skill-service.ts` 的 `resolveSkillEntryFile`），执行通道是 `runSkillCommand`。命令、解释器、入口一律来自 `SKILL.md`，工具参数只填声明过的 `{placeholder}`。
- 执行走 `spawn(argv, { shell: false })` 于入口的临时副本上，`cwd` 为 Skill 目录，超时与 `ToolContext.signal` 都会终止子进程。`run_skill_command` 属于 `terminal-command` 审批类别，且在 spawn 前先经 `evaluateSandboxCommand`（Skill 目录仅在该次判定中加入允许集）。
- 详见 `docs/程序化Skill说明.md`；边界约束见 `REGRESSION-GUARDS.md` 的「程序化 Skill 的执行边界」。

## 复杂需求交付

- 普通本地项目聊天可用输入框显式 `/delivery` 命令直接创建交付，也可由模型调用注册的 `complex_delivery` 工具创建、查询或继续交付。Eva、Pi 和 DeepSeek Harness 共享主进程工具分发和同一个交付编排实例。记录依旧保存于用户数据目录 `complex-deliveries/<workspaceId>/<runId>.json`，通过来源聊天关联至界面。
- `/delivery` 在本地项目的斜杠菜单中显示“复杂需求生成”，选择只填入前缀，带文字需求发送后走 typed trusted submit IPC，不经过普通聊天或团队路由。宿主以命令消息 UUID 和来源会话派生交付 ID，幂等保存原请求与创建回执，再按原基线门禁启动。失败重试保留请求标识；后台接受后只清除本次原草稿，新草稿及其他会话不受迟到回复影响。该入口暂只接收正文，附件/图片/引用/技能需用户先移除并整理为正文，不静默丢弃。
- `useAppStore.deliveryNavigation` 仅为 renderer 导航请求，打开右侧流程并定位返回记录；重复打开递增本地 revision 以刷新已经可见的面板，不向聊天伪造模型工具事件，也不把导航写入会话/交付数据。
- `DeliveryDashboard` 在右侧流程页从主进程详情推导基线、五个检查点、验收、集成和合并九个节点。任务队列只消费当前可见任务文档与绑定同一任务版本的进度/结果，修订待办独立扣除旧完成记录；退回上游隐藏历史下游任务。节点选择、筛选、折叠与工作区展开均为 renderer 状态。展开时节点与任务使用双列，便签保留当前及下一任务摘要。
- 流程详情轮询由 `DeliveryWorkflowPanel` 统一负责，在途每 900ms、等待状态每 3 秒串行读取，读取失败保留上次状态并提示、3 秒后重试；切换流程/会话或卸载取消旧轮询结果。最近刷新时刻仅表示真实成功读取的本地时间。执行 `activity` 由主进程在准备副本、基线测试、任务、补丁验证和独立复核边界保存，不作为放行证据或替代原测试/验收门禁。
- 分析、方案、规划和任务阶段通过检查后自动推进。右侧任务便签的“流程”页按当前本地项目聊天展示交付记录、阶段、来源提交、文档与操作；聊天正文不再常驻交付卡片。选择和读取状态只存 renderer，业务决定、测试环境确认、验收及合并继续沿可信 IPC 提交。
- 交付检查点自 0.1.267 起使用共享自动预算，移除原先固定的 16384 token 输出默认值，显式用户预算和模型声明上限继续优先。截断回复不执行工具、不放行。分析至任务的只读角色支持逐字段/条目分块，原子保存公开产物和真实源码引用，以角色、模型、输入、上游及预算绑定恢复；合成后仍经过完整结构、引用和阶段门禁。实现任务及执行复核仍使用有界完整 JSON。OpenAI provider 的流式/非流式请求使用可清理的独立取消信号，避免 SDK 在整轮信号上积累请求监听器。
- `ComplexDeliveryWorkflowService` 为各阶段提供运行互斥、状态推进和双 Agent 检查，并捕获当前连接和模型。两个角色的工具消息独立，检查侧接收需求、决策、已放行的上游及冻结的候选。`DeliverySource` 从登记的 Git 提交读取受限文本，记录真实路径、行号和 blob。新流程在启动前记录 HEAD、未提交文件清单及指纹；存在改动时由用户明确选择只使用提交或建立包含当前代码的隔离快照。后者复用 ImplementationWorktree，原分支、索引和文件不变，只新增受控工作树及分支。取证与执行读取选择的真实提交，集成/合并仍定位原项目目标分支。历史流程保持原提交语义。快照中的已有改动不混入后续交付补丁，合并前需在目标分支纳入这些已有改动。
- 执行恢复以冻结文档、补丁和已批准任务为依据：复核重试复用候选与测试证据；验证重试只在新副本复跑测试并生成新候选；修订由用户选择任务，自动包含后续依赖，保留已有补丁。修订进度记录原候选、任务集合及已完成项，中断后只接回摘要有效的已完成修订。
- `analysis.md` 按候选 ID 单独落盘，摘要在检查前后验证。状态、业务决定、候选元数据和检查结果通过同一运行记录保存。发现可修订问题最多自动修订两轮，需要业务决定则保留候选及决定。关闭面板后继续运行，应用退出后的在途状态可重新发起。
- `solution.md` 绑定放行的分析候选 ID 和 SHA-256。作者必须逐项说明已批准验收编号的实现与验证方式，检查 Agent 独立核对可行性和业务预期。方案阶段发现新业务决定时，答复进入分析，旧方案继续归档，新方案需绑定重新通过的分析。
- `plan.md` 绑定已经放行的方案，并沿该方案核对分析版本。规划包含验证基线、有序里程碑、前置依赖、验收覆盖、验证环境和回退时机，结构化里程碑随候选保存。涉及写库、发消息或外部调用的验证须有隔离配置证据，规划阶段不执行这些动作。
- `tasks.md` 绑定已通过的规划，并逐级验证分析和方案的摘要。结构化任务保留里程碑归属、前置任务、字面路径范围、验收编号及可核对的完成和验证条件。任务定义和检查阶段只读取证。
- 执行以登记提交创建独立 Git 副本。主流程 Agent 只使用当前任务范围内的文件工具，已完成任务按累积补丁恢复。用户指定的 Node 或离线 Maven 测试分别运行在基线和补丁验证副本，输出绑定相应版本。检查 Agent 读取真实补丁及只读文件，核对验收覆盖，放行后开放人工验收。
- 人工验收读取已批准的分析场景和执行证据，将用户确认或退回原因绑定执行候选 ID、执行文档和补丁摘要。实现问题回到隔离执行，业务口径调整回到分析，历史结论保留在该交付记录内。
- 用户主动发起合并前检查。检查固定登记的本地分支及当时提交，在临时副本试应用已验收补丁，复跑执行阶段选定的测试，并记录验收 ID、目标提交、试应用补丁摘要、树对象及测试输出。
- 用户显式确认本地合并后，Eva 重验本轮验收和试应用证据，以目标提交为唯一父提交生成一个本地交付提交。Git 引用事务核对原目标提交，目标已检出时同步更新其干净的工作树和索引。持久化合并意向先于分支更新，用提交可达性恢复因中断未落盘的回执。推送和部署各自发起。

## RMSD 需求到代码流水线

- 0.1.240 将现有项目业务实现作为优先入口，与确定性模块生成分开。`RequirementImplementationService` 从已确认需求或用户明确采用的模拟规格保存完整输入快照；`ImplementationWorktree` 将 Git HEAD 及当前已暂存/未暂存/未忽略的新文件隔离为专用分支基线，原分支和真实暂存区不变。源码变化或业务输入变化创建新任务，原任务保留。
- 实现任务使用普通桌面聊天会话及同一个 `handleDesktopChat`，不增加 Agent 循环或原生工具扩展。`desktop-chat-starter` 用固定消息 ID、在途集合及持久化历史去重启动；已执行任务只打开会话，继续操作由用户发起。会话的 `requirementImplementation` 为宿主管理的关联字段，普通会话更新不能写入。
- 实现会话使用独立工作树的项目权限，不继承原会话的完全磁盘权限或目录授权。差异检查通过临时 Git 索引包含新文件，保存完整补丁及 SHA-256，长预览明确截断，不改变真实索引。执行状态和人工业务验收分开；回复结束仍为待验收。v1 不自动合并/部署，也没有独立业务验收执行器。
- 原生 worker 继续使用环境变量白名单，0.1.240 补齐 Windows 命令解析所需的 ComSpec/PATHEXT/安装目录元数据；Pi 的 shell 环境从该已过滤环境合并，保留宿主沙箱覆盖。它不等于传入主进程完整环境或加载用户 SDK 配置。

- 需求附件完整导入与普通聊天摘录分开：单文件仍限 32 MB，需求正文单次导入限 2,000,000 字符，普通聊天仍使用 24,000/80,000 字符摘录。原文完整存入 source；需求服务按当前模型的可用输入预算决定直接读取或逐段整理/递归汇总，进度包含分段序号及存档字符位置。笔记属于 requirement-analysis/source-reading 中间产物，不作为原文或真实验收证据。
- 长需求读取检查点绑定输入、模型/预算、输出约束和产物摘要；失败时不继续评测，未发布的长需求失败运行可用空 `/requirement` 重试并复用完整检查点。澄清当前决定保留在摘要之外，初次分析、补充复核和模拟预览共用读取入口；首轮及自动续写均以共享多语言 Token 估算检查模型预算。
- `simulate-materials` 沿用同一运行的原文/决定，依次生成材料预览、业务建模草稿、实施规格草稿，分别使用可校验检查点。`materialDraftDocumentIds` 只指向草稿中间产物；旧的仅预览运行可由同一操作继续。正式状态仍保留待补材料，不产生发布回执，真实材料补充复核时清除草稿显示指针。界面区分继续起草与正式验收，材料清单默认折叠。
- 0.1.239 新增 `materialTrial`，将试验执行阶段与正式验收状态分开。已有模拟规格可经 `/spec → /dsl → /coding` 或 `continue-material-trial` 按钮进入规格交接、DSL 语义核对和确定性参考代码；同一运行仍为正式材料待补。试验产物写入 `trial/<输入摘要>/<DSL 摘要>/`，仅允许 reference 生成器，Java 进行隔离 JDK 编译，保留未实现适配说明；不写入 releases/verifiedCoding/正式 codingOutputPath，不覆盖应用源码。补充材料清除试验入口，旧文件保留。

- `RequirementEngineeringService` 编排 `/requirement → /requirement-modeling → /spec → /dsl → /coding`。按会话与需求运行互斥，验证当前工作树。保留运行原始会话归属，进度与待确认卡片跟随同工作树的继续会话。运行清单原子落盘，支持取消等待卡片和重试中断的 Spec、DSL 与代码生成。
- 需求评测区分业务决定、待补材料和需复核。决定按稳定问题键保存最新值及答复来源。补充文本与附件全文通过同会话 `/requirement` 追加到原运行。重新打开已决项或关闭待补项需引用后续入档的材料。资料是否充分及引文是否冲突由语义评测判断。
- 发布回执记录产物文档、上游文档和 SHA-256。变更上游会使下游失效。Spec 同时检查评分与阻塞项并复核最终正文，DSL 通过严格语法、实际编号及语义审查后发布。项目写入通过工作树及路径边界校验。
- 新 Spec 发布绑定第 4 版 `acceptance-contract.json`。最终 Spec 的 `BR` 可执行条件与契约逐项匹配，确认卡显示同一条件，用户确认后按草稿摘要发布。Java 目标使用共用结构检查验证守卫、角色、命令起始状态、工作流初始状态和事件字段，JDK 执行独立验收。第 1 至 3 版契约可读，新 Java 生产需重发 Spec 与 DSL。Spec 与 DSL 按尝试、提示输入、模型、有效输出预算和产物哈希恢复中间阶段。
- `requirement-code-evidence.ts` 在当前工作树中发现并排序候选源码，使用同路径索引作候选提示，引用实读文件的相对路径、行号与 SHA-256。Git 候选遵循忽略规则，非 Git 工作区使用有界文件遍历。
- `domain-dsl.ts` 解析可追溯 DSL，`DeterministicCodingService` 写语义包和生成 IR。自 `/coding` 起模型调用为零。注册表含 `java-reference`、`java-maven`、`java-domain`、`json-schema`、`sql-ddl`。
- `/dsl <生成器 ID>` 可提前选择目标，`/coding <生成器 ID>` 可显式切换，首次无指定时使用 `java-reference`。目标配置存放在 `coding/intermediate/runs/<dslHash>/02-generation-ir/target-model.yaml`。代码输出使用生成契约、Spec、DSL、验收契约和目标配置共同决定的生成键，逐文件校验 SHA-256，拒绝覆盖不同字节。相同目标的上次成功产物提供规则、用例和文件影响基线。
- `java-domain` 生成 Java 17 Maven 领域模块，支持角色、状态迁移、数值或布尔守卫及类型化事件。隔离运行 JDK 编译与生成的验收测试，成功后发布。宿主应用负责认证、事务、持久化和事件分发。详见 `docs/确定性代码生成流程说明.md`。
- `/verify-host` 使用当前需求运行的 `coding/host-target.json`。预检、应用已预览原始补丁字节的正式验收和宿主调用对照使用独立 Git 副本。检查固定提交、暂存树及跟踪文件实际字节。验收通过需要正式 Maven 通过报告以及对照中证明经过宿主业务代码的生成工作流调用。宿主补丁和最近结果保存在 `coding/output/host`。

## 对外接口边界

- 桌面会话权限在执行边界取快照。ConversationLifecycleService 在成功保存有效权限变化后通知桌面宿主：停止旧快照的聊天/子任务/团队/目标与排队执行，清除临时审批并发送 permissions_changed；用户下一次请求采用新权限，不自动重放副作用。标题更新及目录授权顺序变化不触发此流程。
- 工具审批由主进程串行展示并给出实际期限。输入框等待区承载唯一的 ToolApprovalCard，tool_approval_closed 按 ID 关闭；renderer 不裁决超时。单次运行的审批回调记住相同操作的超时/用户拒绝，阻止重复询问。tool-failure 保留原始错误并区分审批、访问、路径和编辑冲突，未知 SDK 错误不伪装已知原因。

- `services/execution-policy.ts` 统一合并 automation 默认值并组合有效沙箱/审批策略；桌面、任务编排、App-Server 与 QQ 均需显式注入。Goal/团队子 runner 继承父任务审批通道，审批请求携带运行 AbortSignal，取消后不能执行工具。
- 本地会话 `full-access` 同时表示全部磁盘与已启用工具免审批。`createLocalExecutionPolicy` 根据可信会话快照覆盖本次审批配置，不改全局设置，切回其他档位恢复全局策略；子任务继承回调。沙箱/规划只读/精确路径/工具启用清单保留，网络与 QQ 不继承该本地覆盖。
- 浏览器点击、选择和按键沿用会话审批。完全访问的当前桌面会话在通过窗口和本地归属检查后免单次卡片；全局审批关闭不会赋予浏览器动作同等权限。浏览器工具和页面权限仍由各自的门禁校验。
- 工具的运行期取消通过 `ToolContext.signal` 贯通到命令服务；终端队列绑定具体 shell 实例，关闭或重建后旧调用不能接管新 shell。
- 桌面运行中，受支持的文件工具可对显式的外部路径发起一次性审批。Eva dispatcher 与 Pi/Harness 的 NativeToolPolicy 共用路径预检，卡片沿用串行审批通道，决定绑定发起会话与窗口。批准只在本次调用和该调用的沙箱路径校验中生效。原生会话状态显示该轮实际引擎名。
- 普通聊天附件的 ZIP 预览在主进程内只读生成，限制目录大小、成员数和解压文本预算。附件预览不授予工具目录访问。RMSD 需要完整正文，遇到 ZIP 时要求解压后重新添加所需文件。

- App-Server 默认只绑 `127.0.0.1`，但可显式配置监听地址进入远程 HTTPS 模式。远程模式必须配置 HTTPS 公网基址、PEM 证书和私钥，并强制 Bearer Token；`AppServerStatus.loopbackOnly` 反映实际绑定范围。
- `publicBaseUrl` 也可在回环监听时填写，用于 Cloudflare Tunnel/反向代理：Eva 仍提供本机 HTTP，状态里的 `rpcUrl`/`acpUrl` 使用外部 `https://`/`wss://` 基址；一旦存在公网基址，ACP 认证强制开启，Eva 不要求本地 TLS 文件。
- App-Server 的 `autoStart` 偏好由 Settings 持久化；开启后主进程在 IPC 注册完成后按同一份配置自动启动，退出时统一调用 `stopAppServer` 关闭 HTTP/WebSocket 与在途 turn。
- `TaskRunStore`、`RuntimeRunStore`、`RuntimeKernelStore`、`LongTermMemoryStore` 与 `MemoryAgentQueueStore` 的 JSON 检查点通过 `src/main/storage/atomic-file.ts` 写入临时文件后重命名，避免桌面进程崩溃留下截断状态文件。
- 同一 http/https server 承载三种传输：`POST /v1/rpc`（Eva 私有方法名 `thread/*`、`turn/*`）、`GET /v1/events`（SSE）、`/acp`（WebSocket 上的 ACP v1 门面）。三者共用 `SseHub` 与同一套 handler，语义门面不新起执行链路。
- ACP 门面在 `src/main/services/app-server/acp/`：`RpcConnection` 负责一帧一个 JSON-RPC 对象的编解码与串行写出，`connection.ts` 负责 `initialize`/`session/new`/`session/prompt`/`session/cancel` 与 `session/update` 翻译。Eva 方法名与协议常量不出现在 ACP 客户端可见的报文里。
- 进展标签 `<eva-progress>` 的剥离发生在 `turn/start` 内部（`TurnProgressProjector`），网络客户端永远拿不到原始标记；同一条汇报在桌面与网络路径上由 `toProgressSummaries` 切成完全一致的分片。
- `tsconfig.node.json` 只包含 `src/main`、`src/preload`、`src/shared`：main 不能 import renderer，被两侧共用的纯函数必须放 `src/shared/`（如 `src/shared/plan-checklist.ts`）。

## 执行引擎边界（2026-10-30）

- `AgentRunner.run()` 统一管理运行的结束记录，实际循环位于 `runInternal()`；`run-journal.ts` 保证成功、失败、中止和消费者关闭路径至多记录一次终态，收尾日志失败不能使已生效的工具操作被重跑。
- 桌面聊天的 `RunParams.runId` 使用调度器 process ID；Goal/Team 的子 runner 保留独立 ID，通过 `parentRunId` 关联。调度队列把持久化 ID 传入执行回调，恢复摘要会包含后代日志。QQ、群聊和内部子任务也接入同一事件存储。
- `tool-runtime-policy.ts` 是主进程工具的观察/操作、只读并发、缓存及工作区失效判据；runner、dispatch、工具协议封装和团队资源判断共同消费。审批授权仍独立由 `execution-policy` / `tool-approval-policy` 和 `agentConfig.tools` 决定，不能从调度策略推导免审批。
- 只读批次最多四个在途操作，按实际完成顺序回传结果，回灌模型时按原请求匹配。观察缓存限 128 项 / 30 秒，只存成功结果；终端与运行状态不缓存。可能修改工作区的操作即使失败也失效文件缓存，未知/MCP/Skill 操作保守处理。
- 普通聊天读取后直接继续带工具的模型循环；Goal 的阶段检查点保留。重复批次在执行前判断，同一运行内的操作调用 ID 可复用结果；不声称提供跨进程的 exactly-once 外部副作用保证。
- `run-working-state.ts` 从当前请求和实际工具结果生成有界工作参考，只在历史工具事务压缩后加入模型请求，不落盘、不改 Purpose/长期记忆/会话 schema，也不代表任务已验收。旧事务证据保留路径/URL 与调用 ID。
- `AgentRunEventStore` 采用串行异步追加，首次写入恢复序号，查询/恢复时读取历史；兼容原 JSONL 和未换行的破损尾记录。存储仍假定单进程拥有写入权，未实现跨进程锁、归档或数据库迁移。
- 已中断任务的自动恢复与失败任务的整轮重试只在存在可核实的只读日志时继续；有操作记录或日志缺失时保留检查点供手动继续，尚未启动的排队任务仍可自动调度。Goal/Team 的步骤在已请求操作后不自动整步重试，Goal 含失败步骤时最终状态必须为失败。

## 可切换原生执行后端（2026-11-03）

- 全局 `executionEngine: { id: 'eva' | 'pi' | 'deepseek-harness', nodePath }` 默认 Eva，通用设置保存，运行边界取快照并传入子任务。原生模式在构建 Eva 提示词/上下文之前分流，不再使用 Eva 的 ContextManager、executeLLMCall 或核心文件/命令执行体。
- Pi core / coding-agent 1.5.0 使用原生提示词构建器、Agent、SessionManager、compaction 和 read/edit/write/ls/平台 shell。Harness 0.2.1-rc.5 / Cordis 4.0.5 使用原生会话投影、tool-fs/fs-local/观察策略、平台 shell/Subprocess、附件、TokenMeter 和 compaction-basic。框架在外部 Node >=22.19.0 中运行，不启动 CLI/TUI 或自动加载用户凭据/插件。
- `native-engine-runner.ts` 只桥接框架生成的模型请求、权限与事件；HTTP 连接/密钥和用量仍在主进程，标准模型块流向原生适配器。原生模式禁用 Eva 的文本工具信封修复；损坏工具 JSON 保留原始字节并交框架反馈参数错误，不能直接终止或执行猜测参数。供应商错误保留诊断，不在另一引擎重放操作。
- `native-tool-policy.ts` 在真实原生 I/O 前检查能力、真实路径、目录/只读授权、精确可写路径、审批和沙箱；命令 argv 经包装后由 SDK 后端执行。Harness 对解析与写入分别重检。精确写入范围不暴露 shell；无项目会话有运行期 cwd，但不会由此新增目录授权。
- Eva 保存会话并提供历史导入、业务参考和经授权的项目根 AGENTS.md；运行时上下文由框架管理。Harness 的旧历史是明确标注的参考，不编造原生 provider stream。原生模型思考可参与框架内部回放，不代表工具证据；密钥留在主进程，不自动写工程记忆。
- 2026-11-26 起按用户要求严格隔离工具：Pi/Harness 只注册自身 SDK 工具，移除全部自动 Eva/MCP/业务扩展及回调执行路径，DSH 目录/搜索通过已启用原生命令完成，Pi 使用原生 ls/命令。失败操作与重复 ID 保护、审批、取消、上层 Goal/Team 和统一日志仍由宿主保留。原生循环不使用 Eva 的缓存/截批/强制回读/完成探针策略；Eva 模式原逻辑不变。历史扩展来源不改写，当前未启用调用单独标记。详见运行时工具边界文档。
- 0.1.242 为当前桌面聊天增加会话级 Harness 浏览器授权。worker 仅注册浏览器定义，调用经单工具 RPC 交给主进程 ToolDispatcher 执行。事件标记 Eva 宿主工具，截图走真实工具事件及支持图片的 SDK 传输。每个窗口拥有独立 Electron 分区，本地开发窗口按协议、主机和端口限制请求。变更权限关闭窗口并中断旧授权运行。工具配置及本地来源变化使 Harness 使用新会话代次。
- 0.1.243 的主窗口右栏通过可信 IPC 同步会话页与矩形，页面 WebContentsView 使用独立分区且无 Eva preload。直接打开地址由桌面宿主导航并记录实际结果，所选 HTTP 来源只给相关会话的运行使用。工具可以读取同一已打开页，隐藏右栏不销毁页面，撤权、关闭或删除会话释放会话窗口。浏览器布局仍由 renderer 持有。
- 0.1.246 普通桌面聊天把网页请求交给当前模型。模型通过已注册的 `browser_control` 选择 `open` 或 `reveal`，沿用运行时分派、审批和审计。主进程仅从近期用户正文提取 URL 作为权限校验依据，匹配完整网址后才可打开新的 HTTP 来源。显现既有页保留原 WebContentsView、表单和登录状态。
- 构建把整个 worker 模块目录及安装依赖闭包放到 asar 外资源，仓库外探测真实读/改/命令/回读。取消先通知框架并有界等待，必要时结束进程树。Node 本身尚未打包；进程按运行重建，原生会话按下述宿主规则续接，不迁移在途状态，不提供跨进程 exactly-once。

## Agent 宿主、会话和展示（2026-11-04）

- Eva 保留视觉画板、模型连接与能力插件；公开执行语义由 SDK 事件及工具展示定义驱动。`NativeAgentEvent` 经 worker、runner、IPC、chat-store 到 `NativeAgentView`，原生文字不经过 Eva 进度摘要或源文本归一化。私有推理不进入这条公开事件链。
- 模型传输异步推进，不阻塞 SDK 事件接收；供应商流结束前即可显示原生文字。终态等待模型用量/耗时完成。Pi 使用实际 Agent 消息/工具更新，Harness 使用助手帧与 `session/event(session,event)`；工具反馈来自最终 `tools/result`，展示调用 SDK `presentCall/presentResult`。
- `native-session.ts` 在用户数据目录以会话、工作目录、引擎和代次隔离状态。Pi 使用 SessionManager 文件，Harness 使用 JSONL、持久附件、检查点及 `agents.resume`。宿主保存输入游标，首次正式模型请求通过 SDK 检查点才提交；跨引擎间隙仅导入新增参考，历史改写/删除使原生状态失效。
- 原生游标的 toolProfile=runtime-only-v1 标明独立工具配置。旧混合工具代次不直接续接，新建代次并导入本次传入的全部对话参考；旧文件不删除，不自动执行旧操作，后续同配置正常续接。
- Harness 可用能力对应原生 todo/goal/goal-round-driver/tool-goal，替换同名宿主计划/目标入口；llm-retry 恢复 SDK 判定可重试的模型请求。默认并发由 SDK 决定。原生请求上限默认 1000，输出预算自 0.1.267 起遵循模型能力或用户明确设置，显式内部子任务预算保留；未修改的 Eva 内置角色不注入原生模式，过程显示不关闭模型慢思考。
- `native-agent-transcript.ts` 无损合并相邻公开增量，按独立消息/工具命名空间保留顺序及重复 ID 的尝试。任务区显示当前原生 Goal/待办/恢复状态，旧 Eva 扩展记录另行标识。最终答复与限高过程区域分离，前端展开/滚动仍是布局状态。
- Harness 在步骤切换时提示模型调用原生 `todo_write`。既有未完成清单持续两步未更新时，在下一次常规模型请求附带核对提示，清单较短时附上最近的 SDK 快照，供上下文压缩后对照。聊天与任务区从相同的 `todo`、`step_end`、`turn_start` 公开事件判断快照是否过期。
- Windows `windows-fs-compat.mjs` 在 SDK 文件发布接口中仅对确认原文件及暂存身份未变的 1175 做有界原子发布重试；保留 ReplaceFileW 零标志和 SDK DACL/暂存/版本逻辑，不对 1176/1177 或整个工具动作重试。固定 SDK 接口升级需复核。还原范围及验证见 2026-11-04 两份宿主文档。

## 统一对话阅读层（2026-11-04）

- `MessageBubble` 为聊天正文、公开汇报和原生旁白启用 `MarkdownMessageContent.readingStandard`；聊天的流式和静态统一使用 Streamdown，避免完成时切换解析器。`lib/ink-reveal.ts` 为每块提供独立缓存身份与字素时间线，新包保留未完成的 500ms 透明渐显/短暂柔光，已稳定文字不重播；历史静态，reduced-motion 禁用动画。`stream-reveal-queue` 按会话做 16ms 批处理及事件顺序保护，不再逐字排空。`styles/conversation-reading.css` 统一层级、间距和主题，保留字体与字号；文档预览及原有偏好独立。规范见 `docs/CONVERSATION-READING.md`。
- `lib/execution-activity.ts` 仅将相邻工具分组。`ConversationActivity` 按原顺序直接放置各组与公开说明，不拥有额外的总记录开关或跨位置隐藏逻辑；每组唯一的工具/命令调用入口由 `ToolActivityList`/`ExecutionDetails` 默认折叠、原位置展开，保留限高滚动与用户上滑优先。公开说明与生成图片持续可见。原生聊天过滤 session 接入/续接提示，任务侧栏沿用原始诊断。Eva 汇报/工具按已有时间戳合并，同刻汇报优先。所有事件和原始反馈不变；聊天不显示用量/耗时，原始统计仍保存。已完成回复下方使用常显、带无障碍名称的小图标操作，布局状态仅属 DOM/renderer。
- 前端不生成语义摘要，不修改引擎、提示词、原始结果或来源。数量来自已有工具条目，仅表示调用、报错与停止后的未确认项，不作任务完成判据。
- MessageBubble 的 Streamdown/ReactMarkdown 共用 GFM singleTilde=false，保留范围文字的字面波浪线与明确的双波浪线删除语义；Streamdown 的其他默认插件继续保留，不通过替换源文或全局取消删除线修正解析。

- 柔和字形：`styles/typography.css` 仅映射本地 HarmonyOS Regular/Medium，不请求网络或安装字体；全局 UI 保留本地字体映射；聊天默认字体独立采用平台无衬线，与参考 New API 的字体轴一致。`lib/reading-typography.ts` 提供实际 px 字级，OutputFormatPanel 标签与 Markdown 阅读层共享，应用根字号仍为 14px。阅读正文 400、标题/强调 500，关闭合成字重；主题墨色由阅读作用域拥有，旧原生深色规则排除它。字体缺失时由平台无衬线回退，字体文件未打包。

- 实际画布：App 外壳是唯一背景所有者，浅色使用 `--conversation-canvas`，深色/星空保留外壳主题；workspace、ChatPanel、桌面右栏及展开工作区透明，避免渐变重启、近白色遮盖与半透明主题多层叠色。紧凑便签/输入框保留表面，窄屏模态抽屉保留可读底色。未标语言代码通过 MarkdownBlockCodeContext 区分块级/行内。真实 App 与独立预览共用 reading-content.ts，并在右栏打开/关闭、缩放及展开时验证实际样式与边界像素。
- 浅色材质：`--conversation-canvas` 由宽幅淡紫/冰蓝径向光色场与珠光线性底色组成，仍仅由 App 外壳绘制；reading-runner 在真实桌面布局取样阅读边缘与右栏空白的亮度/色差，防止画布连续却被摊平成灰蓝底。字体、数据和其他主题背景独立于此配色。
- 版本：按用户要求每批更新同步递增 package/lockfile 根包与 APP_VERSION，application-version.test.ts 维护一致性；该轮视觉更新为 0.1.209。用户已确认当时视觉效果并明确恢复该版本的 Windows 打包；仅分发同一已验收版本时不额外递增版本号。

## 参考回复样式与显式 Provider 思考（2026-11-25）

- MessageBubble 拥有统一灰色加载行及无头像的回复列。聊天默认使用平台无衬线，字号仍由 reading-typography 的实际 px 档位提供。用户消息保留 Eva 原有透光渐变气泡及字体，不受助手阅读层覆盖；思考侧线、代码/表格/行内代码由 conversation-reading 作用域统一，基础 App 画布不变。
- AgentRunner 只为 API 实际返回的 reasoningContent 标记 provider-response，展示不修改请求思考档位。原生传输通过 host-only provider-reasoning 队列项旁路转发相同响应字段，排除 compaction，不改变 SDK 公开事件或读取其内部推理。IPC 和 ChatMessage.reasoningSource 保留出处；旧的无来源内容保持隐藏。
- ReasoningPanel 独立于工具时间线，生成时展开、正文开始后延迟收起一次。展开、代码折叠及内部跟随只属于 renderer；没有真实计时依据时不显示思考耗时。
- 未选思考档位时不再因旧过程显示开关显式关闭模型思考；默认由供应商决定，显式 none/default/其他档位继续覆盖。OpenAI 兼容流接受字符串 reasoning_content 或 reasoning，忽略不透明对象；来源仍只标记真实 API 响应。

- 需求模拟通过既有 typed submit 的 simulate-materials action 完成，保存带来源边界的材料/规格草稿引用；正式状态与发布仍由真实材料评测控制。聊天卡可直接模拟或在已放行后连续执行建模/规格、DSL/代码，仍遵守 Spec 关键规则确认。

- Harness 使用 inject 导入不唤醒的历史参考，followup 提交当前请求，由 SDK 建立系统首节点。native-session 游标的 harnessImportVersion=2 隔离早期直接 append 生成的日志，旧文件保留；Pi 游标与原生回放不变。

## 阅读材质更新（2026-11-26）

- conversation-reading 默认字体为内置 Noto Sans SC Variable 的 Unicode 子集，450 正文/600 标题与强调；Vite 将 woff2 随 renderer 输出，安装资源提供 OFL 许可，应用运行时不下载字体。原有平台字体与 400/500 约定由本条取代，其他 UI/用户气泡和显式字体偏好不变。
- 按用户最新反馈，表格/代码改为透明玻璃：浅色/深色底填充 alpha 为 .18/.035，共用白色反光、细高光与 14px backdrop blur；不再用灰色盖板或强立体投影。正文保留石墨灰/柔银灰。App 唯一画布沿原紫蓝方向提亮并增加中央白光，布局交互和源文本保持独立。

- 复杂交付的 `liveActivity` 来自主进程活动句柄，只公开当前角色、实际模型请求次数、真实引用/已保存分块数量和最近八条请求/工具/校验事件；不写交付 JSON，角色结束或中断即清除。renderer 区分成功读取时刻与请求已等待时长，等待基线、业务决定、测试配置及验收合并时在仪表盘顶部解释具体待办。


## 复杂交付的统一管理、材料与历史（0.1.265）

- 复杂交付以 `delivery` 类型进入共享 Agent OS 队列与运行注册表，使用工作区资源键、单次入队执行和手动检查点恢复，不自动重放阶段。排队等待不消耗模型/验证执行时限；取消在入队前、排队中和运行中均生效，队列的终态镜像落盘后才衔接后续阶段。会话权限变更、来源删除及应用退出都停止对应交付；关闭流程页仍继续运行。验收、集成和本地合并沿同一生命周期，真实已发布的本地合并不能被迟到取消伪装成回滚。
- `/delivery` 在主进程完整解析文档正文，保存文档、可信会话引用、所选技能参考和图片的不可变材料快照与摘要。文本材料上限沿用完整需求导入的 2,000,000 字符；常规小材料直接交给角色，长材料用有界只读窗口读取。分析作者必须覆盖所有文本材料，超上下文时停止，不以开头摘录替代全文。图片必须由当前模型真实支持；技能参考不增加工具或权限。文档中的嵌入指令仍为数据。输入摘要绑定候选与分块恢复，原始文件后续变化不进入既有快照。
- `DeliveryHistoryStore` 为每次阶段尝试和验收/集成/合并操作保存原子头部与只追加的公开事件日志。记录角色、模型连接、真实工具边界、分块数量、错误及复核摘要，不记录模型私有推理、原始响应或工具参数。完成后清理运行句柄；重启后未结束头部只展示为中断。历史按游标读取，部分尾记录显式提示；右栏历史与实时八条活动窗口分开。
- 团队计划在新建及恢复时校验任务 ID 和依赖图。新规划的错误只允许规划角色修正一次，未经校验不分派工作；恢复计划不自动丢弃旧完成记录或猜测缺失依赖。

## 模型等待与聊天恢复（0.1.266）

- `providers/request-lifecycle.ts` 为 OpenAI/DeepSeek、Anthropic 和 OpenCode Responses 提供请求独立的取消与时限。首个有效流事件 180 秒、有效流事件间隔 120 秒、非流式完整请求 300 秒，包含该请求的重试等待；空头部、角色声明和保活不重置进展时钟。即使 SDK/迭代器不响应取消，宿主等待也会结束，并保留原始失败原因。
- SDK 自身重试设为零。Eva 适配器最多重试两次，Harness 请求由其原生模型恢复独占、同样最多两次；退避等待可取消，流中途错误不会由适配器重开。HTTP 408/5xx 保持可识别的超时/临时服务故障。模型输出、推理档位、工具权限和原生动作均不因这些恢复策略改变。
- 请求等待、接收、退避和完成通过宿主状态事件传给 renderer；原生 worker 不能伪造该旁路，状态不进入模型消息、SDK 响应或持久化聊天。0.1.271 按用户要求移除 ChatPanel 输入框上方的 ChatRunStatus 状态条（模型接收、等待秒数、重试倒计时、工具等待）；执行信息沿工具记录和工作区展示。宿主状态仍用于生命周期，不模拟命令输出、进度百分比或进程心跳。
- 错误区提供脱敏诊断、复制和模型连接入口。普通本地聊天的“保留结果并继续”只在失败结果已保存且会话状态为 failed 后开放；提交一条核对既有结果后继续的指令，保留用户的新草稿，不重发原请求。未保存消息继续使用已有的草稿恢复流程；复杂流程、子会话与其他模式沿原有专用恢复入口。


## 自动输出预算（0.1.267）

- 用户明确要求移除固定单次输出额度。`resolveModelOutputBudget` 不再为自动模式生成 4096/8192/16384 token 输出上限，也不以原生上下文四分之一限制输出。模型的显式用户预算优先于原生引擎的显式预算，其次使用上游声明上限；未知时返回 undefined。上下文安全余量和输入估算继续存在，但估算预留值不能作为输出参数发送。
- Eva、Pi、Harness、需求工程与复杂交付共用该策略。SDK 内部明确的小预算（如压缩）保留；用户最终答复的自动模式不能被 SDK 的模型默认值再次变成 16384。OpenAI 兼容和 Responses 在未知自动模式省略输出字段。Messages 必须提供额度时读取模型元数据并缓存，无法取得时明确提示配置，不猜测固定值。协议依据：[DeepSeek Chat](https://api-docs.deepseek.com/api/create-chat-completion/)、[模型元数据](https://api-docs.deepseek.com/api/list-models/)、[Messages](https://platform.claude.com/docs/en/api/messages/create)。
- 设置页按真实请求策略显示自动/模型服务默认值；清空原生预算保存为自动，支持模型允许的大于旧 131072 UI 限制的明确值。用户模型选择及思考档位不修改。
- 原生达到实际输出上限时保留已返回内容、报告未完成；被截断生成中的工具调用全部不执行，即使某一调用的 JSON 已完整。后续仍由用户发起核对已有结果后的继续，不自动重放动作。
