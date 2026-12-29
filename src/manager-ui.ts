/**
 * AutoImage management UI — ported from IkarusAutoImage §702-1235 and §3216.
 *
 * Three modals, matching the originals:
 *  - Global Replacements Manager: folder/category sidebar, search, per-rule
 *    folder select + enable/edit/delete, bulk JSON import
 *  - Independent Character Library: folders of a reusable cast, import a whole
 *    folder into the *current card* as local rules, overwrite a folder from the
 *    current card, add/remove characters
 *  - AI Character Replacement Editor: prompt + safety flags, preview diff, apply
 */

import type { Replacement, Filter, MatchMode } from './prompt-engine'
import type { AiEditorPreset } from './settings'
import {
  AI_EDITOR_MODES,
  aiEditorCharacterRules,
  aiEditorMode,
  aiEditorVisibleRule,
  applyMacroPrompt,
  buildAiEditorPlan,
  buildAiEditorPlanFromMacro,
  buildMacroList,
  buildAiEditorUserPrompt,
  MACRO_SYSTEM_PROMPT,
  parseAiEditorFlags,
  stripAiEditorFlags,
  aiEditorAssignFields,
  aiEditorSystemPrompt,
  type AiEditorMode,
  type PlanItem,
  type ReplacementLike,
} from './ai-editor'

export interface CharacterBundleEntry {
  id: string
  name: string
  trigger: string
  matchMode?: string
  triggerGroups?: Array<{ trigger: string; matchMode: string }>
  replacement?: string
  caption?: string
  krea2?: string
  shortTag?: string
  replaceMode?: string
  priority?: number
  parentId?: string | null
  enabled?: boolean
}

export interface LibraryFolder {
  id: string
  name: string
  createdAt: string
  prefix: string
  prompt: string[] | null
  replacements: CharacterBundleEntry[]
  filters: Array<Record<string, unknown>>
}

export interface ManagerDeps {
  getReplacements: () => Replacement[]
  getFilters: () => Filter[]
  getFolders: () => string[]
  getCategories: () => string[]
  getFolderCategories: () => Record<string, string>
  getCharId: () => string | null
  getCharName: () => string | null
  getLibraries: () => LibraryFolder[]
  getCharPrefix: () => string
  getCharPrompts: () => string[] | null
  savePatch: (patch: Record<string, unknown>) => void
  showModal: (options: { title: string; width?: number; maxHeight?: number }) => {
    root: HTMLElement
    dismiss: () => void
    onDismiss?: (cb: () => void) => void
  }
  toast: (kind: 'success' | 'warning' | 'error', message: string) => void
  newId: () => string
  /**
   * The AI editor's direct model call: a plain API request with only the task
   * messages (no roleplay context). Returns the combined text and every
   * assistant turn of a multi-turn pass.
   */
  askModel: (messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>) => Promise<{ text: string; turns: string[] }>
  /** The user's text connection profiles, for the editor's model picker. */
  getConnections: () => Array<{ id: string; name: string; provider: string; model: string; models: string[] }>
  /** Current AI editor settings (connection, model, presets, active preset). */
  getAiEditor: () => import('./settings').AiEditorSettings
  /** Persist a patch on the `aiEditor` settings block. */
  saveAiEditor: (patch: Partial<import('./settings').AiEditorSettings>) => void
  addStyle: (css: string) => () => void
  /** Re-render notification: fires after any settings change. */
  onSettingsChanged: (listener: () => void) => () => void
}

const CSS = `
.iam-root { display: flex; flex-direction: column; gap: 10px; padding: 10px; color: var(--lumiverse-text); font-size: 13px; }
.iam-body { display: grid; grid-template-columns: 190px minmax(0, 1fr); gap: 10px; min-height: 380px; }
.iam-side { display: flex; flex-direction: column; gap: 6px; border-right: 1px solid var(--lumiverse-border); padding-right: 8px; overflow-y: auto; }
.iam-main { display: flex; flex-direction: column; gap: 8px; min-width: 0; overflow-y: auto; }
.iam-label { font-size: 10px; letter-spacing: .08em; font-weight: 700; color: var(--lumiverse-text-muted); padding: 6px 2px 2px; }
.iam-item { display: flex; align-items: center; gap: 6px; padding: 5px 7px; border-radius: var(--lumiverse-radius); cursor: pointer; border: 1px solid transparent; }
.iam-item:hover { background: var(--lumiverse-fill); }
.iam-item.active { border-color: var(--lumiverse-primary); color: var(--lumiverse-primary); }
.iam-item > span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.iam-item small { font-size: 10px; color: var(--lumiverse-text-muted); }
.iam-card { display: flex; flex-direction: column; gap: 5px; padding: 8px; border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius); background: var(--lumiverse-fill-subtle); }
.iam-card.disabled { opacity: .55; }
.iam-card-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.iam-card-name { flex: 1; font-weight: 600; min-width: 90px; }
.iam-meta { font-size: 11px; color: var(--lumiverse-text-muted); }
.iam-input, .iam-select, .iam-area {
  padding: 5px 8px; color: var(--lumiverse-text); background: var(--lumiverse-fill);
  border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius);
  font-family: inherit; font-size: 12px; min-width: 0;
}
.iam-area { min-height: 90px; resize: vertical; font-family: var(--lumiverse-font-mono); }
.iam-btn { padding: 4px 9px; cursor: pointer; color: var(--lumiverse-text); background: var(--lumiverse-fill); border: 1px solid var(--lumiverse-border); border-radius: var(--lumiverse-radius); font-size: 12px; }
.iam-btn:hover { background: var(--lumiverse-bg-elevated); }
.iam-btn.primary { color: var(--lumiverse-primary); border-color: var(--lumiverse-primary); }
.iam-btn.danger { color: var(--lumiverse-danger); border-color: var(--lumiverse-danger); }
.iam-btn:disabled { opacity: .45; cursor: default; }
.iam-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.iam-hint { font-size: 11px; color: var(--lumiverse-text-muted); line-height: 1.4; }
.iam-ok { color: var(--lumiverse-success); }
.iam-err { color: var(--lumiverse-danger); }
.iam-plan { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow-y: auto; }
.iam-plan-row { padding: 6px 8px; border-left: 3px solid var(--lumiverse-border); background: var(--lumiverse-fill-subtle); font-size: 12px; }
.iam-plan-row.create { border-left-color: var(--lumiverse-success); }
.iam-plan-row.update { border-left-color: var(--lumiverse-warning); }
.iam-plan-row.remove { border-left-color: var(--lumiverse-danger); }
`

