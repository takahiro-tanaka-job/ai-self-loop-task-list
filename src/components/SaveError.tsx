import { exportBoard } from './exportBoard'
import { useSaveStatus } from '../store/saveStatus'

export function SaveError() {
  const failed = useSaveStatus((s) => s.failed)
  // The alert is always on the page, so screen readers notice when the text appears in it
  return (
    <div className={failed ? 'save-error' : undefined}>
      <span role="alert" aria-label="保存の状態">
        {failed &&
          '保存できませんでした。このままページを閉じると、保存できていない変更が消えます。ファイルに書き出して残してください。'}
      </span>
      {failed && (
        <button type="button" onClick={exportBoard}>
          今の内容を書き出す
        </button>
      )}
    </div>
  )
}
