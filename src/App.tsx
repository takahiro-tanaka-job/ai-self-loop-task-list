import { Column } from './components/Column'
import { STATUSES } from './store/boardStore'

export function App() {
  return (
    <main className="app">
      <h1>AI Self-Loop Kanban</h1>
      <div className="board">
        {STATUSES.map((status) => (
          <Column key={status} status={status} />
        ))}
      </div>
    </main>
  )
}
