import { useRef } from 'react'
import { isImeKey } from './ime'
import { useBoardStore } from '../store/boardStore'
import { isInScope, type ScopeId } from '../store/scope'
import { isShown, matchesQuery } from '../store/search'

export function SearchBox({ scopeId }: { scopeId: ScopeId }) {
  const tasks = useBoardStore((s) => s.tasks)
  const query = useBoardStore((s) => s.query)
  const keptIds = useBoardStore((s) => s.keptIds)
  const setQuery = useBoardStore((s) => s.setQuery)
  const inputRef = useRef<HTMLInputElement>(null)
  const inScope = tasks.filter((t) => isInScope(t, scopeId))
  const count = inScope.filter((t) => matchesQuery(t, query)).length
  const keptCount = inScope.filter((t) => isShown(t, { query, keptIds })).length - count

  const clear = () => {
    setQuery('')
    inputRef.current?.focus()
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
        {query.trim() &&
          (count > 0 ? `${count}件見つかりました` : '一致するタスクはありません')}
        {keptCount > 0 && `（ほかに編集したカード ${keptCount}件を表示中）`}
      </span>
    </div>
  )
}
