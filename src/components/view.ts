import { useSyncExternalStore } from 'react'

export type View = 'board' | 'list'

// The view lives in the URL, so it survives a reload and works with the back button
const readView = (): View => (window.location.hash === '#list' ? 'list' : 'board')

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

export const useView = () => useSyncExternalStore(subscribe, readView)
