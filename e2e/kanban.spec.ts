import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

const menuButton = (page: Page, title: string) =>
  page.getByRole('button', { name: `「${title}」のその他の操作` })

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

test('キーボードだけでタイトルを編集でき、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('編集前')
  await page.keyboard.press('Enter')

  await menuButton(page, '編集前').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem', { name: '「編集前」のタイトルを編集' })).toBeFocused()
  await page.keyboard.press('Enter')
  const input = page.getByLabel('「編集前」の新しいタイトル')
  await expect(input).toBeFocused()
  await input.fill('編集後')
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('column-todo').getByText('編集後')).toBeVisible()
  await expect(menuButton(page, '編集後')).toBeFocused()
  await page.reload()
  await expect(page.getByTestId('column-todo').getByText('編集後')).toBeVisible()
})

test('日本語の変換を確定する Enter では、タイトルの編集が終わらない', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('変換前')
  await page.keyboard.press('Enter')
  await page.getByTestId('column-todo').getByText('変換前').dblclick()
  const input = page.getByLabel('「変換前」の新しいタイトル')
  await input.fill('')

  // Playwright has no IME, so drive a real composition through Chromium's DevTools protocol
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '会議', selectionStart: 2, selectionEnd: 2 })
  await expect(input).toHaveValue('会議')
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 229,
  })
  await cdp.send('Input.insertText', { text: '会議' })
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('会議')

  await page.keyboard.press('Enter')
  await expect(input).toHaveCount(0)
  await expect(page.getByTestId('column-todo').getByText('会議')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('column-todo').getByText('会議')).toBeVisible()
})

test('ドラッグ＆ドロップで列を移動でき、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('ドラッグ')
  await page.keyboard.press('Enter')

  await page.getByTestId('column-todo').getByTestId('task-card').dragTo(page.getByTestId('column-done'))
  await expect(page.getByTestId('column-done').getByText('ドラッグ')).toBeVisible()
  await expect(page.getByTestId('column-todo').getByText('ドラッグ')).toHaveCount(0)

  await page.reload()
  await expect(page.getByTestId('column-done').getByText('ドラッグ')).toBeVisible()
})

test('WIP上限を超えると警告され、上限はリロード後も残る', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('DoingのWIP上限').fill('1')
  for (const title of ['作業A', '作業B']) {
    await page.getByLabel('新しいタスクのタイトル').fill(title)
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: `「${title}」をDoingへ進める` }).click()
  }

  const doing = page.getByTestId('column-doing')
  await expect(doing).toHaveClass(/over-limit/)
  await expect(doing.getByText('WIP上限（1）を超えています')).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('DoingのWIP上限')).toHaveValue('1')
  await expect(page.getByTestId('count-doing')).toHaveText('2 / 1')
})

test('キーボードだけで説明を書け、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('説明を書く')
  await page.keyboard.press('Enter')

  await menuButton(page, '説明を書く').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: '「説明を書く」の説明を開く' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('「説明を書く」の説明', { exact: true })).toBeFocused()
  await page.keyboard.type('受け入れ条件を3つ')
  await page.keyboard.press('Tab')

  await page.reload()
  await expect(page.getByText('説明あり')).toBeVisible()
  await menuButton(page, '説明を書く').click()
  await page.getByRole('menuitem', { name: '「説明を書く」の説明を開く' }).click()
  await expect(page.getByLabel('「説明を書く」の説明', { exact: true })).toHaveValue('受け入れ条件を3つ')
})

test('「説明あり」からキーボードだけで説明を開き、直して閉じられる', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('資料作成')
  await page.keyboard.press('Enter')
  await menuButton(page, '資料作成').click()
  await page.getByRole('menuitem', { name: '「資料作成」の説明を開く' }).click()
  await page.keyboard.type('3ページで')
  await page.keyboard.press('Tab')
  await page.reload()

  const openButton = page.getByRole('button', { name: '説明あり：「資料作成」の説明を開く' })
  const field = page.getByLabel('「資料作成」の説明', { exact: true })
  await openButton.focus()
  await page.keyboard.press('Enter')
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('3ページで')

  await page.keyboard.press('End')
  await page.keyboard.type('まとめる')
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('button', { name: '「資料作成」の説明を閉じる' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field).toHaveCount(0)
  await expect(openButton).toBeFocused()

  await page.reload()
  await openButton.click()
  await expect(field).toHaveValue('3ページでまとめる')

  // Emptying it by mouse removes the button without losing the keyboard position
  await field.fill('')
  await page.getByRole('button', { name: '「資料作成」の説明を閉じる' }).click()
  await expect(field).toHaveCount(0)
  await expect(openButton).toHaveCount(0)
  await expect(menuButton(page, '資料作成')).toBeFocused()
})

