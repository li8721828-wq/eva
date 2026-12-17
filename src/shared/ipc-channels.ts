export const IPC = {
  // 会话管理
  CONVERSATION_LIST: 'conversation:list',
  CONVERSATION_CREATE: 'conversation:create',
  CONVERSATION_DELETE: 'conversation:delete',
  CONVERSATION_LOAD: 'conversation:load',
  CONVERSATION_UPDATE: 'conversation:update',
  CONVERSATION_MESSAGE_UPDATE: 'conversation:message-update',
  CONVERSATION_MESSAGES_DELETE_FROM: 'conversation:messages-delete-from',
  CONVERSATION_CONTINUE_FROM_HANDOFF: 'conversation:continue-from-handoff',
  CONVERSATION_CHANGED: 'conversation:changed',

  DESKTOP_BROWSER_OPEN: 'desktop-browser:open',
  DESKTOP_BROWSER_BOUNDS: 'desktop-browser:bounds',
  DESKTOP_BROWSER_ACTION: 'desktop-browser:action',
  DESKTOP_BROWSER_CHANGED: 'desktop-browser:changed',

  // Activity log
  ACTIVITY_LIST: 'activity:list',
  ACTIVITY_STREAM: 'activity:stream',

  // Agent OS runtime kernel (read-only, redacted control-plane state)
  RUNTIME_KERNEL_SNAPSHOT: 'runtime-kernel:snapshot',
  RUNTIME_KERNEL_AUDIT_LIST: 'runtime-kernel:audit-list',
  ACTIVE_PLAN_GET: 'active-plan:get',
  COMPLEX_DELIVERY_LIST: 'complex-delivery:list',
  COMPLEX_DELIVERY_GET: 'complex-delivery:get',
  COMPLEX_DELIVERY_CREATE: 'complex-delivery:create',
  COMPLEX_DELIVERY_SUBMIT: 'complex-delivery:submit',
  COMPLEX_DELIVERY_HISTORY: 'complex-delivery:history',
  COMPLEX_DELIVERY_CANCEL: 'complex-delivery:cancel',
  COMPLEX_DELIVERY_ANALYZE: 'complex-delivery:analyze',
  COMPLEX_DELIVERY_ADVANCE: 'complex-delivery:advance',
  COMPLEX_DELIVERY_STOP_ANALYSIS: 'complex-delivery:stop-analysis',
  COMPLEX_DELIVERY_DESIGN_SOLUTION: 'complex-delivery:design-solution',
  COMPLEX_DELIVERY_STOP_SOLUTION: 'complex-delivery:stop-solution',
  COMPLEX_DELIVERY_PLAN: 'complex-delivery:plan',
  COMPLEX_DELIVERY_STOP_PLAN: 'complex-delivery:stop-plan',
  COMPLEX_DELIVERY_DEFINE_TASKS: 'complex-delivery:define-tasks',
  COMPLEX_DELIVERY_STOP_TASKS: 'complex-delivery:stop-tasks',
  COMPLEX_DELIVERY_EXECUTE: 'complex-delivery:execute',
  COMPLEX_DELIVERY_STOP_EXECUTION: 'complex-delivery:stop-execution',
  COMPLEX_DELIVERY_ACCEPTANCE: 'complex-delivery:acceptance',
  COMPLEX_DELIVERY_CHECK_INTEGRATION: 'complex-delivery:check-integration',
  COMPLEX_DELIVERY_MERGE: 'complex-delivery:merge',
  PURPOSE_LIST: 'purpose:list',
  PURPOSE_DRAFT_GENERATE: 'purpose:draft-generate',
  PURPOSE_HANDOFF_DRAFT_GENERATE: 'purpose:handoff-draft-generate',
  PURPOSE_DRAFT_CANCEL: 'purpose:draft-cancel',
  PURPOSE_CREATE: 'purpose:create',
  PURPOSE_UPDATE: 'purpose:update',
  PURPOSE_NOTE: 'purpose:note',
  PURPOSE_HANDOFF: 'purpose:handoff',
  PURPOSE_PREFLIGHT: 'purpose:preflight',
  PURPOSE_CONTINUE: 'purpose:continue',
  PURPOSE_ATTACH: 'purpose:attach',

  // Runtime evolution proposals (proposal-only; never execute a change)
  RUNTIME_PROPOSAL_LIST: 'runtime-proposal:list',
  RUNTIME_PROPOSAL_DECIDE: 'runtime-proposal:decide',
  RUNTIME_PROPOSAL_BEGIN_IMPLEMENTATION: 'runtime-proposal:begin-implementation',

  // Workspace management
  WORKSPACE_LIST: 'workspace:list',
  WORKSPACE_CREATE: 'workspace:create',
  WORKSPACE_UPDATE: 'workspace:update',
  WORKSPACE_DELETE: 'workspace:delete',
  PROJECT_INDEX_STATUS: 'project-index:status',
  PROJECT_INDEX_SEARCH: 'project-index:search',
  PROJECT_INDEX_BROWSE: 'project-index:browse',
  PROJECT_INDEX_REFRESH: 'project-index:refresh',

  // Project-scoped engineering history
  PROJECT_KNOWLEDGE_LIST: 'project-knowledge:list',
  PROJECT_KNOWLEDGE_SEARCH: 'project-knowledge:search',
  PROJECT_KNOWLEDGE_UPDATE: 'project-knowledge:update',
  PROJECT_KNOWLEDGE_DELETE: 'project-knowledge:delete',

  // Unified long-term memory
  LONG_TERM_MEMORY_LIST: 'long-term-memory:list',
  LONG_TERM_MEMORY_SEARCH: 'long-term-memory:search',
  LONG_TERM_MEMORY_UPDATE: 'long-term-memory:update',
  LONG_TERM_MEMORY_DELETE: 'long-term-memory:delete',

  // Per-conversation Git worktrees
  GIT_STATUS: 'git:status',
  GIT_SWITCH_BRANCH: 'git:switch-branch',

  // Plugin management
  PLUGIN_LIST: 'plugin:list',
  PLUGIN_MARKETPLACE: 'plugin:marketplace',
  PLUGIN_INSTALL_MARKETPLACE: 'plugin:install-marketplace',
  PLUGIN_IMPORT: 'plugin:import',
  PLUGIN_TOGGLE: 'plugin:toggle',
  PLUGIN_DELETE: 'plugin:delete',
  PLUGIN_UPDATE_SETTINGS: 'plugin:update-settings',
  PLUGIN_SELECT_PATH: 'plugin:select-path',
  PLUGIN_LOCAL_SEARXNG_STATUS: 'plugin:local-searxng-status',
  PLUGIN_LOCAL_SEARXNG_INSTALL: 'plugin:local-searxng-install',
  PLUGIN_LOCAL_SEARXNG_STOP: 'plugin:local-searxng-stop',
  PLUGIN_TEST_CONNECTION: 'plugin:test-connection',

  // Model Context Protocol servers
  MCP_LIST: 'mcp:list',
  MCP_SAVE: 'mcp:save',
  MCP_DELETE: 'mcp:delete',
  MCP_TOGGLE: 'mcp:toggle',
  MCP_RECONNECT: 'mcp:reconnect',

  // File-based skill packs discovered from disk
  SKILL_LIST: 'skill:list',
  SKILL_INVENTORY_FOR_CONVERSATION: 'skill:inventory-for-conversation',
  SKILL_TOGGLE: 'skill:toggle',
  SKILL_RESCAN: 'skill:rescan',
  SKILL_OPEN_FOLDER: 'skill:open-folder',

  // Personal preference learning and context injection
  PREFERENCE_LIST: 'preference:list',
  PREFERENCE_SETTINGS_GET: 'preference:settings-get',
  PREFERENCE_SETTINGS_SAVE: 'preference:settings-save',
  PREFERENCE_DELETE: 'preference:delete',
  PREFERENCE_CLEAR: 'preference:clear',
  PREFERENCE_EXPORT: 'preference:export',
  PREFERENCE_IMPORT: 'preference:import',

  // Requirement engineering workflow
  REQUIREMENT_RUN_LIST: 'requirement:run-list',
  REQUIREMENT_RUN_SUBMIT: 'requirement:submit',
  REQUIREMENT_CLARIFICATION_ANSWER: 'requirement:clarification-answer',
  REQUIREMENT_MODELING_SUBMIT: 'requirement:modeling-submit',
  REQUIREMENT_SPECIFICATION_SUBMIT: 'requirement:specification-submit',
  REQUIREMENT_DSL_SUBMIT: 'requirement:dsl-submit',
  REQUIREMENT_CODING_SUBMIT: 'requirement:coding-submit',
  REQUIREMENT_IMPLEMENT: 'requirement:implement',
  REQUIREMENT_ACCEPTANCE_SAVE: 'requirement:acceptance-save',
  REQUIREMENT_IMPLEMENT_REVIEW: 'requirement:implementation-review',
  REQUIREMENT_HOST_VERIFY: 'requirement:host-verify',
  REQUIREMENT_SPECIFICATION_RESOLUTION: 'requirement:specification-resolution',
  REQUIREMENT_RUN_ABORT: 'requirement:abort',
  REQUIREMENT_DOCUMENT_CONTEXT_MENU: 'requirement:document-context-menu',
  REQUIREMENT_PROGRESS: 'requirement:progress',

  // 聊天（流式）
  CHAT_SEND: 'chat:send',
  CHAT_STREAM: 'chat:stream',
  CHAT_ABORT: 'chat:abort',
  CHAT_GOAL_CONFIRMATION_DECIDE: 'chat:goal-confirmation-decide',
  CHAT_TOOL_APPROVAL_DECIDE: 'chat:tool-approval:decide',
  CHAT_ASK_USER_DECIDE: 'chat:ask-user:decide',

  // Shared multi-agent discussion
  SYMPOSIUM_START: 'symposium:start',
  SYMPOSIUM_CONTINUE: 'symposium:continue',
  SYMPOSIUM_ABORT: 'symposium:abort',
  SYMPOSIUM_STREAM: 'symposium:stream',

  // 智能体管理
  AGENT_LIST: 'agent:list',
  AGENT_GET: 'agent:get',
  AGENT_CREATE: 'agent:create',
  AGENT_UPDATE: 'agent:update',
  AGENT_DELETE: 'agent:delete',
  AGENT_TOKEN_ESTIMATE: 'agent:token-estimate',

  // 任务（Goal/Expert 模式）
  TASK_START: 'task:start',
  TASK_STREAM: 'task:stream',
  TASK_ABORT: 'task:abort',
  TASK_CANCEL: 'task:cancel',
  TASK_STATUS: 'task:status',
  TASK_SNAPSHOT: 'task:snapshot',
  TASK_ARTIFACTS_LIST: 'task:artifacts:list',
  TASK_FEEDBACK_ADD: 'task:feedback:add',
  TASK_CHECKPOINT_RESUME: 'task:checkpoint:resume',
  TASK_GOAL_START: 'task:goal:start',
  TASK_GOAL_STREAM: 'task:goal:stream',
  TASK_GOAL_ABORT: 'task:goal:abort',
  TASK_GOAL_PAUSE: 'task:goal:pause',
  TASK_GOAL_RESUME: 'task:goal:resume',

  // Spec 模板
  SPEC_LIST: 'spec:list',
  SPEC_GET: 'spec:get',

  // 文件系统
  FILE_READ: 'file:read',
  FILE_WRITE: 'file:write',
  FILE_TREE: 'file:tree',
  FILE_SEARCH: 'file:search',
  FILE_SELECT_FOLDER: 'file:select-folder',
  FILE_SELECT_FILES: 'file:select-files',
  FILE_SELECT_ATTACHMENTS: 'file:select-attachments',
  FILE_IMAGE_PREVIEW: 'file:image-preview',
  FILE_SAVE_CLIPBOARD_IMAGE: 'file:save-clipboard-image',
  FILE_CONTEXT_MENU: 'file:context-menu',

  // 终端
  TERMINAL_CREATE: 'terminal:create',
  TERMINAL_WRITE: 'terminal:write',
  TERMINAL_OUTPUT: 'terminal:output',
  TERMINAL_RESIZE: 'terminal:resize',
  TERMINAL_DESTROY: 'terminal:destroy',
  TERMINAL_PANEL_VISIBILITY: 'terminal:panel-visibility',
  MENU_TOGGLE_TERMINAL: 'menu:toggle-terminal',

  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_GET_VERSION: 'window:get-version',

  // 配置
  CONFIG_GET: 'config:get',
  CONFIG_SET: 'config:set',
  CONFIG_SELECT_MODEL: 'config:select-model',
  CONFIG_GET_ALL: 'config:get-all',
  NETWORK_GET_CONFIG: 'network:get-config',
  NETWORK_SAVE_CONFIG: 'network:save-config',
  NETWORK_TEST_CONNECTION: 'network:test-connection',
  PROVIDER_LIST: 'provider:list',
  PROVIDER_CONFIG: 'provider:config',
  PROVIDER_DELETE: 'provider:delete',
  PROVIDER_TEST: 'provider:test',
  PROVIDER_MODELS: 'provider:models',
  PROVIDER_PROBE_CAPABILITIES: 'provider:probe-capabilities',
  MODEL_POOL_LIST: 'model-pool:list',
  MODEL_POOL_SAVE: 'model-pool:save',
  MODEL_POOL_ROUTE: 'model-pool:route',
  COST_USAGE_REPORT: 'cost:usage-report',
  COST_RATE_CARDS_SAVE: 'cost:rate-cards-save',
  COST_RATE_CARDS_REFRESH: 'cost:rate-cards-refresh',

  // QQ remote control
  QQ_REMOTE_GET_CONFIG: 'qq-remote:get-config',
  QQ_REMOTE_SAVE_CONFIG: 'qq-remote:save-config',
  QQ_REMOTE_GET_STATUS: 'qq-remote:get-status',
  QQ_REMOTE_CONNECT: 'qq-remote:connect',
  QQ_REMOTE_DISCONNECT: 'qq-remote:disconnect',

  // App-Server (loopback JSON-RPC + SSE)
  APP_SERVER_GET_STATUS: 'app-server:get-status',
  APP_SERVER_START: 'app-server:start',
  APP_SERVER_STOP: 'app-server:stop',

  // Sandbox (OS-level isolation layer)
  SANDBOX_GET_STATUS: 'sandbox:get-status',
  SANDBOX_SET_LEVEL: 'sandbox:set-level',
} as const
