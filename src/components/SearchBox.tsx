import { useRef } from 'react'
import { isImeKey } from './ime'
import { useBoardStore } from '../store/boardStore'
import { isInScope, type ScopeId } from '../store/scope'
import { isShown, matchesQuery } from '../store/search'
import type { View } from './view'

export function SearchBox({ scopeId, view }: { scopeId: ScopeId; view: View }) {
  const tasks = useBoardStore((s) => s.tasks)
  const archived = useBoardStore((s) => s.archived)
  const query = useBoardStore((s) => s.query)
  const keptIds = useBoardStore((s) => s.keptIds)
  const setQuery = useBoardStore((s) => s.setQuery)
  const setRevealingArchived = useBoardStore((s) => s.setRevealingArchived)
  const inputRef = useRef<HTMLInputElement>(null)
  const inScope = tasks.filter((t) => isInScope(t, scopeId))
  const count = inScope.filter((t) => matchesQuery(t, query)).length
  const keptCount = inScope.filter((t) => isShown(t, { query, keptIds })).length - count
  const searching = query.trim() !== ''
  const archivedCount = searching
    ? archived.filter((t) => isInScope(t, scopeId) && matchesQuery(t, query)).length
    : 0
  const others = [
    keptCount > 0 && `編集したカード ${keptCount}件を表示中`,
    archivedCount > 0 && `アーカイブ済み ${archivedCount}件`,
  ].filter(Boolean)

  const clear = () => {
    setQuery('')
    inputRef.current?.focus()
  }

  const showArchived = () => {
    // Only the board has the archived list
    if (view === 'list') window.location.hash = '#board'
    setRevealingArchived(true)
  }

  return (
    <div className="search" role="search">
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          // While composing Japanese text, Escape only cancels the conversion
          if (e.key === 'Escape' && !isImeKey(e)) clear()
        }}
        placeholder="タイトルと説明から検索"
        aria-label="タスクを検索"
      />
      {query && (
        <button type="button" onClick={clear} aria-label="検索をクリア">
          クリア
        </button>
      )}
      <span className="search-result" role="status" aria-label="検索結果">
        {searching &&
          (count > 0 ? `${count}件見つかりました` : '一致するタスクはありません')}
        {others.length > 0 && `（ほかに${others.join('、')}）`}
      </span>
      {archivedCount > 0 && (
        <button type="button" onClick={showArchived}>
          アーカイブ済みの一覧を見る
        </button>
      )}
    </div>
  )
}