test('削除をキーボードで取り消せ、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  for (const title of ['一番目', '二番目']) {
    await page.getByLabel('新しいタスクのタイトル').fill(title)
    await page.keyboard.press('Enter')
  }
  await menuButton(page, '一番目').click()
  await page.getByRole('menuitem', { name: '「一番目」を削除' }).click()
  await expect(page.getByRole('status', { name: '通知' })).toHaveText(/「一番目」を削除しました/)

  await page.getByRole('button', { name: '元に戻す' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('task-card').first()).toContainText('一番目')
  await expect(menuButton(page, '一番目')).toBeFocused()

  await page.reload()
  await expect(page.getByTestId('task-card')).toHaveCount(2)
  await expect(page.getByTestId('task-card').first()).toContainText('一番目')
})

test('Done へ移動するとリードタイムが表示され、戻すと消える', async ({ page }) => {
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('計測する')
  await page.keyboard.press('Enter')
  await page.getByTestId('task-card').dragTo(page.getByTestId('column-done'))

  const done = page.getByTestId('column-done')
  await expect(done.getByText('リードタイム 1時間未満', { exact: true })).toBeVisible()
  await expect(page.getByTestId('average-lead-time')).toHaveText('1時間未満（1件）')

  await page.reload()
  await expect(done.getByText('リードタイム 1時間未満', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '「計測する」をDoingへ戻す' }).click()
  await expect(page.getByText(/リードタイム/)).toHaveCount(0)
})

const addTasks = async (page: Page, titles: string[]) => {
  for (const title of titles) {
    await page.getByLabel('新しいタスクのタイトル').fill(title)
    await page.keyboard.press('Enter')
  }
}

test('ドラッグ＆ドロップで狙った位置に並べ替えられ、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['一', '二', '三'])
  const todo = page.getByTestId('column-todo')
  const doing = page.getByTestId('column-doing')
  const card = (title: string) => page.getByTestId('task-card').filter({ hasText: title })
  const upperHalf = { targetPosition: { x: 20, y: 4 } }

  // Within the same column
  await card('三').dragTo(card('一'), upperHalf)
  await expect(todo.locator('.card-title')).toHaveText(['三', '一', '二'])

  // The arrow button adds to the end of the next column
  await page.getByRole('button', { name: '「二」をDoingへ進める' }).click()
  await page.getByRole('button', { name: '「三」をDoingへ進める' }).click()
  await expect(doing.locator('.card-title')).toHaveText(['二', '三'])

  // Between cards of another column, with a line at the drop position
  await card('一').hover()
  await page.mouse.down()
  await card('三').hover({ position: { x: 20, y: 4 } })
  await card('三').hover({ position: { x: 22, y: 5 } })
  await expect(card('三')).toHaveClass(/drop-before/)
  await page.mouse.up()
  await expect(doing.locator('.card-title')).toHaveText(['二', '一', '三'])
  await expect(page.locator('.drop-before, .drop-at-end')).toHaveCount(0)

  await page.reload()
  await expect(doing.locator('.card-title')).toHaveText(['二', '一', '三'])
})

test('キーボードだけで並べ替えられ、フォーカスが残り、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['一', '二', '三'])
  const titles = page.getByTestId('column-todo').locator('.card-title')

  const down = page.getByRole('button', { name: '「一」を下へ' })
  await down.focus()
  await page.keyboard.press('Enter')
  await expect(titles).toHaveText(['二', '一', '三'])
  await expect(down).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(titles).toHaveText(['二', '三', '一'])
  await expect(down).toBeFocused()

  await page.reload()
  await expect(titles).toHaveText(['二', '三', '一'])
})

test('キーボードだけで Done をアーカイブして取り消せ、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['残る', '一', '二'])
  for (const title of ['一', '二']) {
    await page.getByRole('button', { name: `「${title}」をDoingへ進める` }).click()
    await page.getByRole('button', { name: `「${title}」をDoneへ進める` }).click()
  }
  const doneTitles = page.getByTestId('column-done').locator('.card-title')
  const archive = page.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' })

  await archive.focus()
  await page.keyboard.press('Enter')
  await expect(doneTitles).toHaveCount(0)
  await expect(archive).toBeFocused()
  await page.getByRole('button', { name: '元に戻す' }).focus()
  await page.keyboard.press('Enter')
  await expect(doneTitles).toHaveText(['一', '二'])
  await expect(archive).toBeFocused()

  await page.keyboard.press('Enter')
  await page.reload()
  await expect(doneTitles).toHaveCount(0)
  await expect(page.getByTestId('archived-count')).toHaveText('アーカイブ済み 2件')
  await expect(page.getByTestId('average-lead-time')).toHaveText('1時間未満（2件）')
  await expect(page.getByTestId('column-todo').locator('.card-title')).toHaveText(['残る'])
})

