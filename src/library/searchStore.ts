import { FACETS, NO_FILTERS, type Filters, type Sort } from './catalog'

/** What the score library remembers between visits: recent searches, the filters and the sort. */
export interface SearchMemory {
  /** Newest first. */
  history: string[]
  filters: Filters
  sort: Sort
}

export const SEARCH_KEY = 'etude.search.v1'
export const HISTORY_MAX = 12
const SORTS: Sort[] = ['relevance', 'composer', 'title', 'level', 'period', 'recent']

type Store = Pick<Storage, 'getItem' | 'setItem'>
const local = (): Store | null => (typeof localStorage === 'undefined' ? null : localStorage)

export function readSearch(storage: Store | null = local()): SearchMemory {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(SEARCH_KEY) ?? '{}')
    const saved = raw && typeof raw === 'object' ? (raw as Partial<Record<keyof SearchMemory, unknown>>) : {}
    const history = Array.isArray(saved.history)
      ? saved.history.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, HISTORY_MAX)
      : []
    const filters = { ...NO_FILTERS }
    if (saved.filters && typeof saved.filters === 'object') {
      for (const facet of FACETS) {
        const list: unknown = (saved.filters as Record<string, unknown>)[facet]
        if (Array.isArray(list)) {
          (filters as Record<string, unknown>)[facet] = facet === 'level'
            ? list.filter((v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 5)
            : list.filter((v) => typeof v === 'string')
        }
      }
    }
    const sort = SORTS.includes(saved.sort as Sort) ? (saved.sort as Sort) : 'relevance'
    return { history, filters, sort }
  } catch {
    return { history: [], filters: { ...NO_FILTERS }, sort: 'relevance' }
  }
}

export function writeSearch(memory: SearchMemory, storage: Store | null = local()): void {
  try {
    storage?.setItem(SEARCH_KEY, JSON.stringify(memory))
  } catch {
    // Storage full or blocked: the library still works, it just forgets.
  }
}

/** The history with `query` at the front, once (ignoring case and spacing), and no longer than HISTORY_MAX. */
export function withSearch(history: readonly string[], query: string): string[] {
  const q = query.trim().replace(/\s+/g, ' ')
  if (!q) return [...history]
  const key = q.toLowerCase()
  return [q, ...history.filter((h) => h.toLowerCase() !== key)].slice(0, HISTORY_MAX)
}

/** Two computers' histories together, this one's first. Used when a backup is imported. */
export function mergeHistory(here: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>()
  return [...here, ...incoming].filter((q) => {
    const key = q.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, HISTORY_MAX)
}
