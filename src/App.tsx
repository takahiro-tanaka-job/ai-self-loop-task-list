import { BoardBackup } from './components/BoardBackup'
import { MoveAnnouncer } from './components/MoveAnnouncer'
import { Overview } from './components/Overview'
import { SaveError } from './components/SaveError'
import { SearchBox } from './components/SearchBox'
import { TaskPage } from './components/TaskPage'
import { TaskTree } from './components/TaskTree'
import { UndoToast } from './components/UndoToast'
import { useFocusOnNavigation } from './components/useFocusOnNavigation'
import { ViewSwitch } from './components/ViewSwitch'
import { taskHref, useHash, viewOf } from './components/view'
import { useBoardStore } from './store/boardStore'

export function App() {
  const boardRevision = useBoardStore((s) => s.boardRevision)
  const tasks = useBoardStore((s) => s.tasks)
  const searching = useBoardStore((s) => s.query.trim() !== '')
  const hash = useHash()
  const view = viewOf(hash)
  // Undefined for an unknown task, e.g. after another board was read in: then the overview shows
  const opened = tasks.find((t) => taskHref(t.id) === hash)
  useFocusOnNavigation(opened?.id ?? null)

  return (
    <main className="app">
      <SaveError />
      <header className="app-header">
        <h1>AI Self-Loop Kanban</h1>
        <ViewSwitch view={view} />
        <SearchBox />
      </header>
      {searching || view === 'list' ? (
        <TaskTree key={boardRevision} />
      ) : opened ? (
        <TaskPage key={`${boardRevision}-${opened.id}`} task={opened} />
      ) : (
        <Overview key={boardRevision} />
      )}
      <BoardBackup />
      <MoveAnnouncer />
      <UndoToast />
    </main>
  )
}