test('幅768pxでもカードのボタンは1行に収まり、メニューは外側のクリックと Esc で閉じる', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 800 })
  await page.goto('./')
  await addTasks(page, ['狭い列'])
  await page.getByRole('button', { name: '「狭い列」をDoingへ進める' }).click()

  const buttons = page.getByTestId('task-card').getByRole('button')
  await expect(buttons).toHaveText(['↑', '↓', '←', '→', '…'])
  const tops = await buttons.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
  expect(new Set(tops).size).toBe(1)

  const menu = page.getByRole('menu')
  await menuButton(page, '狭い列').click()
  await expect(menu).toBeInViewport({ ratio: 1 })
  await page.getByRole('heading', { level: 1 }).click()
  await expect(menu).toHaveCount(0)

  await menuButton(page, '狭い列').click()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(menuButton(page, '狭い列')).toBeFocused()
})

test('キーワードで絞り込み、Esc とリロードで全件表示に戻る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['API 設計', '画面', 'API テスト'])
  await page.getByRole('button', { name: '「API テスト」をDoingへ進める' }).click()

  const titles = page.locator('.card-title')
  const search = page.getByLabel('タスクを検索')
  await search.fill('ａｐｉ')
  await expect(titles).toHaveText(['API 設計', 'API テスト'])
  await expect(page.getByRole('status', { name: '検索結果' })).toHaveText('2件見つかりました')
  await expect(page.getByTestId('count-todo')).toHaveText('2')

  await page.keyboard.press('Escape')
  await expect(titles).toHaveCount(3)
  await expect(search).toBeFocused()

  await search.fill('画面')
  await expect(titles).toHaveText(['画面'])
  await page.reload()
  await expect(search).toHaveValue('')
  await expect(titles).toHaveCount(3)
})

test('検索中にキーボードでタイトルを直しても、検索語を変えるまでカードが残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['API 設計', 'API テスト', '画面'])
  const titles = page.locator('.card-title')
  const search = page.getByLabel('タスクを検索')
  await search.fill('API')
  await page.getByRole('button', { name: '「API 設計」のその他の操作' }).press('Enter')
  await page.getByRole('menuitem', { name: '「API 設計」のタイトルを編集' }).press('Enter')
  const editor = page.getByLabel('「API 設計」の新しいタイトル')
  await editor.fill('データ設計')
  await editor.press('Enter')

  await expect(titles).toHaveText(['データ設計', 'API テスト'])
  await expect(page.getByRole('button', { name: '「データ設計」のその他の操作' })).toBeFocused()
  await expect(page.getByRole('status', { name: '検索結果' })).toHaveText(
    '1件見つかりました（ほかに編集したカード 1件を表示中）',
  )

  await search.fill('AP')
  await expect(titles).toHaveText(['API テスト'])
  await page.reload()
  await expect(titles).toHaveText(['データ設計', 'API テスト', '画面'])
})

test('書き出したファイルをキーボードで読み込むと、ボードが元に戻りリロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['残したい A', '残したい B'])
  await page.getByRole('button', { name: '「残したい B」をDoingへ進める' }).click()
  await page.getByLabel('DoingのWIP上限').fill('2')

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'ボードのデータをファイルに書き出す' }).press('Enter')
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^kanban-\d{4}-\d{2}-\d{2}\.json$/)
  const path = await file.path()

  // A new browser has nothing saved
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  await addTasks(page, ['消えてよい'])

  const importButton = page.getByRole('button', { name: 'ファイルからボードのデータを読み込む' })
  const chooseFile = async () => {
    const chooser = page.waitForEvent('filechooser')
    await importButton.press('Enter')
    await (await chooser).setFiles(path)
    await expect(page.getByRole('button', { name: 'キャンセル' })).toBeFocused()
  }
  await chooseFile()
  await page.keyboard.press('Escape')
  await expect(importButton).toBeFocused()
  await expect(page.locator('.card-title')).toHaveText(['消えてよい'])

  await chooseFile()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(importButton).toBeFocused()

  await page.reload()
  await expect(page.getByTestId('column-todo').locator('.card-title')).toHaveText(['残したい A'])
  await expect(page.getByTestId('column-doing').locator('.card-title')).toHaveText(['残したい B'])
  await expect(page.getByLabel('DoingのWIP上限')).toHaveValue('2')
})