export function createManager(deps: ManagerDeps): {
  openGlobal: () => void
  openLibrary: () => void
  openAiEditor: () => void
  /** Re-render any open modal from current settings. */
  refresh: () => void
  destroy: () => void
} {
  const removeStyle = deps.addStyle(CSS)

  /**
   * Open modals register their repaint functions here. Without this a modal kept
   * its original DOM forever, which is why a new folder only appeared after
   * closing and reopening the window.
   */
  const painters = new Set<() => void>()

  function registerPainter(paint: () => void): () => void {
    painters.add(paint)
    return () => {
      painters.delete(paint)
    }
  }

  const offSettings = deps.onSettingsChanged(() => {
    for (const paint of [...painters]) {
      try {
        paint()
      } catch {
        /* one modal must not break the others */
      }
    }
  })

  /** Scope spellings differ between the original ('char') and this port. */
  const isLocal = (rule: unknown): boolean => {
    const scope = String((rule as { scope?: string }).scope ?? '')
    return scope === 'char' || scope === 'character'
  }

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  const button = (label: string, onClick: () => void, cls = 'iam-btn') => {
    const node = el('button', cls, label)
    node.addEventListener('click', onClick)
    return node
  }

  // ---------------------------------------------------------------- global --

  function openGlobal(): void {
    const modal = deps.showModal({ title: '📁 Global Replacements Manager', width: 880, maxHeight: 640 })
    const root = el('div', 'iam-root')
    // Explicit close: the host chrome may not offer one, and a modal with no
    // visible way out reads as broken.
    const closeBar = el('div', 'iam-row')
    closeBar.style.justifyContent = 'flex-end'
    closeBar.appendChild(button('✕ Close', () => modal.dismiss(), 'iam-btn danger'))
    root.appendChild(closeBar)
    const body = el('div', 'iam-body')
    const side = el('div', 'iam-side')
    const main = el('div', 'iam-main')
    body.append(side, main)
    root.appendChild(body)
    modal.root.appendChild(root)

    let activeFolder: string | null = null
    let query = ''
    /** Which rule type the main pane lists. */
    let managerKind: 'replacements' | 'filters' = 'replacements'

    function renderSide(): void {
      side.textContent = ''

      const library = el('div', 'iam-item')
      library.append(el('span', undefined, 'Character Library'), el('small', undefined, 'reusable casts'))
      library.addEventListener('click', () => {
        modal.dismiss()
        openLibrary()
      })
      side.appendChild(library)
      side.appendChild(el('div', 'iam-label', 'GLOBAL REPLACEMENTS'))

      const all = el('div', `iam-item${activeFolder === null ? ' active' : ''}`, 'All')
      all.addEventListener('click', () => {
        activeFolder = null
        renderSide()
        renderCards()
      })
      side.appendChild(all)

      const unfiled = el('div', `iam-item${activeFolder === '' ? ' active' : ''}`, '📄 Unfiled')
      unfiled.addEventListener('click', () => {
        activeFolder = ''
        renderSide()
        renderCards()
      })
      side.appendChild(unfiled)

      // Categories with their folders.
      const folders = deps.getFolders()
      const categories = deps.getCategories()
      const folderCategories = deps.getFolderCategories()

      for (const category of categories) {
        const header = el('div', 'iam-label', `📚 ${category}`)
        side.appendChild(header)
        for (const folder of folders.filter((entry) => folderCategories[entry] === category)) {
          const node = el('div', `iam-item${activeFolder === folder ? ' active' : ''}`)
          node.append(el('span', undefined, `📁 ${folder}`))
          const del = button('✕', () => {
            deps.savePatch({ repFolders: deps.getFolders().filter((entry) => entry !== folder) })
            renderSide()
            renderCards()
          }, 'iam-btn danger')
          node.appendChild(del)
          node.addEventListener('click', () => {
            activeFolder = folder
            renderSide()
            renderCards()
          })
          side.appendChild(node)
        }
      }

      const uncategorised = folders.filter(
        (folder) => !folderCategories[folder] || !categories.includes(folderCategories[folder]),
      )
      if (uncategorised.length) {
        side.appendChild(el('div', 'iam-label', '📌 Uncategorized'))
        for (const folder of uncategorised) {
          const node = el('div', `iam-item${activeFolder === folder ? ' active' : ''}`)
          node.append(el('span', undefined, `📁 ${folder}`))
          const del = button('✕', () => {
            deps.savePatch({ repFolders: deps.getFolders().filter((entry) => entry !== folder) })
            renderSide()
            renderCards()
          }, 'iam-btn danger')
          node.appendChild(del)
          node.addEventListener('click', () => {
            activeFolder = folder
            renderSide()
            renderCards()
          })
          side.appendChild(node)
        }
      }

      // New folder / category inputs.
      const folderInput = el('input', 'iam-input') as HTMLInputElement
      folderInput.placeholder = 'New folder…'
      const addFolder = button('+', () => {
        const name = folderInput.value.trim()
        if (!name) return
        if (deps.getFolders().includes(name)) {
          deps.toast('warning', 'Folder already exists')
          return
        }
        deps.savePatch({ repFolders: [...deps.getFolders(), name] })
        folderInput.value = ''
        renderSide()
      })
      side.append(folderInput, addFolder)

      const catInput = el('input', 'iam-input') as HTMLInputElement
      catInput.placeholder = 'New category…'
      const addCat = button('+', () => {
        const name = catInput.value.trim()
        if (!name) return
        if (deps.getCategories().includes(name)) {
          deps.toast('warning', 'Category already exists')
          return
        }
        deps.savePatch({ repCategories: [...deps.getCategories(), name] })
        catInput.value = ''
        renderSide()
      })
      side.append(catInput, addCat)
    }

    function renderCards(): void {
      main.textContent = ''

      // Kind switch: replacements or filters. Both are global scopes here.
      const kinds = el('div', 'iam-row')
      for (const kind of ['replacements', 'filters'] as const) {
        const label = kind === 'replacements' ? 'Replacements' : 'Filters'
        const count = kind === 'replacements'
          ? deps.getReplacements().filter((r) => String(r.scope) === 'global').length
          : deps.getFilters().filter((f) => String(f.scope) === 'global').length
        const tab = button(`${label} (${count})`, () => {
          managerKind = kind
          renderCards()
        }, managerKind === kind ? 'iam-btn primary' : 'iam-btn')
        kinds.appendChild(tab)
      }
      main.appendChild(kinds)

      const toolbar = el('div', 'iam-row')
      const search = el('input', 'iam-input') as HTMLInputElement
      search.placeholder = 'Search by name or trigger…'
      search.value = query
      search.style.flex = '1'
      search.addEventListener('input', () => {
        query = search.value
        renderCards()
        const again = main.querySelector('input') as HTMLInputElement | null
        again?.focus()
      })
      toolbar.append(
        search,
        button('Add new', () => (managerKind === 'filters' ? addFilter() : addRule()), 'iam-btn primary'),
      )
      if (managerKind === 'replacements') {
        toolbar.appendChild(button('Bulk import JSON', () => bulkImport()))
      }
      main.appendChild(toolbar)

      if (managerKind === 'filters') {
        renderFilterCards()
        return
      }

      const folders = deps.getFolders()
      const lower = query.toLowerCase()
      const rules = deps.getReplacements().filter((rule) => {
        if (rule.scope !== 'global' || (rule as unknown as { parentId?: string }).parentId) return false
        if (lower && !(rule.name || '').toLowerCase().includes(lower) && !(rule.trigger || '').toLowerCase().includes(lower)) {
          return false
        }
        if (activeFolder === null) return true
        if (activeFolder === '') return !(rule as unknown as { folder?: string }).folder
        return (rule as unknown as { folder?: string }).folder === activeFolder
      })

      if (rules.length === 0) {
        main.appendChild(el('div', 'iam-hint', 'No replacements found.'))
        return
      }

      for (const rule of rules) {
        const record = rule as unknown as Record<string, unknown>
        const card = el('div', `iam-card${rule.enabled === false ? ' disabled' : ''}`)
        const top = el('div', 'iam-card-top')
        top.appendChild(el('span', 'iam-card-name', rule.name || 'Unnamed'))

        const folderSelect = el('select', 'iam-select') as HTMLSelectElement
        const unfiledOpt = el('option') as HTMLOptionElement
        unfiledOpt.value = ''
        unfiledOpt.textContent = 'Unfiled'
        folderSelect.appendChild(unfiledOpt)
        for (const folder of folders) {
          const opt = el('option') as HTMLOptionElement
          opt.value = folder
          opt.textContent = folder
          folderSelect.appendChild(opt)
        }
        folderSelect.value = String(record.folder ?? '')
        folderSelect.addEventListener('change', () => updateRule(rule.id, { folder: folderSelect.value }))
        top.appendChild(folderSelect)

        top.appendChild(
          button(rule.enabled === false ? '⬜' : '✅', () => {
            updateRule(rule.id, { enabled: rule.enabled === false })
            renderCards()
          }),
        )
        // Move a global rule to the open card (ST's transferItem semantics: the
        // rule keeps its id and data, only its scope changes).
        top.appendChild(button('👤', () => {
          const charId = deps.getCharId()
          if (!charId) {
            deps.toast('warning', 'Open a character first')
            return
          }
          updateRule(rule.id, { scope: 'character', charId })
          renderCards()
          renderSide()
        }))
        top.appendChild(button('➕', () => {
          const child = {
            ...JSON.parse(JSON.stringify(rule)),
            id: deps.newId(),
            name: `${rule.name || 'Rule'} (child)`,
            parentId: rule.id,
            priority: Number(record.priority ?? 0) - 1,
          } as unknown as Replacement
          deps.savePatch({ replacements: [...deps.getReplacements(), child] })
          renderCards()
        }))
        top.appendChild(button('✏️', () => editRule(rule), 'iam-btn'))
        top.appendChild(button('🗑', () => {
          deps.savePatch({
            replacements: deps.getReplacements().filter(
              (entry) => entry.id !== rule.id && (entry as unknown as { parentId?: string }).parentId !== rule.id,
            ),
          })
          renderCards()
          renderSide()
        }, 'iam-btn danger'))
        card.appendChild(top)

        card.appendChild(el('div', 'iam-meta', `Find: ${rule.trigger} (${rule.matchMode || 'OR'})`))
        if (rule.replacement) card.appendChild(el('div', 'iam-meta', `Tags: ${String(rule.replacement).slice(0, 140)}`))
        main.appendChild(card)
      }
    }

    /** Global filters, with the same card actions as replacements. */
    function renderFilterCards(): void {
      const lower = query.toLowerCase()
      const filters = deps.getFilters().filter((rule) => {
        if (String(rule.scope) !== 'global') return false
        if (lower && !(rule.name || '').toLowerCase().includes(lower) && !(rule.trigger || '').toLowerCase().includes(lower)) {
          return false
        }
        return true
      })

      if (!filters.length) {
        main.appendChild(el('div', 'iam-hint', 'No global filters.'))
        return
      }

      for (const rule of filters) {
        const card = el('div', `iam-card${rule.enabled === false ? ' disabled' : ''}`)
        const top = el('div', 'iam-card-top')
        top.appendChild(el('span', 'iam-card-name', rule.name || 'Unnamed'))
        top.appendChild(el('span', 'iam-meta', rule.action))

        top.appendChild(
          button(rule.enabled === false ? '⬜' : '✅', () => {
            updateFilter(rule.id, { enabled: rule.enabled === false })
            renderCards()
          }),
        )
        top.appendChild(button('👤', () => {
          updateFilter(rule.id, { scope: 'character', charId: deps.getCharId() })
          renderCards()
        }))
        top.appendChild(button('✏️', () => editFilter(rule), 'iam-btn'))
        top.appendChild(button('🗑', () => {
          deps.savePatch({ filters: deps.getFilters().filter((entry) => entry.id !== rule.id) })
          renderCards()
        }, 'iam-btn danger'))
        card.appendChild(top)

        const groupsText = ((rule as unknown as { triggerGroups?: Array<{ trigger: string; matchMode: string }> }).triggerGroups ?? [])
          .map((group) => `${group.trigger} (${group.matchMode})`)
          .join(' AND ')
        card.appendChild(el('div', 'iam-meta', `When: ${groupsText || rule.trigger || '(no trigger)'}`))
        card.appendChild(el('div', 'iam-meta', `${rule.action}: ${(rule.actionText || '').slice(0, 140)}`))
        main.appendChild(card)
      }
    }

    function updateFilter(id: string, patch: Record<string, unknown>): void {
      deps.savePatch({
        filters: deps.getFilters().map((rule) => (rule.id === id ? ({ ...rule, ...patch } as Filter) : rule)),
      })
    }

    /** Filter editor with trigger groups, inside the manager modal. */
    function editFilter(rule: Filter): void {
      const modalEdit = deps.showModal({ title: `Edit filter — ${rule.name || 'unnamed'}`, width: 560 })
      const wrap = el('div', 'iam-root')
      const draft = { ...rule } as Filter & { triggerGroups?: Array<{ trigger: string; matchMode: MatchMode }> }
      draft.triggerGroups = draft.triggerGroups?.length
        ? draft.triggerGroups
        : [{ trigger: draft.trigger ?? '', matchMode: (draft.matchMode ?? 'OR') as MatchMode }]

      const name = el('input', 'iam-input') as HTMLInputElement
      name.value = draft.name ?? ''
      name.placeholder = 'Name'
      name.addEventListener('change', () => {
        draft.name = name.value
      })
      wrap.appendChild(name)

      const groupsHost = el('div', 'iam-list')
      const paintGroups = (): void => {
        groupsHost.textContent = ''
        draft.triggerGroups!.forEach((group, index) => {
          const row = el('div', 'iam-row')
          const triggerInput = el('input', 'iam-input') as HTMLInputElement
          triggerInput.value = group.trigger
          triggerInput.placeholder = index === 0 ? 'trigger words' : 'condition'
          triggerInput.addEventListener('change', () => {
            group.trigger = triggerInput.value
            if (index === 0) draft.trigger = triggerInput.value
          })
          row.appendChild(triggerInput)

          const modeSelect = el('select', 'iam-select') as HTMLSelectElement
          for (const mode of ['OR', 'AND', 'XOR', 'NOR']) {
            const opt = el('option') as HTMLOptionElement
            opt.value = mode
            opt.textContent = mode
            if (group.matchMode === mode) opt.selected = true
            modeSelect.appendChild(opt)
          }
          modeSelect.addEventListener('change', () => {
            group.matchMode = modeSelect.value as MatchMode
            if (index === 0) draft.matchMode = modeSelect.value as MatchMode
          })
          row.appendChild(modeSelect)

          if (index === 0) {
            row.appendChild(button('+ condition', () => {
              draft.triggerGroups!.push({ trigger: '', matchMode: 'AND' })
              paintGroups()
            }))
          } else {
            row.appendChild(button('✕', () => {
              draft.triggerGroups!.splice(index, 1)
              paintGroups()
            }, 'iam-btn danger'))
          }
          groupsHost.appendChild(row)
        })
      }
      paintGroups()
      wrap.appendChild(el('div', 'iam-hint', 'First row is the trigger; extra rows must also hold.'))
      wrap.appendChild(groupsHost)

      const action = el('select', 'iam-select') as HTMLSelectElement
      for (const value of ['remove', 'append', 'replace']) {
        const opt = el('option') as HTMLOptionElement
        opt.value = value
        opt.textContent = value
        if (draft.action === value) opt.selected = true
        action.appendChild(opt)
      }
      action.addEventListener('change', () => {
        draft.action = action.value as Filter['action']
      })
      wrap.appendChild(action)

      const find = el('input', 'iam-input') as HTMLInputElement
      find.value = draft.findText ?? ''
      find.placeholder = 'Find (replace action only)'
      find.addEventListener('change', () => {
        draft.findText = find.value
      })
      wrap.appendChild(find)

      const actionText = el('textarea', 'iam-area') as HTMLTextAreaElement
      actionText.value = draft.actionText ?? ''
      actionText.placeholder = 'Action text'
      actionText.addEventListener('change', () => {
        draft.actionText = actionText.value
      })
      wrap.appendChild(actionText)

      const target = el('select', 'iam-select') as HTMLSelectElement
      for (const value of ['positive', 'negative', 'both']) {
        const opt = el('option') as HTMLOptionElement
        opt.value = value
        opt.textContent = value
        if (draft.target === value) opt.selected = true
        target.appendChild(opt)
      }
      target.addEventListener('change', () => {
        draft.target = target.value as Filter['target']
      })
      wrap.appendChild(target)

      const saveRow = el('div', 'iam-row')
      saveRow.appendChild(button('Save', () => {
        deps.savePatch({
          filters: deps.getFilters().map((entry) => (entry.id === rule.id ? draft : entry)),
        })
        modalEdit.dismiss()
        renderCards()
      }, 'iam-btn primary'))
      saveRow.appendChild(button('Cancel', () => modalEdit.dismiss()))
      wrap.appendChild(saveRow)
      modalEdit.root.appendChild(wrap)
    }

    /** Create a new global filter. */
    function addFilter(): void {
      const blank = {
        id: deps.newId(),
        name: 'New filter',
        scope: 'global',
        charId: null,
        trigger: '',
        matchMode: 'OR',
        triggerGroups: [{ trigger: '', matchMode: 'OR' }],
        action: 'remove',
        actionText: '',
        findText: '',
        target: 'positive',
        enabled: true,
      } as unknown as Filter
      editFilter(blank)
    }

    function updateRule(id: string, patch: Record<string, unknown>): void {
      deps.savePatch({
        replacements: deps.getReplacements().map((rule) =>
          rule.id === id ? ({ ...rule, ...patch } as Replacement) : rule,
        ),
      })
    }

    /** Full replacement editor, including the trigger-group builder. */
    function editRule(rule: Replacement): void {
      const modalEdit = deps.showModal({ title: `Edit replacement — ${rule.name || 'unnamed'}`, width: 560 })
      const wrap = el('div', 'iam-root')
      const draft = { ...rule } as Replacement
      const record = draft as unknown as Record<string, unknown>
      draft.triggerGroups = (draft.triggerGroups?.length
        ? draft.triggerGroups
        : [{ trigger: draft.trigger ?? '', matchMode: (draft.matchMode ?? 'OR') as MatchMode }]) as Replacement['triggerGroups']

      const name = el('input', 'iam-input') as HTMLInputElement
      name.value = draft.name ?? ''
      name.placeholder = 'Name'
      name.addEventListener('change', () => {
        draft.name = name.value
      })
      wrap.appendChild(name)

      const groupsHost = el('div', 'iam-list')
      const paintGroups = (): void => {
        groupsHost.textContent = ''
        draft.triggerGroups!.forEach((group, index) => {
          const row = el('div', 'iam-row')
          const triggerInput = el('input', 'iam-input') as HTMLInputElement
          triggerInput.value = group.trigger
          triggerInput.placeholder = index === 0 ? 'trigger words (comma separated)' : 'condition'
          triggerInput.addEventListener('change', () => {
            group.trigger = triggerInput.value
            if (index === 0) draft.trigger = triggerInput.value
          })
          row.appendChild(triggerInput)

          const modeSelect = el('select', 'iam-select') as HTMLSelectElement
          for (const mode of ['OR', 'AND', 'XOR', 'NOR', 'CHILD']) {
            const opt = el('option') as HTMLOptionElement
            opt.value = mode
            opt.textContent = mode
            if (group.matchMode === mode) opt.selected = true
            modeSelect.appendChild(opt)
          }
          modeSelect.addEventListener('change', () => {
            group.matchMode = modeSelect.value as MatchMode
            if (index === 0) draft.matchMode = modeSelect.value as MatchMode
          })
          row.appendChild(modeSelect)

          if (index === 0) {
            row.appendChild(button('+ condition', () => {
              draft.triggerGroups!.push({ trigger: '', matchMode: 'AND' })
              paintGroups()
            }))
          } else {
            row.appendChild(button('✕', () => {
              draft.triggerGroups!.splice(index, 1)
              paintGroups()
            }, 'iam-btn danger'))
          }
          groupsHost.appendChild(row)
        })
      }
      paintGroups()
      wrap.appendChild(el('div', 'iam-hint', 'First row is the trigger (aliases comma-separated). Extra rows must also hold.'))
      wrap.appendChild(groupsHost)

      const tags = el('textarea', 'iam-area') as HTMLTextAreaElement
      tags.value = String(record.replacement ?? '')
      tags.placeholder = 'Danbooru-style replacement tags'
      tags.addEventListener('change', () => {
        draft.replacement = tags.value
      })
      wrap.appendChild(tags)

      const caption = el('textarea', 'iam-area') as HTMLTextAreaElement
      caption.value = String(record.caption ?? '')
      caption.placeholder = 'Caption (natural language)'
      caption.addEventListener('change', () => {
        record.caption = caption.value
      })
      wrap.appendChild(caption)

      const krea2 = el('textarea', 'iam-area') as HTMLTextAreaElement
      krea2.value = String(record.krea2 ?? '')
      krea2.placeholder = 'Krea 2 tags'
      krea2.addEventListener('change', () => {
        record.krea2 = krea2.value
      })
      wrap.appendChild(krea2)

      const options = el('div', 'iam-row')
      const modeEl = el('select', 'iam-select') as HTMLSelectElement
      for (const value of ['all', 'first', 'first_full']) {
        const opt = el('option') as HTMLOptionElement
        opt.value = value
        opt.textContent = `replace: ${value}`
        if (String(record.replaceMode ?? 'first') === value) opt.selected = true
        modeEl.appendChild(opt)
      }
      modeEl.addEventListener('change', () => {
        record.replaceMode = modeEl.value
      })
      options.appendChild(modeEl)

      const folderEl = el('select', 'iam-select') as HTMLSelectElement
      const unfiled = el('option') as HTMLOptionElement
      unfiled.value = ''
      unfiled.textContent = 'Unfiled'
      folderEl.appendChild(unfiled)
      for (const folder of deps.getFolders()) {
        const opt = el('option') as HTMLOptionElement
        opt.value = folder
        opt.textContent = folder
        folderEl.appendChild(opt)
      }
      folderEl.value = String(record.folder ?? '')
      folderEl.addEventListener('change', () => {
        record.folder = folderEl.value
      })
      options.appendChild(folderEl)

      const priority = el('input', 'iam-input') as HTMLInputElement
      priority.type = 'number'
      priority.value = String(Number(record.priority ?? 0))
      priority.title = 'Priority (higher runs first)'
      priority.style.width = '80px'
      priority.addEventListener('change', () => {
        record.priority = Number(priority.value) || 0
      })
      options.appendChild(priority)
      wrap.appendChild(options)

      const saveRow = el('div', 'iam-row')
      saveRow.appendChild(button('Save', () => {
        deps.savePatch({
          replacements: deps.getReplacements().map((entry) => (entry.id === rule.id ? draft : entry)),
        })
        modalEdit.dismiss()
        renderCards()
        renderSide()
      }, 'iam-btn primary'))
      saveRow.appendChild(button('Cancel', () => modalEdit.dismiss()))
      wrap.appendChild(saveRow)
      modalEdit.root.appendChild(wrap)
    }

    function addRule(): void {
      const modalAdd = deps.showModal({ title: 'New global replacement', width: 480 })
      const wrap = el('div', 'iam-root')
      const name = el('input', 'iam-input') as HTMLInputElement
      name.placeholder = 'Name'
      const trigger = el('input', 'iam-input') as HTMLInputElement
      trigger.placeholder = 'Trigger words (comma separated)'
      const tags = el('textarea', 'iam-area') as HTMLTextAreaElement
      tags.placeholder = 'Danbooru-style replacement tags'
      const caption = el('textarea', 'iam-area') as HTMLTextAreaElement
      caption.placeholder = 'Caption (natural language)'
      const save = button('Add', () => {
        if (!name.value.trim() || !trigger.value.trim()) {
          deps.toast('warning', 'Name and trigger are required')
          return
        }
        const rule = {
          id: deps.newId(),
          name: name.value.trim(),
          scope: 'global',
          charId: null,
          trigger: trigger.value.trim(),
          matchMode: 'OR',
          replacement: tags.value.trim() || caption.value.trim(),
          caption: caption.value.trim() || tags.value.trim(),
          krea2: caption.value.trim() || tags.value.trim(),
          replaceMode: 'first',
          priority: 0,
          parentId: null,
          enabled: true,
          folder: activeFolder && activeFolder !== '' ? activeFolder : '',
        } as unknown as Replacement
        deps.savePatch({ replacements: [...deps.getReplacements(), rule] })
        modalAdd.dismiss()
        renderCards()
      }, 'iam-btn primary')
      wrap.append(name, trigger, tags, caption, save)
      modalAdd.root.appendChild(wrap)
    }

    function bulkImport(): void {
      const modalBulk = deps.showModal({ title: 'Bulk import replacements', width: 560 })
      const wrap = el('div', 'iam-root')
      wrap.appendChild(el('div', 'iam-hint', 'Paste a JSON array of rules. Each needs at least a name and a trigger.'))
      const area = el('textarea', 'iam-area') as HTMLTextAreaElement
      area.style.minHeight = '220px'
      const status = el('div', 'iam-hint')
      const confirm = button('Import', () => {
        let parsed: unknown
        try {
          parsed = JSON.parse(area.value)
        } catch {
          status.className = 'iam-hint iam-err'
          status.textContent = 'That is not valid JSON.'
          return
        }
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray((parsed as { replacements?: unknown })?.replacements)
            ? ((parsed as { replacements: unknown[] }).replacements)
            : null
        if (!list) {
          status.className = 'iam-hint iam-err'
          status.textContent = 'Expected an array of rules.'
          return
        }
        const incoming: Replacement[] = []
        let skipped = 0
        for (const item of list) {
          const record = item as Record<string, unknown>
          if (!record || typeof record.name !== 'string' || typeof record.trigger !== 'string') {
            skipped += 1
            continue
          }
          incoming.push({
            id: deps.newId(),
            name: record.name,
            scope: 'global',
            charId: null,
            trigger: record.trigger,
            matchMode: typeof record.matchMode === 'string' ? record.matchMode : 'OR',
            replacement: typeof record.replacement === 'string' ? record.replacement : '',
            caption: typeof record.caption === 'string' ? record.caption : '',
            replaceMode: typeof record.replaceMode === 'string' ? record.replaceMode : 'first',
            priority: typeof record.priority === 'number' ? record.priority : 0,
            parentId: null,
            enabled: record.enabled !== false,
            folder: activeFolder && activeFolder !== '' ? activeFolder : '',
          } as unknown as Replacement)
        }
        deps.savePatch({ replacements: [...deps.getReplacements(), ...incoming] })
        deps.toast('success', `Imported ${incoming.length} rule(s)${skipped ? `, skipped ${skipped}` : ''}`)
        modalBulk.dismiss()
        renderCards()
      }, 'iam-btn primary')
      wrap.append(area, confirm, status)
      modalBulk.root.appendChild(wrap)
    }

    renderSide()
    renderCards()
    // Repaint when settings change (folder created, rule added, bulk import).
    const unregisterGlobal = registerPainter(() => {
      renderSide()
      renderCards()
    })
    modal.onDismiss?.(() => unregisterGlobal())
  }

  // --------------------------------------------------------------- library --

  function openLibrary(): void {
    const modal = deps.showModal({ title: '📚 Independent Character Library', width: 880, maxHeight: 640 })
    const root = el('div', 'iam-root')
    const closeBar = el('div', 'iam-row')
    closeBar.style.justifyContent = 'flex-end'
    closeBar.appendChild(button('✕ Close', () => modal.dismiss(), 'iam-btn danger'))
    root.appendChild(closeBar)
    const body = el('div', 'iam-body')
    const side = el('div', 'iam-side')
    const main = el('div', 'iam-main')
    body.append(side, main)
    root.appendChild(body)
    modal.root.appendChild(root)

    let selectedId: string | null = deps.getLibraries()[0]?.id ?? null
    // Repaint both panes whenever settings change (folder added, character added).
    const unregisterLibrary = registerPainter(() => {
      if (!deps.getLibraries().some((entry) => entry.id === selectedId)) {
        selectedId = deps.getLibraries()[0]?.id ?? null
      }
      renderSide()
      renderDetails()
    })

    function renderSide(): void {
      side.textContent = ''
      const back = button('← Back to Global Manager', () => {
        modal.dismiss()
        openGlobal()
      })
      side.appendChild(back)
      side.appendChild(el('div', 'iam-label', 'CHARACTER FOLDERS'))

      const libraries = deps.getLibraries()
      if (libraries.length === 0) side.appendChild(el('div', 'iam-hint', 'No saved character folders.'))
      for (const folder of libraries) {
        const node = el('div', `iam-item${folder.id === selectedId ? ' active' : ''}`)
        node.append(el('span', undefined, `👤 ${folder.name}`))
        const del = button('✕', () => {
          if (!window.confirm(`Delete library folder "${folder.name}"? This does not affect any character card.`)) return
          deps.savePatch({ characterLibrary: { folders: deps.getLibraries().filter((entry) => entry.id !== folder.id) } })
          selectedId = deps.getLibraries()[0]?.id ?? null
          renderSide()
          renderDetails()
        }, 'iam-btn danger')
        node.appendChild(del)
        node.addEventListener('click', () => {
          selectedId = folder.id
          renderSide()
          renderDetails()
        })
        side.appendChild(node)
      }

      const input = el('input', 'iam-input') as HTMLInputElement
      input.placeholder = 'e.g. Naruto universe'
      const create = button('+', () => {
        const name = input.value.trim()
        if (!name) {
          deps.toast('warning', 'Enter a folder name')
          return
        }
        if (deps.getLibraries().some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
          deps.toast('warning', 'Folder already exists')
          return
        }
        const folder: LibraryFolder = {
          id: deps.newId(),
          name,
          createdAt: new Date().toISOString(),
          prefix: '',
          prompt: null,
          replacements: [],
          filters: [],
        }
        deps.savePatch({ characterLibrary: { folders: [...deps.getLibraries(), folder] } })
        selectedId = folder.id
        input.value = ''
        renderSide()
        renderDetails()
      })
      side.append(input, create)
      side.appendChild(el('div', 'iam-hint', 'One folder can hold an entire reusable cast.'))
    }

    function renderDetails(): void {
      main.textContent = ''
      const folder = deps.getLibraries().find((entry) => entry.id === selectedId)
      if (!folder) {
        main.appendChild(el('div', 'iam-hint', 'Create a universe or project folder on the left, then add reusable characters.'))
        return
      }

      const charId = deps.getCharId()
      const charName = deps.getCharName()
      const title = el('div', 'iam-row')
      title.appendChild(el('b', undefined, folder.name))
      title.appendChild(
        el('span', 'iam-meta', `${folder.replacements.length} character(s) · ${folder.filters.length} filter(s)`),
      )
      main.appendChild(title)

      const actions = el('div', 'iam-row')
      const importBtn = button(
        `Import all into ${charId ? charName : 'current card'}`,
        () => importBundle(folder),
        'iam-btn primary',
      )
      importBtn.disabled = !charId
      actions.appendChild(importBtn)

      const overwrite = button('Replace folder with current card', () => {
        if (!charId) return
        if (!window.confirm(`Replace saved contents of "${folder.name}" with ${charName}'s current local rules?`)) return
        const bundle: LibraryFolder = {
          id: folder.id,
          name: folder.name,
          createdAt: new Date().toISOString(),
          prefix: deps.getCharPrefix(),
          prompt: deps.getCharPrompts(),
          replacements: deps.getReplacements()
            .filter((rule) => isLocal(rule) && (rule as unknown as { charId?: string }).charId === charId)
            .map((rule) => ({ ...(rule as unknown as CharacterBundleEntry) })),
          filters: deps.getFilters()
            .filter((rule) => isLocal(rule) && (rule as unknown as { charId?: string }).charId === charId)
            .map((rule) => ({ ...(rule as unknown as Record<string, unknown>) })),
        }
        deps.savePatch({
          characterLibrary: { folders: deps.getLibraries().map((entry) => (entry.id === folder.id ? bundle : entry)) },
        })
        renderDetails()
        deps.toast('success', `Updated "${folder.name}"`)
      })
      overwrite.disabled = !charId
      actions.appendChild(overwrite)
      main.appendChild(actions)

      // Add a character manually.
      const addForm = el('div', 'iam-card')
      addForm.appendChild(el('div', 'iam-card-name', 'Add a character to this folder'))
      const name = el('input', 'iam-input') as HTMLInputElement
      name.placeholder = 'Character name (e.g. Naruto Uzumaki)'
      const trigger = el('input', 'iam-input') as HTMLInputElement
      trigger.placeholder = 'Trigger words (e.g. naruto, naruto uzumaki)'
      const tags = el('textarea', 'iam-area') as HTMLTextAreaElement
      tags.placeholder = 'Danbooru-style tags'
      const caption = el('textarea', 'iam-area') as HTMLTextAreaElement
      caption.placeholder = 'Caption (natural language)'
      const add = button('Add character', () => {
        if (!name.value.trim()) {
          deps.toast('warning', 'Character name is required')
          return
        }
        if (!trigger.value.trim()) {
          deps.toast('warning', 'Trigger words are required')
          return
        }
        if (!tags.value.trim() && !caption.value.trim()) {
          deps.toast('warning', 'Enter tags or a caption')
          return
        }
        const entry: CharacterBundleEntry = {
          id: deps.newId(),
          name: name.value.trim(),
          trigger: trigger.value.trim(),
          matchMode: 'OR',
          replacement: tags.value.trim() || caption.value.trim(),
          caption: caption.value.trim() || tags.value.trim(),
          krea2: caption.value.trim() || tags.value.trim(),
          shortTag: '',
          replaceMode: 'first',
          priority: 0,
          parentId: null,
          enabled: true,
        }
        deps.savePatch({
          characterLibrary: {
            folders: deps.getLibraries().map((existing) =>
              existing.id === folder.id
                ? { ...existing, replacements: [...existing.replacements, entry] }
                : existing,
            ),
          },
        })
        renderDetails()
        deps.toast('success', `Added ${entry.name}`)
      }, 'iam-btn primary')
      addForm.append(name, trigger, tags, caption, add)
      main.appendChild(addForm)

      // Current cast.
      for (const entry of folder.replacements) {
        const card = el('div', 'iam-card')
        const top = el('div', 'iam-card-top')
        top.appendChild(el('span', 'iam-card-name', entry.name || 'Unnamed character'))
        top.appendChild(
          button('🗑', () => {
            if (!window.confirm(`Remove "${entry.name}" from "${folder.name}"?`)) return
            deps.savePatch({
              characterLibrary: {
                folders: deps.getLibraries().map((existing) =>
                  existing.id === folder.id
                    ? {
                        ...existing,
                        replacements: existing.replacements.filter(
                          (row) => row.id !== entry.id && row.parentId !== entry.id,
                        ),
                      }
                    : existing,
                ),
              },
            })
            renderDetails()
          }, 'iam-btn danger'),
        )
        card.appendChild(top)
        card.appendChild(el('div', 'iam-meta', `Trigger: ${entry.trigger}`))
        if (entry.replacement) card.appendChild(el('div', 'iam-meta', `Tags: ${entry.replacement.slice(0, 150)}`))
        main.appendChild(card)
      }
    }

    /**
     * Import a folder's cast into the *current card* as local rules — this is the
     * global→local import. New ids are minted and parent links remapped so the
     * folder stays reusable across cards.
     */
    function importBundle(folder: LibraryFolder): void {
      const charId = deps.getCharId()
      if (!charId) {
        deps.toast('warning', 'Select a character first')
        return
      }
      const idMap = new Map<string, string>()
      const rules = folder.replacements.map((entry) => ({ ...entry }))
      for (const rule of rules) idMap.set(rule.id, deps.newId())
      for (const rule of rules) {
        rule.id = idMap.get(rule.id) as string
        rule.parentId = rule.parentId ? idMap.get(rule.parentId) ?? null : null
      }

      const local = rules.map((rule) => ({
        ...rule,
        scope: 'char',
        charId,
        folder: '',
      })) as unknown as Replacement[]

      const localFilters = folder.filters.map((filter) => ({
        ...filter,
        id: deps.newId(),
        scope: 'char',
        charId,
      })) as unknown as Filter[]

      const patch: Record<string, unknown> = {
        replacements: [...deps.getReplacements(), ...local],
        filters: [...deps.getFilters(), ...localFilters],
      }
      if (folder.prefix) {
        patch.charPrefixes = { ...(deps.getCharPrefix() ? {} : {}), [charId]: folder.prefix }
      }
      deps.savePatch(patch)
      deps.toast('success', `Imported ${local.length} replacement(s) and ${localFilters.length} filter(s) into ${deps.getCharName()}`)
      modal.dismiss()
    }

    renderSide()
    renderDetails()
    // Stop painting once the modal is gone.
    modal.onDismiss?.(() => unregisterLibrary())
  }

  // ------------------------------------------------------- AI editor --------

  function openAiEditor(): void {
    const charId = deps.getCharId()
    if (!charId) {
      // Never fail silently: a click that does nothing reads as a broken button.
      deps.toast('warning', 'No character detected. Open a character chat, then retry the AI editor.')
      return
    }
    const charName = deps.getCharName() ?? 'character'
    const modal = deps.showModal({ title: `AI Character Replacement Editor — ${charName}`, width: 780, maxHeight: 760 })
    const root = el('div', 'iam-root')
    const closeBar = el('div', 'iam-row')
    closeBar.style.justifyContent = 'flex-end'
    closeBar.appendChild(button('✕ Close', () => modal.dismiss(), 'iam-btn danger'))
    root.appendChild(closeBar)
    modal.root.appendChild(root)

    let mode: AiEditorMode = 'all'
    let ultimate = true
    let pending: PlanItem[] = []

    root.appendChild(
      el(
        'div',
        'iam-hint',
        'Edits only this character’s replacements. Global and disabled rules are invisible to the AI and never changed. '
        + 'This is a plain API call to the model you pick below — no roleplay context, no preset, no world book; only the task and the list are sent.',
      ),
    )

    // ---- the model: connection + model, the editor's own (not the planner's) ----
    const editor = () => deps.getAiEditor()
    const connRow = el('div', 'iam-row')
    const connSelect = el('select', 'iam-select') as HTMLSelectElement
    const paintConnections = (): void => {
      const current = editor().connectionId
      connSelect.textContent = ''
      const defaultConn = el('option') as HTMLOptionElement
      defaultConn.value = ''
      defaultConn.textContent = 'Active chat connection'
      connSelect.appendChild(defaultConn)
      const connections = deps.getConnections()
      for (const connection of connections) {
        const opt = el('option') as HTMLOptionElement
        opt.value = connection.id
        opt.textContent = `${connection.name} (${connection.provider})`
        connSelect.appendChild(opt)
      }
      if (current && !connections.some((c) => c.id === current)) {
        const stale = el('option') as HTMLOptionElement
        stale.value = current
        stale.textContent = '(missing connection — reselect)'
        connSelect.appendChild(stale)
      }
      connSelect.value = current
    }
    paintConnections()
    connSelect.addEventListener('change', () => {
      deps.saveAiEditor({ connectionId: connSelect.value, model: '' })
      paintModels()
    })
    connRow.appendChild(connSelect)

    const modelSelect = el('select', 'iam-select') as HTMLSelectElement
    const paintModels = (): void => {
      modelSelect.textContent = ''
      const chosen = deps.getConnections().find((c) => c.id === editor().connectionId)
      const models = chosen?.models?.length ? chosen.models : (chosen?.model ? [chosen.model] : [])
      const blank = el('option') as HTMLOptionElement
      blank.value = ''
      blank.textContent = chosen?.model ? `Connection default (${chosen.model})` : 'Connection default'
      modelSelect.appendChild(blank)
      for (const model of models) {
        const opt = el('option') as HTMLOptionElement
        opt.value = model
        opt.textContent = model
        modelSelect.appendChild(opt)
      }
      modelSelect.value = editor().model
    }
    paintModels()
    modelSelect.addEventListener('change', () => deps.saveAiEditor({ model: modelSelect.value }))
    connRow.appendChild(modelSelect)
    root.appendChild(connRow)

    // ---- controls: what the AI may change -------------------------------------
    const controls = el('div', 'iam-row')
    const modeSelect = el('select', 'iam-select') as HTMLSelectElement
    for (const key of Object.keys(AI_EDITOR_MODES) as AiEditorMode[]) {
      const opt = el('option') as HTMLOptionElement
      opt.value = key
      opt.textContent = AI_EDITOR_MODES[key].label
      modeSelect.appendChild(opt)
    }
    modeSelect.value = mode
    modeSelect.addEventListener('change', () => {
      mode = aiEditorMode(modeSelect.value)
      reset()
    })
    controls.appendChild(modeSelect)

    const ultimateLabel = el('label', 'iam-row')
    const ultimateBox = el('input') as HTMLInputElement
    ultimateBox.type = 'checkbox'
    ultimateBox.checked = ultimate
    ultimateBox.addEventListener('change', () => {
      ultimate = ultimateBox.checked
      reset()
    })
    ultimateLabel.append(ultimateBox, el('span', 'iam-hint', 'Ultimate control'))
    controls.appendChild(ultimateLabel)
    root.appendChild(controls)

    // ---- instruction source: my request or a saved preset ----------------------
    // Two ways to tell the AI what to change: type a request (the built-in JSON
    // prompt, the default) or use a saved preset whose text IS the instruction.
    // The switch is explicit and starts on the request box: opening the editor
    // never puts you inside a preset, and an empty preset counts as "no preset"
    // so the textarea stays live instead of being greyed out.
    const SAFETY_FLAGS_HINT =
      'Safety flags: --create Natsu, Gray allows creating those (--create * allows any). --remove Juvia allows removing that rule and its children. Without a flag, creations and removals are ignored.'

    const sourceRow = el('div', 'iam-row')
    sourceRow.appendChild(el('span', 'iam-hint', 'Instruction:'))
    const requestTab = button('My request', () => setUsePreset(false), 'iam-btn')
    const presetTab = button('Saved preset', () => setUsePreset(true), 'iam-btn')
    sourceRow.append(requestTab, presetTab)
    root.appendChild(sourceRow)

    const requestWrap = el('div', 'iam-card')
    const request = el('textarea', 'iam-area') as HTMLTextAreaElement
    request.placeholder =
      "e.g. Create Erza's armour variants as children of Erza. --create Erza"
    const requestHint = el('div', 'iam-hint', SAFETY_FLAGS_HINT)
    requestWrap.append(el('div', 'iam-label', 'Your request'), request, requestHint)
    root.appendChild(requestWrap)

    const presetsBox = el('div', 'iam-card')
    presetsBox.appendChild(el('div', 'iam-label', 'Saved preset (macro)'))
    const presetRow = el('div', 'iam-row')
    const presetSelect = el('select', 'iam-select') as HTMLSelectElement
    presetRow.appendChild(presetSelect)
    presetsBox.appendChild(presetRow)
    const presetEmpty = el('div', 'iam-hint')

    const presetEditor = el('div', 'iam-card')
    presetEditor.style.border = 'none'
    presetEditor.style.padding = '0'
    presetEditor.style.background = 'transparent'

    const presetText = el('textarea', 'iam-area') as HTMLTextAreaElement
    presetText.style.minHeight = '120px'
    presetEditor.appendChild(presetText)
    const presetHint = el(
      'div',
      'iam-hint',
      '{{list}} = every caption in this card’s list, {{card}} = the character name. The reply is read back as '
      + 'name(tags…) lines. Replace mode and short tag set below make the first occurrence full and later ones the name only.',
    )
    presetEditor.appendChild(presetHint)

    const presetFieldRow = el('div', 'iam-row')
    const presetFieldSelect = el('select', 'iam-select') as HTMLSelectElement
    for (const [value, label] of [
      ['caption', 'Writes the caption column'],
      ['replacement', 'Writes the tags column'],
      ['krea2', 'Writes the Krea 2 column'],
      ['all', 'Writes all three columns'],
    ] as Array<[string, string]>) {
      const opt = el('option') as HTMLOptionElement
      opt.value = value
      opt.textContent = label
      presetFieldSelect.appendChild(opt)
    }
    const presetModeSelect = el('select', 'iam-select') as HTMLSelectElement
    for (const [value, label] of [
      ['first_full', 'First full, rest dedupe (name only)'],
      ['first', 'Replace first occurrence only'],
      ['all', 'Replace every occurrence'],
    ] as Array<[string, string]>) {
      const opt = el('option') as HTMLOptionElement
      opt.value = value
      opt.textContent = label
      presetModeSelect.appendChild(opt)
    }
    presetFieldRow.append(presetFieldSelect, presetModeSelect)
    presetEditor.appendChild(presetFieldRow)

    const presetButtons = el('div', 'iam-row')
    presetButtons.appendChild(button('Save preset', () => saveActivePreset()))
    presetButtons.appendChild(button('New preset', () => createPreset()))
    presetButtons.appendChild(button('Delete preset', () => deleteActivePreset(), 'iam-btn danger'))
    presetEditor.appendChild(presetButtons)

    presetsBox.append(presetEmpty, presetEditor)
    root.appendChild(presetsBox)

    let activePreset: AiEditorPreset | null = null

    /** The presets exactly as stored — nothing is created behind the user's back. */
    function rawPresetList(): AiEditorPreset[] {
      return Array.isArray(editor().presets) ? editor().presets : []
    }

    /**
     * Which instruction the editor will send.
     *
     * `usePreset` is a session choice: the editor always opens on "My request".
     * `viewPreset` = the user clicked "Saved preset" in this open instance (the
     * preset panel is shown, even empty or with no presets yet). `active` =
     * that view is on AND the chosen preset actually has text — only then is
     * the saved preset the instruction. An empty preset never locks the editor;
     * the user can still type a request instead.
     */
    let usePresetNow = false

    function macroPreset(): { list: AiEditorPreset[]; preset: AiEditorPreset | null; viewPreset: boolean; active: boolean } {
      const list = rawPresetList()
      const preset = list.find((p) => p.id === presetSelect.value) ?? list.find((p) => p.id === editor().activePresetId) ?? list[0] ?? null
      const viewPreset = usePresetNow === true
      const active = viewPreset && !!preset && String(preset.prompt ?? '').trim().length > 0
      return { list, preset, viewPreset, active }
    }

    /** Flip between the request box and a saved preset (persisted). */
    function setUsePreset(on: boolean): void {
      const { list } = macroPreset()
      usePresetNow = on === true
      deps.saveAiEditor({ usePreset: usePresetNow, activePresetId: usePresetNow ? (presetSelect.value || list[0]?.id || '') : editor().activePresetId })
      paintSource()
    }

    function paintSource(): void {
      const { list, preset, viewPreset, active } = macroPreset()
      for (const [tab, on] of [[requestTab, !viewPreset], [presetTab, viewPreset]] as Array<[HTMLButtonElement, boolean]>) {
        tab.classList.toggle('primary', on)
        tab.setAttribute('aria-pressed', on ? 'true' : 'false')
      }
      // Only the active source is on screen: the preset text is never in your
      // face while you type a request, and the request box is only disabled
      // when a non-empty saved preset really is the instruction.
      requestWrap.style.display = viewPreset ? 'none' : ''
      presetsBox.style.display = viewPreset ? '' : 'none'
      request.disabled = active
      requestHint.textContent = active ? 'Using a saved preset as the instruction.' : SAFETY_FLAGS_HINT
      if (viewPreset) {
        presetEditor.style.display = ''
        const empty = !preset || String(preset.prompt ?? '').trim().length === 0
        presetEmpty.style.display = empty ? '' : 'none'
        presetEmpty.textContent = empty
          ? (list.length ? 'This preset is empty — write its text and Save preset, or switch to “My request”.' : 'No saved preset yet. Click “New preset” to write one.')
          : ''
      }
    }

    function paintPresets(): void {
      const list = rawPresetList()
      presetSelect.textContent = ''
      for (const preset of list) {
        const opt = el('option') as HTMLOptionElement
        opt.value = preset.id
        opt.textContent = `${preset.name || '(unnamed)'}${String(preset.prompt ?? '').trim() ? '' : ' (empty)'}`
        presetSelect.appendChild(opt)
      }
      activePreset = list.find((p) => p.id === editor().activePresetId) ?? list[0] ?? null
      if (activePreset) {
        presetSelect.value = activePreset.id
        presetText.value = activePreset.prompt ?? ''
        presetFieldSelect.value = activePreset.field || 'caption'
        presetModeSelect.value = activePreset.replaceMode || 'first_full'
      } else {
        presetText.value = ''
        presetFieldSelect.value = 'caption'
        presetModeSelect.value = 'first_full'
      }
      paintSource()
    }

    function saveActivePreset(): void {
      const list = rawPresetList()
      const current = list.find((p) => p.id === presetSelect.value) ?? list[0] ?? null
      if (!current) return
      const updated: AiEditorPreset = {
        ...current,
        prompt: presetText.value,
        field: presetFieldSelect.value,
        replaceMode: presetModeSelect.value,
      }
      const next = list.map((p) => (p.id === current.id ? updated : p))
      deps.saveAiEditor({ presets: next, activePresetId: current.id })
      deps.toast('success', `Saved preset “${updated.name}”.`)
      paintPresets()
    }

    function createPreset(): void {
      const list = rawPresetList()
      const id = deps.newId()
      const preset: AiEditorPreset = {
        id,
        name: `Preset ${list.length + 1}`,
        prompt: '',
        field: 'caption',
        replaceMode: 'first_full',
      }
      deps.saveAiEditor({ presets: [...list, preset], activePresetId: id })
      paintPresets()
      presetText.focus()
    }

    function deleteActivePreset(): void {
      const list = rawPresetList()
      const current = list.find((p) => p.id === presetSelect.value)
      if (!current) return
      const next = list.filter((p) => p.id !== current.id)
      deps.saveAiEditor({ presets: next, activePresetId: next[0]?.id ?? '', usePreset: next.length ? usePresetNow : false })
      paintPresets()
    }

    presetSelect.addEventListener('change', () => {
      deps.saveAiEditor({ activePresetId: presetSelect.value })
      paintPresets()
    })
    presetFieldSelect.addEventListener('change', () => saveActivePreset())
    presetModeSelect.addEventListener('change', () => saveActivePreset())

    paintPresets()

    // The connection list arrives asynchronously after the panel opens: repaint
    // the pickers when it (or anything else in settings) changes, so the modal
    // never shows an empty list because it opened a moment too early.
    const unregisterEditorPainters = registerPainter(() => {
      paintConnections()
      paintModels()
      paintPresets()
    })
    modal.onDismiss?.(() => unregisterEditorPainters())

    const actions = el('div', 'iam-row')
    const status = el('span', 'iam-hint')
    const ask = button('Ask AI', () => void run(), 'iam-btn primary')
    const apply = button('Apply changes', () => doApply(), 'iam-btn')
    apply.disabled = true
    actions.append(ask, apply, status)
    root.appendChild(actions)

    const preview = el('div', 'iam-plan')
    root.appendChild(preview)

    function reset(): void {
      pending = []
      apply.disabled = true
      preview.textContent = ''
      status.textContent = ''
      status.className = 'iam-hint'
    }

    function currentRules(): ReplacementLike[] {
      return aiEditorCharacterRules(
        deps.getReplacements() as unknown as ReplacementLike[],
        charId,
        ultimate,
      )
    }

    async function run(): Promise<void> {
      const { preset: chosen, active: macro } = macroPreset()
      const text = request.value.trim()
      // A saved preset is used only when the switch is on AND that preset has
      // text. An empty preset falls back to the request box, so the editor is
      // never stuck on a dead instruction.
      const preset = macro ? chosen : null
      if (!preset && !text) {
        if (usePresetNow) deps.toast('warning', 'This saved preset is empty — write it, or type a request')
        else deps.toast('warning', 'Describe what the AI should change')
        return
      }
      ask.disabled = true
      apply.disabled = true
      status.className = 'iam-hint'
      status.textContent = 'Waiting for AI…'

      try {
        const rules = currentRules()
        let raw = ''
        let result: { plan: PlanItem[]; ignored: string[] }

        if (preset) {
          // Macro mode: the preset text is the whole instruction, with the
          // card's list substituted where {{list}} is.
          const field = preset.field || 'caption'
          const listText = buildMacroList(rules, field)
          const userText = applyMacroPrompt(preset.prompt, {
            card: charName,
            list: listText,
            listReplacement: buildMacroList(rules, 'replacement'),
            listKrea2: buildMacroList(rules, 'krea2'),
          })
          const reply = await deps.askModel([
            { role: 'system', content: MACRO_SYSTEM_PROMPT },
            { role: 'user', content: userText },
          ])
          raw = reply.text
          const turnsNote = reply.turns.length > 1 ? ` (${reply.turns.length} turns)` : ''
          result = buildAiEditorPlanFromMacro(raw, preset, rules)
          pending = result.plan
          renderPreview(result.plan, result.ignored)
          apply.disabled = result.plan.length === 0
          const preview = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 180)
          status.textContent = result.plan.length
            ? `${result.plan.length} change(s) ready${turnsNote} — review, then apply.`
            : preview
              ? `No applicable changes${turnsNote}. Reply began: "${preview}"`
              : `No applicable changes${turnsNote}. The model returned an empty reply.`
          return
        }

        const byId = new Map(rules.map((rule) => [rule.id, rule]))
        const visible = rules.map((rule) => aiEditorVisibleRule(rule, mode, ultimate, byId))
        const system = aiEditorSystemPrompt(mode, ultimate)
        const user = buildAiEditorUserPrompt(charName, visible, text)

        const reply = await deps.askModel([
          { role: 'system', content: system },
          { role: 'user', content: user },
        ])
        raw = reply.text
        const flags = parseAiEditorFlags(text)
        result = buildAiEditorPlan(raw, mode, flags, rules, ultimate)
        const turnsNote = reply.turns.length > 1 ? ` (${reply.turns.length} turns)` : ''

        pending = result.plan
        renderPreview(result.plan, result.ignored)
        apply.disabled = result.plan.length === 0
        status.textContent = result.plan.length
          ? `${result.plan.length} change(s) ready${turnsNote} — review, then apply.`
          : `No applicable changes${turnsNote}.`
      } catch (err) {
        status.className = 'iam-hint iam-err'
        status.textContent = String((err as Error)?.message ?? err)
      } finally {
        ask.disabled = false
      }
    }

    function renderPreview(plan: PlanItem[], ignored: string[]): void {
      preview.textContent = ''
      for (const item of plan) {
        const row = el('div', `iam-plan-row ${item.type}`)
        if (item.type === 'create') {
          row.textContent = `+ Create "${item.name}"${item.parent ? ` under ${item.parent.name}` : ''}`
        } else if (item.type === 'update') {
          row.textContent = `~ Update "${item.target.name}": ${Object.keys(item.fields).join(', ')}`
        } else {
          row.textContent = `− Remove "${item.target.name}"`
        }
        preview.appendChild(row)
      }
      for (const note of ignored) {
        const row = el('div', 'iam-plan-row')
        row.style.opacity = '0.65'
        row.textContent = `· ${note}`
        preview.appendChild(row)
      }
    }

    function doApply(): void {
      if (!pending.length) return
      const replacements = [...deps.getReplacements()] as unknown as ReplacementLike[]
      const createdIds = new Map<string, string>()

      // Creates first, then children, then updates, then removals.
      const creates = pending.filter((item) => item.type === 'create') as Array<
        Extract<PlanItem, { type: 'create' }>
      >
      const updates = pending.filter((item) => item.type === 'update') as Array<
        Extract<PlanItem, { type: 'update' }>
      >
      const removals = pending.filter((item) => item.type === 'remove') as Array<
        Extract<PlanItem, { type: 'remove' }>
      >

      let created = 0
      let updated = 0
      let removed = 0

      for (const item of creates) {
        const fields = item.fields
        const text = fields.krea2 || fields.caption || fields.replacement || ''
        const groups = fields.triggerGroups?.length
          ? fields.triggerGroups
          : [{ trigger: fields.trigger || item.name, matchMode: 'OR' }]
        const rule = {
          id: deps.newId(),
          name: item.name,
          scope: 'char',
          charId,
          trigger: groups[0].trigger,
          matchMode: groups[0].matchMode,
          triggerGroups: groups.map((group) => ({ ...group })),
          replacement: fields.replacement || text,
          caption: fields.caption || text,
          krea2: fields.krea2 || text,
          shortTag: fields.shortTag || '',
          replaceMode: fields.replaceMode || 'first',
          priority: fields.priority || 0,
          parentId: null as string | null,
          enabled: fields.enabled !== false,
          folder: '',
        } as unknown as ReplacementLike & Record<string, unknown>

        if (!item.parent) createdIds.set(item.name.toLowerCase(), rule.id)
        else if (item.parent.createName) {
          rule.parentId = createdIds.get(item.parent.createName.toLowerCase()) ?? null
        } else if (item.parent.id) {
          rule.parentId = item.parent.id
        }
        replacements.push(rule)
        created += 1
      }

      for (const item of updates) {
        const target = replacements.find((rule) => rule.id === item.target.id)
        if (!target) continue
        const fields = { ...item.fields }
        if (fields.parent !== undefined) {
          ;(target as unknown as Record<string, unknown>).parentId = fields.parent ? fields.parent.id : null
          delete fields.parent
        }
        aiEditorAssignFields(target, fields)
        updated += 1
      }

      for (const item of removals) {
        const id = item.target.id
        const index = replacements.findIndex((rule) => rule.id === id)
        if (index === -1) continue
        replacements.splice(index, 1)
        // Children of a removed rule go with it, exactly like the original.
        for (let i = replacements.length - 1; i >= 0; i--) {
          if (replacements[i].parentId === id) replacements.splice(i, 1)
        }
        removed += 1
      }

      deps.savePatch({ replacements: replacements as unknown as Replacement[] })
      deps.toast('success', `${created} created, ${updated} updated, ${removed} removed`)
      modal.dismiss()
    }
  }

  return {
    openGlobal,
    openLibrary,
    openAiEditor,
    refresh: () => {
      for (const paint of [...painters]) {
        try {
          paint()
        } catch {
          /* ignore */
        }
      }
    },
    destroy: () => {
      painters.clear()
      offSettings()
      removeStyle()
    },
  }
}
