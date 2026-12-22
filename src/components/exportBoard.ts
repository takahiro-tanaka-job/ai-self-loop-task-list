import { backupFileName, serializeBoard } from '../store/backup'
import { useBoardStore } from '../store/boardStore'

// Downloads everything that is saved as a file
export const exportBoard = () => {
  const blob = new Blob([serializeBoard(useBoardStore.getState())], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = backupFileName(new Date())
  link.click()
  // Revoking at once can cancel the download in some browsers
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
