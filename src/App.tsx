import { Board } from './components/Board'
import { BoardBackup } from './components/BoardBackup'
import { MoveAnnouncer } from './components/MoveAnnouncer'
import { SearchBox } from './components/SearchBox'
import { TaskTree } from './components/TaskTree'
import { UndoToast } from './components/UndoToast'
import { ViewSwitch } from './components/ViewSwitch'
import { scopeHref, useHash, viewOf } from './components/view'
import { useBoardStore } from './store/boardStore'

export function App() {
  const boardRevision = useBoardStore((s) => s.boardRevision)
  const tasks = useBoardStore((s) => s.tasks)
  const archived = useBoardStore((s) => s.archived)
  const hash = useHash()
  const view = viewOf(hash)
  // Null for an unknown task, e.g. after another board was read in: then every task is shown
  const scope = [...tasks, ...archived].find((t) => scopeHref(t.id) === hash) ?? null
  return (
    <main className="app">
      <h1>AI Self-Loop Kanban</h1>
      <BoardBackup />
      <ViewSwitch view={view} />
      <SearchBox scopeId={scope?.id ?? null} view={view} />
      {view === 'list' ? (
        <TaskTree key={boardRevision} />
      ) : (
        <Board scope={scope} />
      )}
      <MoveAnnouncer />
      <UndoToast />
    </main>
  )
}
