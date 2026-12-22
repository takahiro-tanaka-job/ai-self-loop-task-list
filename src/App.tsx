import { BoardBackup } from './components/BoardBackup'
import { Column } from './components/Column'
import { SearchBox } from './components/SearchBox'
import { TaskTree } from './components/TaskTree'
import { UndoToast } from './components/UndoToast'
import { ViewSwitch } from './components/ViewSwitch'
import { useView } from './components/view'
import { STATUSES, useBoardStore } from './store/boardStore'

export function App() {
  const boardRevision = useBoardStore((s) => s.boardRevision)
  const view = useView()
  return (
    <main className="app">
      <h1>AI Self-Loop Kanban</h1>
      <BoardBackup />
      <ViewSwitch view={view} />
      <SearchBox />
      {view === 'list' ? (
        <TaskTree key={boardRevision} />
      ) : (
        <div className="board" key={boardRevision}>
          {STATUSES.map((status) => (
            <Column key={status} status={status} />
          ))}
        </div>
      )}
      <UndoToast />
    </main>
  )
}
