import { HOME_HREF, type View } from './view'

const VIEWS: { view: View; text: string; href: string }[] = [
  { view: 'overview', text: '全体', href: HOME_HREF },
  { view: 'list', text: 'リスト', href: '#list' },
]

export function ViewSwitch({ view }: { view: View }) {
  return (
    <nav className="view-switch" aria-label="画面の切り替え">
      {VIEWS.map((v) => (
        <a key={v.view} href={v.href} aria-current={v.view === view ? 'page' : undefined}>
          {v.text}
        </a>
      ))}
    </nav>
  )
}
