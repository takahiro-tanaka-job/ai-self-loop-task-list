// Mirror every GitHub Issue (body, labels, state and comments) into loop/issues/
// so the requirement history is kept in Git. Run by .github/workflows/issues-sync.yml.
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const OUT_DIR = 'loop/issues'

const q = (v) => (v === null || v === undefined ? 'null' : JSON.stringify(v))

export function renderIssue(issue, comments, subIssues = []) {
  const labels = issue.labels.map((l) => (typeof l === 'string' ? l : l.name))
  const lines = [
    '---',
    `number: ${issue.number}`,
    `title: ${q(issue.title)}`,
    `state: ${issue.state}`,
    `state_reason: ${q(issue.state_reason)}`,
    `labels: [${labels.map(q).join(', ')}]`,
    `author: ${q(issue.user?.login)}`,
    `created_at: ${q(issue.created_at)}`,
    `updated_at: ${q(issue.updated_at)}`,
    `closed_at: ${q(issue.closed_at)}`,
    `parent: ${issue.parent_number ?? 'null'}`,
    `sub_issues: [${subIssues.map((i) => i.number).join(', ')}]`,
    `url: ${q(issue.html_url)}`,
    '---',
    '',
    `# #${issue.number} ${issue.title}`,
    '',
    (issue.body ?? '').trim() || '（本文なし）',
    '',
  ]
  if (issue.parent_number) lines.push(`親 Issue：[#${issue.parent_number}](${issue.parent_number}.md)`, '')
  if (subIssues.length > 0) {
    lines.push('## 子 Issue', '')
    for (const c of subIssues) lines.push(`- [${c.state === 'closed' ? 'x' : ' '}] [#${c.number}](${c.number}.md) ${c.title}`)
    lines.push('')
  }
  if (comments.length > 0) {
    lines.push('## コメント', '')
    for (const c of comments) {
      lines.push(`### ${c.user?.login ?? 'unknown'}（${c.created_at}）`, '', (c.body ?? '').trim(), '')
    }
  }
  return lines.join('\n')
}

export function renderIndex(issues) {
  const rows = [...issues]
    .sort((a, b) => a.number - b.number)
    .map((i) => {
      const labels = i.labels.map((l) => (typeof l === 'string' ? l : l.name)).join(', ')
      const parent = i.parent_number ? `#${i.parent_number}` : ''
      return `| [#${i.number}](${i.number}.md) | ${i.title.replaceAll('|', '\\|')} | ${i.state} | ${labels} | ${parent} |`
    })
  return [
    '# Issue の写し',
    '',
    'GitHub Issue の内容（本文・ラベル・状態・コメント）を自動で写したものです。正本は GitHub Issue で、このフォルダは `.github/workflows/issues-sync.yml` が更新します。手で編集しないでください。',
    '',
    '| Issue | タイトル | 状態 | ラベル | 親 |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
}

async function api(path) {
  const res = await fetch(`https://api.github.com/${path}`, {
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  })
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return res.json()
}

async function all(path) {
  const items = []
  for (let page = 1; ; page++) {
    const sep = path.includes('?') ? '&' : '?'
    const batch = await api(`${path}${sep}per_page=100&page=${page}`)
    items.push(...batch)
    if (batch.length < 100) return items
  }
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY
  const owner = repo.split('/')[0]
  // Only the repository owner's issues are requests; others (the repo is public) are not mirrored
  const issues = (await all(`repos/${repo}/issues?state=all`)).filter(
    (i) => !i.pull_request && i.user?.login === owner,
  )
  for (const i of issues) {
    const m = i.parent_issue_url?.match(/\/issues\/(\d+)$/)
    // Only record a parent that is itself an owner's issue (mirrored here)
    i.parent_number = m && issues.some((p) => p.number === Number(m[1])) ? Number(m[1]) : null
  }
  await mkdir(OUT_DIR, { recursive: true })
  const keep = new Set(['README.md'])
  for (const issue of issues) {
    const comments = issue.comments > 0 ? await all(`repos/${repo}/issues/${issue.number}/comments`) : []
    const subIssues =
      issue.sub_issues_summary?.total > 0
        ? (await all(`repos/${repo}/issues/${issue.number}/sub_issues`)).filter((c) => c.user?.login === owner)
        : []
    const name = `${issue.number}.md`
    keep.add(name)
    await writeFile(join(OUT_DIR, name), renderIssue(issue, comments, subIssues))
  }
  // Issues deleted on GitHub disappear from the mirror too
  for (const f of await readdir(OUT_DIR)) if (!keep.has(f)) await rm(join(OUT_DIR, f))
  await writeFile(join(OUT_DIR, 'README.md'), renderIndex(issues))
  console.log(`synced ${issues.length} issues`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
