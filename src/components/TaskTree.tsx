import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { STATUS_LABELS, useBoardStore } from '../store/boardStore'
import {
  buildHierarchy,
  countProgress,
  pruneTree,
  treeRows,
  type TaskNode,
  type TreeRow,
} from '../store/hierarchy'
import { isShown } from '../store/search'
import { OpenSubtasks } from './OpenSubtasks'
import { PriorityBadge } from './PriorityBadge'
import { StatusBadge } from './StatusBadge'
import { StatusSwitch } from './StatusSwitch'

const isOnBoard = (node: TaskNode): boolean => !node.archived || node.children.some(isOnBoard)

const parentIds = (nodes: TaskNode[]): string[] =>
  nodes.flatMap((n) => (n.children.length > 0 ? [n.task.id, ...parentIds(n.children)] : []))

const NOTHING_COLLAPSED: ReadonlySet<string> = new Set()

export function TaskTree() {
  const tasks = useBoardStore((s) => s.tasks)
  const archived = useBoardStore((s) => s.archived)
  const query = useBoardStore((s) => s.query)
  const keptIds = useBoardStore((s) => s.keptIds)
  const collapsedIds = useBoardStore((s) => s.collapsedIds)
  const setCollapsedIds = useBoardStore((s) => s.setCollapsedIds)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const treeId = useId()
  const treeRef = useRef<HTMLDivElement>(null)

  const all = buildHierarchy(tasks, archived).tree
  // Archived tasks stay visible while something in the same tree is still on the board
  const onBoard = all.filter(isOnBoard)
  const total = countProgress(onBoard).total
  const hiddenCount = tasks.length + archived.length - total
  // A search opens everything, so no match is hidden inside a collapsed task
  const searching = query.trim() !== ''
  const isMatch = (node: TaskNode) => !node.archived && isShown(node.task, { query, keptIds })
  const nodes = searching ? pruneTree(onBoard, isMatch) : onBoard
  const collapsed = searching ? NOTHING_COLLAPSED : new Set(collapsedIds)
  const rows = treeRows(nodes, collapsed)
  // Tab enters the tree at one row; the arrow keys move from there
  const tabStop = rows.find((r) => r.node.task.id === focusedId) ?? rows[0]

  const setCollapsed = (id: string, collapse: boolean) =>
    setCollapsedIds(collapse ? [...collapsedIds, id] : collapsedIds.filter((c) => c !== id))

  const focusRow = (id: string | null | undefined) => {
    const elements = treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []
    ;[...elements].find((el) => el.dataset.taskId === id)?.focus()
  }

  const onKeyDown = (e: KeyboardEvent, row: TreeRow) => {
    // Keys pressed on a status button belong to that button
    if (e.target !== e.currentTarget) return
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const { id } = row.node.task
    const index = rows.indexOf(row)
    const canToggle = !searching && row.node.children.length > 0
    const isCollapsed = collapsed.has(id)
    const actions: Record<string, () => void> = {
      ArrowDown: () => focusRow(rows[index + 1]?.node.task.id),
      ArrowUp: () => focusRow(rows[index - 1]?.node.task.id),
      Home: () => focusRow(rows[0].node.task.id),
      End: () => focusRow(rows[rows.length - 1].node.task.id),
      ArrowRight: () => {
        if (isCollapsed) setCollapsed(id, false)
        else if (row.node.children.length > 0) focusRow(row.node.children[0].task.id)
      },
      ArrowLeft: () => {
        if (canToggle && !isCollapsed) setCollapsed(id, true)
        else focusRow(row.parentId)
      },
      Enter: () => canToggle && setCollapsed(id, !isCollapsed),
      ' ': () => canToggle && setCollapsed(id, !isCollapsed),
    }
    if (!Object.hasOwn(actions, e.key)) return
    e.preventDefault()
    actions[e.key]()
  }

  return (
    <section className="task-list" aria-label="リスト">
      <div className="task-list-header">
        <h2>
          すべてのタスク <span className="count">{total}</span>
        </h2>
        {!searching && (
          <div className="task-list-actions">
            <button type="button" onClick={() => setCollapsedIds([])}>
              すべて開く
            </button>
            <button type="button" onClick={() => setCollapsedIds(parentIds(onBoard))}>
              すべて閉じる
            </button>
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="task-list-note">表示するタスクはありません</p>
      ) : (
        <div className="tree" role="tree" aria-label="タスクの階層" ref={treeRef}>
          {rows.map((row) => {
            const { task, archived: isArchived, children } = row.node
            const isParent = children.length > 0
            const isCollapsed = collapsed.has(task.id)
            const tabIndex = row === tabStop ? 0 : -1
            const infoId = `${treeId}-${task.id}`
            const { done, total: below } = countProgress(children)
            return (
              <div
                key={task.id}
                role="treeitem"
                aria-labelledby={infoId}
                aria-level={row.level}
                aria-posinset={row.position}
                aria-setsize={row.siblingCount}
                aria-expanded={isParent ? !isCollapsed : undefined}
                className={searching && !isMatch(row.node) ? 'tree-row context' : 'tree-row'}
                style={{ paddingLeft: `${(row.level - 1) * 20 + 4}px` }}
                data-task-id={task.id}
                tabIndex={tabIndex}
                onFocus={() => setFocusedId(task.id)}
                onKeyDown={(e) => onKeyDown(e, row)}
              >
                <span
                  className={isParent && !searching ? 'tree-toggle clickable' : 'tree-toggle'}
                  aria-hidden="true"
                  onClick={() => isParent && !searching && setCollapsed(task.id, !isCollapsed)}
                >
                  {isParent && (isCollapsed ? '▸' : '▾')}
                </span>
                {/* Names the row, so the status buttons are not read out with every row */}
                <span className="tree-info" id={infoId}>
                  <span className="tree-title">{task.title}</span>
                  <PriorityBadge priority={task.priority} />
                  {isArchived ? (
                    <StatusBadge status={task.status} archived />
                  ) : (
                    <span className="visually-hidden">{STATUS_LABELS[task.status]}</span>
                  )}
                  {isParent && !searching && (
                    <span className="tree-progress">
                      子タスク {done}/{below} 完了
                    </span>
                  )}
                  {/* A search leaves out subtasks, so the count would be wrong */}
                  {!searching && <OpenSubtasks task={task} nodes={children} />}
                </span>
                {!isArchived && <StatusSwitch task={task} tabIndex={tabIndex} />}
              </div>
            )
          })}
        </div>
      )}
      {hiddenCount > 0 && (
        <p className="task-list-note">
          階層ごとアーカイブ済みの {hiddenCount}件は表示していません
        </p>
      )}
    </section>
  )
}
