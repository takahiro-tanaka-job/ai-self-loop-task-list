import { useRef, useState, type ChangeEvent } from 'react'
import { parseBackup } from '../store/backup'
import { exportBoard } from './exportBoard'
import { useBoardStore, type PersistedState } from '../store/boardStore'

type Message = { text: string; isError: boolean }
type Pending = { fileName: string; board: PersistedState }

const summary = (taskCount: number) => `タスク${taskCount}件`

export function BoardBackup() {
  const taskCount = useBoardStore((s) => s.tasks.length)
  const replaceBoard = useBoardStore((s) => s.replaceBoard)
  const [message, setMessage] = useState<Message | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const importButtonRef = useRef<HTMLButtonElement>(null)

  const exportFile = () => {
    exportBoard()
    setMessage({ text: `${summary(taskCount)}を書き出しました`, isError: false })
  }

  const readFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setPending(null)
    setMessage(null)
    const text = await file.text().catch(() => null)
    // Lets the same file be chosen again
    input.value = ''
    const result =
      text === null
        ? { ok: false as const, error: 'ファイルを開けませんでした' }
        : parseBackup(text)
    if (result.ok) {
      setPending({ fileName: file.name, board: result.board })
    } else {
      setMessage({ text: `「${file.name}」を読み込めません。${result.error}`, isError: true })
    }
  }

  const closeConfirm = () => {
    setPending(null)
    importButtonRef.current?.focus()
  }

  const confirmImport = () => {
    if (!pending) return
    const { tasks } = pending.board
    replaceBoard(pending.board)
    setMessage({ text: `${summary(tasks.length)}を読み込みました`, isError: false })
    closeConfirm()
  }

  return (
      <section className="backup" aria-label="データの書き出しと読み込み">
        <div className="backup-actions">
          <button type="button" onClick={exportFile} aria-label="データをファイルに書き出す">
            書き出す
          </button>
          <button
            ref={importButtonRef}
            type="button"
            onClick={() => fileRef.current?.click()}
            aria-label="ファイルからデータを読み込む"
          >
            読み込む
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            onChange={readFile}
            aria-label="読み込むファイル"
            hidden
          />
          <span
            className={message?.isError ? 'backup-message error' : 'backup-message'}
            role="status"
            aria-label="書き出しと読み込みの結果"
          >
            {message?.text}
          </span>
        </div>
        {pending && (
          <div
            className="backup-confirm"
            role="alertdialog"
            aria-label="読み込みの確認"
            aria-describedby="backup-confirm-text"
            onKeyDown={(e) => {
              if (e.key === 'Escape') closeConfirm()
            }}
          >
            <p id="backup-confirm-text">
              今のデータ（{summary(taskCount)}）を、「{pending.fileName}」の内容（
              {summary(pending.board.tasks.length)}
              ）に置き換えます。この操作は元に戻せません。
            </p>
            <div className="backup-actions">
              <button type="button" onClick={closeConfirm} autoFocus>
                キャンセル
              </button>
              <button type="button" className="danger" onClick={confirmImport}>
                置き換える
              </button>
            </div>
          </div>
        )}
      </section>
  )
}