test('キーボードだけで何階層でも子タスクを作れ、リロード後も親と子がすべて見える', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['親'])
  const card = (title: string) =>
    page.getByTestId('task-card').filter({ has: page.locator('.card-title', { hasText: new RegExp(`^${title}$`) }) })
  const addSubtask = async (parent: string, title: string) => {
    await menuButton(page, parent).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.getByLabel(`「${parent}」の子タスクのタイトル`)).toBeFocused()
    await page.keyboard.type(title)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await expect(menuButton(page, parent)).toBeFocused()
  }
  await addSubtask('親', '子')
  await addSubtask('子', '孫')
  await addSubtask('孫', 'ひ孫')
  await page.getByRole('button', { name: '「孫」をDoingへ進める' }).press('Enter')

  await page.reload()
  await expect(card('親').locator('.subtask-title')).toHaveText(['子', '孫', 'ひ孫'])
  await expect(card('親').locator('.status-badge')).toHaveText(['To Do', 'Doing', 'To Do'])
  await expect(card('ひ孫')).toContainText('親：親 › 子 › 孫')

  // Deleting a parent keeps its subtasks one level up
  await menuButton(page, '子').click()
  await page.getByRole('menuitem', { name: '「子」を削除' }).click()
  await expect(card('ひ孫')).toContainText('親：親 › 孫')
  await page.getByRole('button', { name: '元に戻す' }).click()
  await expect(card('ひ孫')).toContainText('親：親 › 子 › 孫')
})

test('キーボードだけでリスト画面に切り替えて階層を開閉でき、リロード後もリスト画面のまま', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['親', '別の親'])
  await menuButton(page, '親').click()
  await page.getByRole('menuitem', { name: '「親」に子タスクを追加' }).click()
  await page.keyboard.type('子')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: '「子」をDoingへ進める' }).click()

  await page.getByRole('link', { name: 'リスト' }).focus()
  await page.keyboard.press('Enter')
  const titles = page.locator('.tree-title')
  await expect(titles).toHaveText(['親', '子', '別の親'])
  await expect(page.getByRole('treeitem', { name: /^子/ })).toContainText('Doing')

  await page.getByRole('button', { name: 'すべて閉じる' }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('treeitem', { name: /親/ }).first()).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(titles).toHaveText(['親', '別の親'])
  await page.keyboard.press('ArrowRight')
  await expect(titles).toHaveText(['親', '子', '別の親'])

  await page.reload()
  await expect(titles).toHaveText(['親', '子', '別の親'])
  await page.goBack()
  await expect(page.getByTestId('column-doing').getByTestId('task-card')).toHaveCount(1)
})

test('着手から完了までのサイクルタイムがリードタイムと並んで表示され、リロード後も残る', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-05T09:00:00') })
  await page.goto('./')
  await page.getByLabel('新しいタスクのタイトル').fill('計測する')
  await page.keyboard.press('Enter')

  // Waits over 3 days in To Do, then takes over 2 days in Doing, with a reload in between
  await page.clock.setSystemTime(new Date('2026-01-08T10:00:00'))
  await page.getByRole('button', { name: '「計測する」をDoingへ進める' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('column-doing').getByText('計測する')).toBeVisible()
  await page.reload()
  await page.clock.setSystemTime(new Date('2026-01-10T11:00:00'))
  await page.getByRole('button', { name: '「計測する」をDoneへ進める' }).focus()
  await page.keyboard.press('Enter')

  await page.reload()
  const done = page.getByTestId('column-done')
  await expect(done.getByTestId('task-card')).toContainText('リードタイム 5日')
  await expect(done.getByTestId('task-card')).toContainText('サイクルタイム 2日')
  await expect(page.getByTestId('average-lead-time')).toHaveText('5日（1件）')
  await expect(page.getByTestId('average-cycle-time')).toHaveText('2日（1件）')
})

