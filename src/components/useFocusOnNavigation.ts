import { useEffect, useRef } from 'react'
import { findTaskElement } from './findTask'

// A link that was followed disappears with the old page, so move the focus to the title of the
// opened task or, going up, to the task that was left
export const useFocusOnNavigation = (openId: string | null) => {
  const previous = useRef(openId)
  useEffect(() => {
    const leftId = previous.current
    if (leftId === openId) return
    previous.current = openId
    const left = leftId === null ? null : findTaskElement(leftId)
    const target =
      left?.querySelector<HTMLElement>('.task-link') ??
      document.querySelector<HTMLElement>('.task-page h2')
    target?.focus()
  }, [openId])
}
