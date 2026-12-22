import { useSyncExternalStore } from 'react'

export type View = 'overview' | 'list'

export const HOME_HREF = '#board'

// The page of one task
export const taskHref = (id: string) => `#board/${encodeURIComponent(id)}`

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

const readHash = () => window.location.hash

// What is shown lives in the URL, so it survives a reload and works with the back button
export const useHash = () => useSyncExternalStore(subscribe, readHash)

export const viewOf = (hash: string): View => (hash === '#list' ? 'list' : 'overview')