test('平均を直近30日と全期間で見比べられ、日がたつと直近から外れる', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T09:00:00') })
  await page.goto('./')
  const finish = async (title: string, finishAt: string) => {
    await page.getByLabel('新しいタスクのタイトル').fill(title)
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: `「${title}」をDoingへ進める` }).click()
    await page.clock.setSystemTime(new Date(finishAt))
    await page.getByRole('button', { name: `「${title}」をDoneへ進める` }).click()
  }
  await finish('以前', '2026-01-11T10:00:00')
  await page.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' }).click()
  await page.clock.setSystemTime(new Date('2026-02-20T09:00:00'))
  await finish('最近', '2026-02-22T10:00:00')

  await page.reload()
  const averages = page.getByRole('table', { name: '完了したタスクの平均' })
  await expect(averages.getByRole('columnheader')).toHaveText(['直近30日', '全期間'])
  const lead = averages.getByRole('row', { name: '平均リードタイム' }).getByRole('cell')
  const cycle = averages.getByRole('row', { name: '平均サイクルタイム' }).getByRole('cell')
  await expect(lead).toHaveText(['2日（1件）', '6日（2件）'])
  await expect(cycle).toHaveText(['2日（1件）', '6日（2件）'])

  // Without a reload, the task leaves the recent average once 30 days have passed
  await page.clock.fastForward(31 * 24 * 60 * 60 * 1000)
  await expect(lead).toHaveText(['0件', '6日（2件）'])
})

test('キーボードでカードを動かすと、列と位置が読み上げ用の領域に出て、しばらくすると消える', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['一', '二', '三'])
  const result = page.getByRole('status', { name: '移動結果' })
  await expect(result).toBeEmpty()

  await page.getByRole('button', { name: '「一」を下へ' }).focus()
  await page.keyboard.press('Enter')
  await expect(result).toHaveText('「一」を To Do の 2/3 番目に移動しました')
  await page.keyboard.press('Enter')
  await expect(result).toHaveText('「一」を To Do の 3/3 番目に移動しました')

  await page.getByRole('button', { name: '「一」をDoingへ進める' }).focus()
  await page.keyboard.press('Enter')
  await expect(result).toHaveText('「一」を Doing の 1/1 番目に移動しました')
  await expect(result).toBeEmpty({ timeout: 10_000 })

  await page.getByTestId('task-card').filter({ hasText: '二' }).dragTo(page.getByTestId('column-doing'))
  await expect(result).toHaveText(/^「二」を Doing の [12]\/2 番目に移動しました$/)
  await page.reload()
  await expect(result).toBeEmpty()
})

test('Doing で3日たったカードが、開いたままの画面でもリロード後も「滞留」と表示される', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-05T09:00:00') })
  await page.goto('./')
  await addTasks(page, ['止まる作業', '未着手'])
  await page.getByRole('button', { name: '「止まる作業」をDoingへ進める' }).focus()
  await page.keyboard.press('Enter')

  const card = page.getByTestId('column-doing').getByTestId('task-card')
  await expect(card).toContainText('着手から 1時間未満')
  await page.clock.fastForward('50:00:00')
  await expect(card).toContainText('着手から 2日')
  await expect(card).not.toContainText('滞留')
  await page.clock.fastForward('24:00:00')
  await expect(card).toContainText('滞留 着手から 3日')
  await expect(page.getByTestId('column-todo').getByTestId('task-card')).not.toContainText('着手から')

  await page.reload()
  await expect(card).toContainText('滞留 着手から 3日')
  await page.getByRole('button', { name: '「止まる作業」をDoneへ進める' }).click()
  await expect(page.getByTestId('column-done').getByTestId('task-card')).not.toContainText('滞留')
})

test('キーボードだけで滞留とみなす日数を変えられ、リロード後も残る', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-05T09:00:00') })
  await page.goto('./')
  await addTasks(page, ['小さい作業'])
  await page.getByRole('button', { name: '「小さい作業」をDoingへ進める' }).click()
  await page.clock.fastForward('25:00:00')

  const card = page.getByTestId('column-doing').getByTestId('task-card')
  await expect(card).toContainText('着手から 1日')
  await expect(card).not.toContainText('滞留')

  await page.getByLabel('DoingのWIP上限').focus()
  await page.keyboard.press('Tab')
  const days = page.getByLabel('Doingで滞留とみなす日数')
  await expect(days).toBeFocused()
  await expect(days).toHaveValue('3')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(days).toHaveValue('1')
  await expect(card).toContainText('滞留 着手から 1日')

  await page.reload()
  await expect(days).toHaveValue('1')
  await expect(card).toContainText('滞留 着手から 1日')

  await days.focus()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await expect(card).not.toContainText('滞留')
  await page.reload()
  await expect(days).toHaveValue('')
  await expect(card).toContainText('着手から 1日')
  await expect(card).not.toContainText('滞留')
})

