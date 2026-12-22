import { create } from 'zustand'
import type { StateStorage } from 'zustand/middleware'

// Whether the last attempt to save the board failed. Kept apart from the board's own store,
// because every change to that one is another attempt to save.
export const useSaveStatus = create<{ failed: boolean }>()(() => ({ failed: false }))

// localStorage that reports a failed save instead of throwing in the middle of an action.
// It is looked up on each call, since only reaching for it throws when the browser blocks it.
export const reportingStorage: StateStorage = {
  getItem: (name) => window.localStorage.getItem(name),
  setItem: (name, value) => {
    let failed = false
    try {
      window.localStorage.setItem(name, value)
    } catch {
      failed = true
    }
    useSaveStatus.setState({ failed })
  },
  removeItem: (name) => window.localStorage.removeItem(name),
}
