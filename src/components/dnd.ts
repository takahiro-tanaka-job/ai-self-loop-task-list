// Custom MIME type so drops from outside the board (text, files) are ignored
export const TASK_DRAG_TYPE = 'application/x-kanban-task-id'

export type CardBox = { id: string; top: number; height: number }

// The card a drop at height y goes before, or null for the end of the column
export const dropBeforeId = (cards: CardBox[], y: number) =>
  cards.find((c) => y < c.top + c.height / 2)?.id ?? null
