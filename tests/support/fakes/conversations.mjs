/** 会话接口替身：只记录调用、发连续 id，不碰网络。 */
export const calls = { create: [], remove: [] }
let nextId = 100

export async function createConversation(input) {
  calls.create.push(input)
  return {
    id: ++nextId,
    title: input.title,
    workspaceId: input.workspaceId,
    modelId: input.modelId
  }
}

export async function deleteConversation(id) {
  calls.remove.push(id)
  return { id }
}

export async function getConversation(id) {
  return { id, modelId: 42, workspaceId: 7 }
}
