import type { Task } from './boardStore'

// Ignore case and full-width/half-width differences
const normalize = (text: string) => text.normalize('NFKC').toLowerCase()

// True when the title and description together contain every word of the query
export const matchesQuery = (task: Pick<Task, 'title' | 'description'>, query: string) => {
  const text = normalize(`${task.title}\n${task.description}`)
  return normalize(query)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

// What decides which tasks a search shows
export type Search = {
  query: string
  // Tasks that stopped matching because they were edited; they stay until the query changes
  keptIds: string[]
}

export const isShown = (task: Task, { query, keptIds }: Search) =>
  matchesQuery(task, query) || keptIds.includes(task.id)
