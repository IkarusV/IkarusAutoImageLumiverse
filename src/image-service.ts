import type { SpindleAPI } from 'lumiverse-spindle-types'
type Job = { chatId: string; prompt: string; negativePrompt?: string; bytes?: boolean }
const policy = { requires: ['image_gen', 'chats'] }
export function imageService(api: SpindleAPI, generate: (uid: string, job: Job) => Promise<string>) {
  const tickets = new Map<string, { uid: string; caller: string }>()
  function announce(uid: string) {
    if (!api.rpcPool?.handle || !api.permissions.has('image_gen') || !api.permissions.has('chats')) return
    api.rpcPool.sync('image.v1', { version: 1, bytes: true, name: 'Ikarus Auto Image' }, policy)
    api.rpcPool.handle(
      'image.v1.ticket',
      async ({ requesterExtensionId }) => {
        const id = await api.uuid.v4()
        tickets.set(id, { uid, caller: requesterExtensionId })
        setTimeout(() => tickets.delete(id), 30000)
        return id
      },
      policy,
    )
  }
  async function start(uid: string, id: string) {
    const ticket = tickets.get(id)
    if (!ticket || ticket.uid !== uid) return
    tickets.delete(id)
    const channel = 'image.v1.result.' + id
    let result: { state: string; imageId?: string; error?: string; parts?: number } = { state: 'running' }
    const parts: string[] = []
    api.rpcPool.handle(
      channel,
      ({ requesterExtensionId }) => {
        if (requesterExtensionId !== ticket.caller) throw Error('Wrong image job owner')
        return result
      },
      policy,
    )
    try {
      const job = await api.rpcPool.read<Job>(ticket.caller + '.image.v1.request.' + id)
      if (
        !job ||
        typeof job.chatId !== 'string' ||
        !job.chatId ||
        typeof job.prompt !== 'string' ||
        !job.prompt.trim() ||
        (job.negativePrompt !== undefined && typeof job.negativePrompt !== 'string')
      )
        throw Error('Invalid image request')
      const imageId = await generate(uid, job)
      if (!imageId) throw Error('No image ID')
      if (job.bytes === true) {
        const bytes = await api.images.readBinary(imageId, uid)
        // Encode independently on three-byte boundaries. Only this job's caller can read them.
        for (let i = 0; i < bytes.length; i += 196608) {
          const part = channel + '.part' + parts.length
          const encoded = Buffer.from(bytes.subarray(i, i + 196608)).toString('base64')
          api.rpcPool.handle(
            part,
            ({ requesterExtensionId }) => {
              if (requesterExtensionId !== ticket.caller) throw Error('Wrong image job owner')
              return encoded
            },
            policy,
          )
          parts.push(part)
        }
      }
      result = { state: 'done', imageId, parts: parts.length }
    } catch (e) {
      api.log.warn('Image service: ' + String(e))
      result = {
        state: 'error',
        error: 'Auto Image failed. Check its selected connection or Direct preset and extension log.',
      }
    } finally {
      setTimeout(() => {
        for (const part of parts) api.rpcPool.unregister(part)
        api.rpcPool.unregister(channel)
      }, 60000)
    }
  }
  return { announce, start }
}