test('キーボードだけでアーカイブの一覧を開いて1件戻せ、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['一', '二'])
  for (const title of ['一', '二']) {
    await page.getByRole('button', { name: `「${title}」をDoingへ進める` }).click()
    await page.getByRole('button', { name: `「${title}」をDoneへ進める` }).click()
  }
  await page.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' }).click()
  await page.reload()

  const doneCards = page.getByTestId('column-done').getByTestId('task-card')
  const toggle = page.getByTestId('archived-count')
  await expect(doneCards).toHaveCount(0)
  await toggle.focus()
  await page.keyboard.press('Enter')
  const items = page.getByRole('list', { name: 'アーカイブ済みのタスク' }).getByRole('listitem')
  await expect(items).toHaveCount(2)
  await expect(items.first()).toContainText('二')

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '「二」をDoneへ戻す' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '「一」をDoneへ戻す' })).toBeFocused()
  await expect(doneCards).toContainText('二')
  await expect(toggle).toHaveText('アーカイブ済み 1件')

  await page.reload()
  await expect(doneCards).toHaveCount(1)
  await expect(doneCards).toContainText('二')
  await expect(toggle).toHaveText('アーカイブ済み 1件')
})

test('キーボードだけで直下の子タスクだけの表示に切り替えて戻れ、リロード後も同じ表示のまま', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['親', '別の親'])
  const addSubtasks = async (parent: string, titles: string[]) => {
    await menuButton(page, parent).click()
    await page.getByRole('menuitem', { name: `「${parent}」に子タスクを追加` }).click()
    for (const title of titles) {
      await page.getByLabel(`「${parent}」の子タスクのタイトル`).fill(title)
      await page.keyboard.press('Enter')
    }
    await page.keyboard.press('Escape')
  }
  await addSubtasks('親', ['子1', '子2'])
  await addSubtasks('子2', ['孫'])
  await page.getByRole('button', { name: '「子2」をDoingへ進める' }).click()

  const cardTitles = page.locator('.card-title')
  const current = page.locator('.board-scope [aria-current]')
  await expect(cardTitles).toHaveCount(5)
  const link = page.getByRole('link', { name: '「親」の子タスクだけを表示' })
  await link.focus()
  await page.keyboard.press('Enter')
  await expect(cardTitles).toHaveText(['子1', '子2'])
  await expect(page.getByText('孫', { exact: true })).toHaveCount(0)
  await expect(current).toHaveText('親')
  await expect(current).toBeFocused()

  await page.getByLabel('「親」の新しい子タスクのタイトル').fill('子3')
  await page.keyboard.press('Enter')
  await page.reload()
  await expect(cardTitles).toHaveText(['子1', '子3', '子2'])

  await page.getByRole('link', { name: '「子2」の子タスクだけを表示' }).focus()
  await page.keyboard.press('Enter')
  await expect(cardTitles).toHaveText(['孫'])
  await page.goBack()
  await expect(cardTitles).toHaveText(['子1', '子3', '子2'])

  await page.getByRole('link', { name: 'すべてのタスク' }).focus()
  await page.keyboard.press('Enter')
  await expect(cardTitles).toHaveCount(6)
  await expect(link).toBeFocused()
})

test('キーボードだけで優先度を付けられ、並び順は変わらず、リロード後とリスト画面でも見える', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['普通の仕事', '急ぎの仕事'])
  await menuButton(page, '急ぎの仕事').focus()
  await page.keyboard.press('Enter')
  const high = page.getByRole('menuitemradio', { name: '「急ぎの仕事」の優先度を高にする' })
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
  await expect(high).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menuButton(page, '急ぎの仕事')).toBeFocused()

  const card = page.getByTestId('task-card').filter({ hasText: '急ぎの仕事' })
  await expect(card.getByText('優先度：高')).toBeVisible()
  await page.reload()
  await expect(card.getByText('優先度：高')).toBeVisible()
  await expect(page.locator('.card-title')).toHaveText(['普通の仕事', '急ぎの仕事'])

  await page.getByRole('link', { name: 'リスト' }).click()
  await expect(
    page.getByRole('treeitem').filter({ hasText: '急ぎの仕事' }).getByText('優先度：高'),
  ).toBeVisible()
})

test('保存容量がいっぱいだと知らせ、書き出せる。空きができると保存し直す', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['保存済み'])
  // Really use up the quota: fill it with ever smaller pieces until not one more fits
  await page.evaluate(() => {
    for (let size = 4 * 1024 * 1024, i = 0; size >= 1; ) {
      try {
        localStorage.setItem(`filler-${i}`, 'x'.repeat(size))
        i++
      } catch {
        size = Math.floor(size / 2)
      }
    }
  })
  const alert = page.getByRole('alert', { name: '保存の状態' })
  await expect(alert).toBeEmpty()

  await addTasks(page, ['まだ保存できていない'])
  await expect(page.locator('.card-title')).toHaveText(['保存済み', 'まだ保存できていない'])
  await expect(alert).toContainText('保存できませんでした')

  const exportButton = page.getByRole('button', { name: '今の内容を書き出す' })
  await exportButton.focus()
  const downloading = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  const file = await readFile(await (await downloading).path(), 'utf8')
  expect(file).toContain('まだ保存できていない')

  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('filler-')) localStorage.removeItem(key)
    }
  })
  await page.getByRole('button', { name: '「保存済み」をDoingへ進める' }).click()
  await expect(alert).toBeEmpty()
  await expect(exportButton).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('column-todo').getByText('まだ保存できていない')).toBeVisible()
  await expect(page.getByTestId('column-doing').getByText('保存済み')).toBeVisible()
})

