import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach } from 'vitest'
import { useBoardStore } from './store/boardStore'

beforeEach(() => {
  localStorage.clear()
  useBoardStore.setState({ tasks: [] })
})
afterEach(() => cleanup())
