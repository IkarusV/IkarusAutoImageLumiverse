import type { GalleryEntry } from './settings'

export const GALLERY_KEY = 'ikarus_auto_image_gallery'

interface ChatLike {
  id: string
  character_id?: string | null
  metadata?: Record<string, unknown> | null
}

function asEntries(raw: unknown): GalleryEntry[] {
  if (!Array.isArray(raw)) return []
  const out: GalleryEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const url = typeof row.url === 'string' ? row.url : ''
    if (!url) continue
    out.push({
      id: typeof row.id === 'string' ? row.id : `img_${out.length}_${Date.now().toString(36)}`,
      url,
      prompt: typeof row.prompt === 'string' ? row.prompt : '',
      messageId: typeof row.messageId === 'string' ? row.messageId : '',
      chatId: typeof row.chatId === 'string' ? row.chatId : '',
      charId: typeof row.charId === 'string' ? row.charId : null,
      createdAt: typeof row.createdAt === 'number' ? row.createdAt : Date.now(),
    })
  }
  return out
}

/** Read a chat's gallery out of its metadata (never throws on odd shapes). */
export function readGallery(chat: ChatLike | null): GalleryEntry[] {
  if (!chat?.metadata) return []
  return asEntries((chat.metadata as Record<string, unknown>)[GALLERY_KEY])
}

export function withGallery(chat: ChatLike, entries: GalleryEntry[]): Record<string, unknown> {
  const metadata = { ...(chat.metadata ?? {}) } as Record<string, unknown>
  metadata[GALLERY_KEY] = entries
  return metadata
}

export function addEntry(entries: GalleryEntry[], entry: Omit<GalleryEntry, 'id' | 'createdAt'>): GalleryEntry[] {
  const next: GalleryEntry = {
    ...entry,
    id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  }
  // Newest first, capped so a long chat cannot bloat its metadata forever.
  return [next, ...entries].slice(0, 300)
}

export function removeEntry(entries: GalleryEntry[], id: string): GalleryEntry[] {
  return entries.filter((entry) => entry.id !== id)
}