test('キーボードだけで既存のタスクを別の親の下へ移せ、子も一緒に移り、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['大きな目標', '作業'])
  await menuButton(page, '作業').click()
  await page.getByRole('menuitem', { name: '「作業」に子タスクを追加' }).click()
  await page.keyboard.type('細かい作業')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(menuButton(page, '作業')).toBeFocused()

  await page.keyboard.press('Enter')
  // The last item is "delete"; this one is just above it
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowUp')
  await expect(page.getByRole('menuitem', { name: '「作業」の親を変更' })).toBeFocused()
  await page.keyboard.press('Enter')
  const select = page.getByRole('combobox', { name: '「作業」の新しい親' })
  await expect(select).toBeFocused()
  await expect(select.getByRole('option')).toHaveText(['親なし', '大きな目標'])
  await page.keyboard.press('ArrowDown')
  await expect(select.locator('option:checked')).toHaveText('大きな目標')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(menuButton(page, '作業')).toBeFocused()

  const parents = page.locator('.card .card-parents')
  await expect(parents).toHaveText(['親：大きな目標', '親：大きな目標 › 作業'])
  await expect(page.locator('.card-title')).toHaveText(['大きな目標', '作業', '細かい作業'])
  await page.reload()
  await expect(parents).toHaveText(['親：大きな目標', '親：大きな目標 › 作業'])
})

test('キーボードで親を Done にすると残っている子の件数が出て、子を終えると消える', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['親の仕事'])
  await menuButton(page, '親の仕事').click()
  await page.getByRole('menuitem', { name: '「親の仕事」に子タスクを追加' }).click()
  await page.keyboard.type('残りの仕事')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  // The focus comes back a frame later; moving on before that would send Enter to the menu
  await expect(menuButton(page, '親の仕事')).toBeFocused()

  const finish = async (title: string) => {
    for (const column of ['Doing', 'Done']) {
      await page.getByRole('button', { name: `「${title}」を${column}へ進める` }).focus()
      await page.keyboard.press('Enter')
    }
  }
  await finish('親の仕事')
  const parent = page.getByTestId('column-done').getByTestId('task-card').filter({ hasText: '子タスク 0/1 完了' })
  await expect(parent.getByText('未完了の子タスク 1件')).toBeVisible()
  await expect(page.getByRole('status', { name: '移動結果' })).toContainText('未完了の子タスクが 1件あります')
  await page.reload()
  await expect(parent.getByText('未完了の子タスク 1件')).toBeVisible()

  await finish('残りの仕事')
  await expect(page.getByTestId('column-done').getByTestId('task-card')).toHaveCount(2)
  await expect(page.getByText(/^未完了の子タスク/)).toHaveCount(0)
})

test('キーボードだけでリスト画面から状態を変えられ、ボードの件数と WIP 上限にも反映され、リロード後も残る', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['設計する', '実装する'])
  await page.getByRole('button', { name: '「設計する」をDoingへ進める' }).click()
  await page.getByLabel('DoingのWIP上限').fill('1')
  await page.keyboard.press('Tab')

  await page.getByRole('link', { name: 'リスト' }).click()
  await page.getByRole('treeitem', { name: '設計する' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('treeitem', { name: '実装する' })).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const doing = page.getByRole('button', { name: '「実装する」をDoingにする' })
  await expect(doing).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(doing).toHaveAttribute('aria-pressed', 'true')
  await expect(doing).toBeFocused()

  await page.reload()
  await expect(doing).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('link', { name: 'ボード' }).click()
  const column = page.getByTestId('column-doing')
  await expect(column.locator('.card-title')).toHaveText(['設計する', '実装する'])
  await expect(column).toContainText('WIP上限（1）を超えています')
  await expect(column.getByText('着手から')).toHaveCount(2)
})

