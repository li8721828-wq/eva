import { IPC } from '../../shared/ipc-channels'
import type { CreateComplexDeliveryInput, SubmitComplexDeliveryInput, DeliveryAcceptanceInput, DeliveryMergeInput, RunDeliveryAnalysisInput } from '../../shared/types/complex-delivery'
import { getStorage } from '../storage'
import { complexDeliveryScope, ComplexDeliveryWorkflowService } from '../services/complex-delivery-workflow'
import type { ApplicationServices } from '../services/application-services'
import { trustedIpcMain } from './trusted-ipc'

const projectScope = (conversationId: string) => complexDeliveryScope(getStorage(), conversationId)
async function ownedScope(conversationId: string, runId: string) {
  const scope = await projectScope(conversationId)
  const run = await getStorage().complexDeliveries.get(scope.workspaceId, runId)
  if (!run || run.sourceConversationId !== scope.sourceConversationId) throw new Error('This delivery does not belong to the current chat.')
  return scope
}

export function registerComplexDeliveryHandlers(services?: Pick<ApplicationServices, 'storage' | 'providerRegistry' | 'complexDelivery'>): void {
  const workflow = services && (services.complexDelivery ?? new ComplexDeliveryWorkflowService(services))
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_CANCEL, async (_event, conversationId: string, runId: string) => {
    const scope = await ownedScope(conversationId, runId)
    await workflow?.cancelRun(scope.workspaceId, runId)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_HISTORY, async (_event, conversationId: string, runId: string, attemptId?: string, before?: number) => {
    const scope = await ownedScope(conversationId, runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    return workflow.history(scope.workspaceId, runId, attemptId, before)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_LIST, async (_event, conversationId: string) => {
    const scope = await projectScope(conversationId)
    const records = await getStorage().complexDeliveries.list(scope.workspaceId, scope.sourceConversationId)
    return workflow ? records.map(run => ({ ...run, status: workflow.status(scope.workspaceId, run.id, run.status),
      advancing: workflow.isAdvancing(scope.workspaceId, run.id) })) : records
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_GET, async (_event, conversationId: string, runId: string) => {
    const scope = await projectScope(conversationId)
    const run = await getStorage().complexDeliveries.get(scope.workspaceId, runId)
    if (!run || run.sourceConversationId !== scope.sourceConversationId) return null
    return workflow ? workflow.detail(scope.workspaceId, runId) : getStorage().complexDeliveries.get(scope.workspaceId, runId)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_CREATE, async (_event, conversationId: string, input: CreateComplexDeliveryInput) => {
    const scope = await projectScope(conversationId)
    return getStorage().complexDeliveries.create(scope, input)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_SUBMIT, async (_event, conversationId: string, input: SubmitComplexDeliveryInput) => {
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    return workflow.submit(conversationId, input)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_ANALYZE, async (_event, conversationId: string, input: RunDeliveryAnalysisInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.start(scope.workspaceId, input)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_ADVANCE, async (_event, conversationId: string, input: RunDeliveryAnalysisInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    const run = await getStorage().complexDeliveries.get(scope.workspaceId, input.runId)
    if (run?.sourceConversationId !== scope.sourceConversationId) throw new Error('This delivery does not belong to the current chat.')
    await workflow.advance(scope.workspaceId, input)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_STOP_ANALYSIS, async (_event, conversationId: string, runId: string) => {
    const scope = await ownedScope(conversationId, runId)
    workflow?.cancel(scope.workspaceId, runId)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_DESIGN_SOLUTION, async (_event, conversationId: string, input: RunDeliveryAnalysisInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.start(scope.workspaceId, input, 'solution')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_STOP_SOLUTION, async (_event, conversationId: string, runId: string) => {
    const scope = await ownedScope(conversationId, runId)
    workflow?.cancel(scope.workspaceId, runId, 'solution')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_PLAN, async (_event, conversationId: string, input: RunDeliveryAnalysisInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.start(scope.workspaceId, input, 'plan')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_STOP_PLAN, async (_event, conversationId: string, runId: string) => {
    const scope = await ownedScope(conversationId, runId)
    workflow?.cancel(scope.workspaceId, runId, 'plan')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_DEFINE_TASKS, async (_event, conversationId: string, input: RunDeliveryAnalysisInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.start(scope.workspaceId, input, 'tasks')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_STOP_TASKS, async (_event, conversationId: string, runId: string) => {
    const scope = await ownedScope(conversationId, runId)
    workflow?.cancel(scope.workspaceId, runId, 'tasks')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_EXECUTE, async (_event, conversationId: string, input: RunDeliveryAnalysisInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.start(scope.workspaceId, input, 'execution')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_STOP_EXECUTION, async (_event, conversationId: string, runId: string) => {
    const scope = await ownedScope(conversationId, runId)
    workflow?.cancel(scope.workspaceId, runId, 'execution')
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_ACCEPTANCE, async (_event, conversationId: string, input: DeliveryAcceptanceInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.submitAcceptance(scope.workspaceId, input)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_CHECK_INTEGRATION, async (_event, conversationId: string, runId: string, acceptanceId: string) => {
    const scope = await ownedScope(conversationId, runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    await workflow.checkIntegration(scope.workspaceId, runId, acceptanceId)
  })
  trustedIpcMain.handle(IPC.COMPLEX_DELIVERY_MERGE, async (_event, conversationId: string, input: DeliveryMergeInput) => {
    const scope = await ownedScope(conversationId, input.runId)
    if (!workflow) throw new Error('The delivery workflow service is unavailable.')
    return workflow.merge(scope.workspaceId, input)
  })
}
