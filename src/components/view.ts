import { useSyncExternalStore } from 'react'

export type View = 'board' | 'list'

// The board narrowed down to the direct subtasks of one task
export const scopeHref = (parentId: string) => `#board/${encodeURIComponent(parentId)}`

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

const readHash = () => window.location.hash

// What is shown lives in the URL, so it survives a reload and works with the back button
export const useHash = () => useSyncExternalStore(subscribe, readHash)

export const viewOf = (hash: string): View => (hash === '#list' ? 'list' : 'board')
