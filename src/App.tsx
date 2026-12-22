import { Column } from './components/Column'
import { SearchBox } from './components/SearchBox'
import { UndoToast } from './components/UndoToast'
import { STATUSES } from './store/boardStore'

export function App() {
  return (
    <main className="app">
      <h1>AI Self-Loop Kanban</h1>
      <SearchBox />
      <div className="board">
        {STATUSES.map((status) => (
          <Column key={status} status={status} />
        ))}
      </div>
      <UndoToast />
    </main>
  )
}
