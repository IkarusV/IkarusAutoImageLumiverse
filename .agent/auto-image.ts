import type { SpindleAPI } from 'lumiverse-spindle-types'
export const AUTO = 'ikarus_auto_image'
const channel = AUTO + '.image.v1'
export async function discover(api: SpindleAPI) {
  try {
    const info = await api.rpcPool.read<{ version: number }>(channel)
    return info?.version === 1
  } catch {
    return false
  }
}
export async function requestAutoImage(
  api: SpindleAPI,
  userId: string,
  frontendSessionId: string | undefined,
  job: { chatId: string; prompt: string; negativePrompt?: string },
) {
  const id = await api.rpcPool.read<string>(channel + '.ticket').catch(() => {
    throw Error('Ikarus Auto Image unavailable. Enable it or choose another image profile.')
  })
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid image ticket')
  const endpoint = 'image.v1.request.' + id
  api.rpcPool.handle(
    endpoint,
    ({ requesterExtensionId }) => {
      if (requesterExtensionId !== AUTO) throw Error('Private image request')
      return job
    },
    { requires: ['image_gen', 'chats'] },
  )
  try {
    api.sendToFrontend({ autoImageTicket: id }, userId, { frontendSessionId })
    const deadline = Date.now() + 30000
    let accepted = false
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, accepted ? 750 : 150))
      let result: { state: string; imageId?: string; error?: string }
      try {
        result = await api.rpcPool.read(channel + '.result.' + id)
      } catch (e) {
        if (!accepted && Date.now() < deadline && /not registered/i.test(String(e))) continue
        throw Error('Auto Image lost contact. Check both extensions and refresh.')
      }
      if (result.state === 'done' && result.imageId) return result.imageId
      if (result.state !== 'running') throw Error(result.error || 'Invalid Auto Image response')
      accepted = true
    }
  } finally {
    api.rpcPool.unregister(endpoint)
  }
}
