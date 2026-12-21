import { expect, test } from '@playwright/test'

test('タスクを追加・移動し、リロード後も保持される', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('E2Eのタスク')
  await page.getByRole('button', { name: '追加' }).click()
  await expect(page.getByTestId('column-todo').getByText('E2Eのタスク')).toBeVisible()

  await page.getByRole('button', { name: '「E2Eのタスク」をDoingへ進める' }).click()
  await page.getByRole('button', { name: '「E2Eのタスク」をDoneへ進める' }).click()
  await expect(page.getByTestId('column-done').getByText('E2Eのタスク')).toBeVisible()

  await page.reload()
  await expect(page.getByTestId('column-done').getByText('E2Eのタスク')).toBeVisible()
})
