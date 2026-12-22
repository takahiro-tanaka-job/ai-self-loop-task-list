import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'
import { DEFAULT_WIP_LIMITS, useBoardStore } from './store/boardStore'

beforeEach(() => {
  localStorage.clear()
  useBoardStore.setState({ tasks: [], wipLimits: DEFAULT_WIP_LIMITS, lastDeleted: null })
})
afterEach(() => cleanup())
