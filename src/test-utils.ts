import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

export const menuButton = (title: string) =>
  screen.getByRole('button', { name: `「${title}」のその他の操作` })

export const chooseFromMenu = async (user: UserEvent, title: string, item: string) => {
  await user.click(menuButton(title))
  await user.click(screen.getByRole('menuitem', { name: item }))
}
