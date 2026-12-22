import { useSyncExternalStore } from 'react'

const MINUTE = 60_000

const subscribe = (onChange: () => void) => {
  const timer = setInterval(onChange, MINUTE)
  // Timers may be paused while the tab is hidden, so catch up when it is shown again
  document.addEventListener('visibilitychange', onChange)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onChange)
  }
}

// Rounded down, so the value stays the same between renders within a minute
const currentMinute = () => Math.floor(Date.now() / MINUTE) * MINUTE

// The current time to the minute; re-renders the component as time passes
export const useNow = () => useSyncExternalStore(subscribe, currentMinute)
