import { BoardBackup } from './components/BoardBackup'
import { Column } from './components/Column'
import { SearchBox } from './components/SearchBox'
import { UndoToast } from './components/UndoToast'
import { STATUSES, useBoardStore } from './store/boardStore'

export function App() {
  const boardRevision = useBoardStore((s) => s.boardRevision)
  return (
    <main className="app">
      <h1>AI Self-Loop Kanban</h1>
      <BoardBackup />
      <SearchBox />
      <div className="board" key={boardRevision}>
        {STATUSES.map((status) => (
          <Column key={status} status={status} />
        ))}
      </div>
      <UndoToast />
    </main>
  )
}
