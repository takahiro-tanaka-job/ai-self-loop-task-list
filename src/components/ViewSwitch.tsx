import type { View } from './view'

const VIEWS: { view: View; text: string }[] = [
  { view: 'board', text: 'ボード' },
  { view: 'list', text: 'リスト' },
]

export function ViewSwitch({ view }: { view: View }) {
  return (
    <nav className="view-switch" aria-label="画面の切り替え">
      {VIEWS.map((v) => (
        <a key={v.view} href={`#${v.view}`} aria-current={v.view === view ? 'page' : undefined}>
          {v.text}
        </a>
      ))}
    </nav>
  )
}
