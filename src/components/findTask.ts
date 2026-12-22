// The card on the board or the row in the list that shows the task
export const findTaskElement = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-task-id]')].find(
    (el) => el.dataset.taskId === id,
  )
