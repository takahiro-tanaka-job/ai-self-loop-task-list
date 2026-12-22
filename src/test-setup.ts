import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'
import { DEFAULT_STALLED_AFTER_DAYS, DEFAULT_WIP_LIMITS, useBoardStore } from './store/boardStore'

// jsdom has no layout, so it does not implement scrolling
Element.prototype.scrollIntoView = () => {}

beforeEach(() => {
  localStorage.clear()
  window.location.hash = ''
  useBoardStore.setState({
    tasks: [],
    archived: [],
    wipLimits: DEFAULT_WIP_LIMITS,
    stalledAfterDays: DEFAULT_STALLED_AFTER_DAYS,
    lastDeleted: null,
    lastArchived: null,
    lastMoved: null,
    query: '',
    keptIds: [],
    revealingArchived: false,
    collapsedIds: [],
  })
})
afterEach(() => cleanup())