test('キーボードで列を移動してもフォーカスがカードに残り、続けて Done まで進められる', async ({ page }) => {
  await page.goto('./')
  for (const title of ['続けて進める', '残るタスク']) {
    await page.getByLabel('新しいタスクのタイトル').fill(title)
    await page.keyboard.press('Enter')
  }
  await page.getByRole('button', { name: '「続けて進める」をDoingへ進める' }).focus()

  // Holding Enter moves the card only once
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(page.getByTestId('column-doing').getByText('続けて進める')).toBeVisible()
  await expect(page.getByRole('button', { name: '「続けて進める」をDoneへ進める' })).toBeFocused()

  await page.keyboard.press('Space')
  await expect(page.getByTestId('column-done').getByText('続けて進める')).toBeVisible()
  await expect(page.getByRole('button', { name: '「続けて進める」をDoingへ戻す' })).toBeFocused()

  await page.reload()
  await expect(page.getByTestId('column-done').getByText('続けて進める')).toBeVisible()
  await expect(page.getByTestId('column-todo').getByText('残るタスク')).toBeVisible()
})

test('検索でアーカイブ済みにも一致すると件数が出て、リスト画面からキーボードだけで一覧へたどれる', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 500 })
  await page.goto('./')
  await addTasks(page, ['前に終えた設計', '前に終えた実装'])
  for (const title of ['前に終えた設計', '前に終えた実装']) {
    await page.getByRole('button', { name: `「${title}」をDoingへ進める` }).click()
    await page.getByRole('button', { name: `「${title}」をDoneへ進める` }).click()
  }
  await page.getByRole('button', { name: 'Doneのタスクをすべてアーカイブ' }).click()
  // A board that is taller than the screen
  await addTasks(page, ['残り1', '残り2', '残り3', '残り4', '残り5', '残り6', '残り7', '残り8'])
  await page.getByRole('link', { name: 'リスト' }).click()
  await page.reload()

  await page.getByLabel('タスクを検索').focus()
  await page.keyboard.insertText('設計')
  await expect(page.getByRole('status', { name: '検索結果' })).toHaveText(
    '一致するタスクはありません（ほかにアーカイブ済み 1件）',
  )
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'アーカイブ済みの一覧を見る' })).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(page).toHaveURL(/#board$/)
  await expect(page.getByTestId('archived-count')).toBeFocused()
  const items = page.getByRole('list', { name: 'アーカイブ済みのタスク' }).getByRole('listitem')
  await expect(items).toHaveCount(1)
  await expect(items).toContainText('前に終えた設計')
  await expect(items).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '「前に終えた設計」をDoneへ戻す' })).toBeFocused()
})

test('狭い画面でも「追加」ボタンが1行のまま列に収まり、キーボードで追加できる', async ({ page }) => {
  await page.goto('./')
  await addTasks(page, ['親のタスク'])
  const form = page.locator('.add-form')
  const button = form.getByRole('button', { name: '追加' })
  const input = form.getByRole('textbox')

  const expectFits = async () => {
    await page.setViewportSize({ width: 1024, height: 800 })
    const oneLine = (await button.boundingBox())!
    // 721px is the narrowest three-column board, 720px the widest single column
    for (const width of [1024, 900, 768, 760, 721, 720, 375, 320]) {
      await page.setViewportSize({ width, height: 800 })
      const column = (await page.getByTestId('column-todo').boundingBox())!
      const inputBox = (await input.boundingBox())!
      const box = (await button.boundingBox())!
      const at = `幅${width}px`
      expect(box.x + box.width, at).toBeLessThanOrEqual(column.x + column.width - 12 + 0.5)
      expect(box.height, at).toBeCloseTo(oneLine.height, 0)
      expect(box.width, at).toBeCloseTo(oneLine.width, 0)
      expect(box.x, at).toBeGreaterThanOrEqual(inputBox.x + inputBox.width)
      expect(inputBox.width, at).toBeGreaterThan(100)
      const overflow = await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(overflow, at).toBe(0)
    }
  }
  await expectFits()

  // The same form adds subtasks when the board shows one parent's subtasks
  await menuButton(page, '親のタスク').click()
  await page.getByRole('menuitem', { name: '「親のタスク」に子タスクを追加' }).click()
  await page.getByLabel('「親のタスク」の子タスクのタイトル').fill('最初の子')
  await page.keyboard.press('Enter')
  await page.getByRole('link', { name: '「親のタスク」の子タスクだけを表示' }).click()
  await expect(form.getByPlaceholder('新しい子タスク')).toBeVisible()
  await expectFits()

  await page.setViewportSize({ width: 760, height: 800 })
  await input.focus()
  await page.keyboard.insertText('狭い画面で追加')
  await page.keyboard.press('Tab')
  await expect(button).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('column-todo').getByText('狭い画面で追加')).toBeVisible()
})
