/** テンプレートの作者の痕跡を派生プロジェクトから除く。初期設定の最後に project-init が呼ぶ。 */
import { spawnSync } from "node:child_process"
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { display, root } from "./walk.ts"

export type CleanupOptions = {
  apply?: boolean
  check?: boolean
  force?: boolean
  owner?: string
  repo?: string
  name?: string
  copyright?: string
}
export type Replacement = { from: string; to: string; count: number }
export type TransformResult = {
  text: string
  replaced: Replacement[]
  removed: string[]
  residual: string[]
}
export type Change = { file: string; result: TransformResult }

// 検査対象の文字列は自己検出を避けるため、分割・Unicode エスケープで保持する。
const TEMPLATE_OWNER = "shiratama" + "644"
const TEMPLATE_NAME = "TEMPLATE_" + "REPO"
const TEMPLATE_PACKAGE = "template" + "-repo"
const EXAMPLE = "\uFF08\u4F8B\uFF09"
const SOURCE_LABEL = "\u5F62\u5F0F\u306E\u51FA\u5178"
const INIT_PLAN = "docs/planning/INIT_PLAN.md"
const INIT_STATE = "docs/planning/INIT_STATE.md"
// 承認記録は計画ハッシュと作業記憶を保つため除外する。除去 CLI 自身は検査対象に含める。
const EXCLUDED = new Set([
  INIT_PLAN,
  INIT_STATE,
  ".env",
  ".agent/settings.local.json",
  ".claude/settings.local.json",
])
const EXCLUDED_PREFIXES = ["secrets/", ".agent/agent-memory/", ".claude/projects/"]
const EXCLUDED_DIRS = new Set([
  ".git",
  ".tmp",
  ".arena",
  "node_modules",
  ".setup-backup",
  ".cache",
  "dist",
  "build",
  "coverage",
])
// 行頭のプレースホルダだけを対象にする。手順書中の言及は残す。
const PLACEHOLDER = new RegExp(
  `^(?:[ \\t]*(?:[-*+]|\\d+\\.)[ \\t]*(?:\\*\\*[^*]+\\*\\*:[ \\t]*)?)?${EXAMPLE}`,
)
const DATE_PLACEHOLDER = new RegExp("20" + "XX-XX-XX")
const SOURCE_NOTE = new RegExp(`^>[ \\t]*\\*\\*${SOURCE_LABEL}\\*\\*`)
const SOURCE_LINK = /^>[ \t]*<https?:\/\/[^>]+>[ \t]*$/

export function parseRemote(url: string): { owner: string; repo: string } | null {
  const trimmed = url.trim()
  if (!/^(https?:\/\/|ssh:\/\/|git:\/\/|git@)/.test(trimmed)) return null
  const cleaned = trimmed.replace(/\/$/, "").replace(/\.git$/, "")
  const match = cleaned.match(/[:/]([^/:]+)\/([^/]+)$/)
  return match ? { owner: match[1], repo: match[2] } : null
}

export function toPackageName(value: string): string {
  const name = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
  return name || "project"
}

export function replacementTable(
  owner: string,
  repo: string,
  copyright: string,
  name = repo,
  packageName = toPackageName(name),
): Array<[string, string]> {
  return [
    [`${TEMPLATE_OWNER}/${TEMPLATE_NAME}`, `${owner}/${repo}`],
    [TEMPLATE_NAME, name],
    [TEMPLATE_OWNER, owner],
    ["Shirat" + "ama", copyright],
    [TEMPLATE_PACKAGE, packageName],
  ]
}

function removableSourceBlock(lines: string[], index: number): number {
  let next = index + 1
  while (next < lines.length && /^>[ \t]*$/.test(lines[next])) next++
  return SOURCE_LINK.test(lines[next] ?? "") ? next : index
}

function residualTraces(text: string, table: Array<[string, string]>): string[] {
  // 置換先に元文字列が含まれる正当な名前まで残存とみなさない。同一置換だけは除去不能なので検出する。
  const found = table
    .filter(([from, to]) => from === to && text.includes(from))
    .map(([from]) => from)
  const lines = text.split("\n")
  if (lines.some((line) => PLACEHOLDER.test(line) || DATE_PLACEHOLDER.test(line)))
    found.push("プレースホルダ")
  if (lines.some((line) => SOURCE_NOTE.test(line))) found.push("出典")
  return [...new Set(found)]
}

export function transform(text: string, table: Array<[string, string]>): TransformResult {
  const lines = text.split("\n")
  const kept: string[] = []
  const removed: string[] = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (PLACEHOLDER.test(line) || DATE_PLACEHOLDER.test(line)) {
      removed.push(line)
      continue
    }
    if (SOURCE_NOTE.test(line)) {
      const end = removableSourceBlock(lines, index)
      removed.push(...lines.slice(index, end + 1))
      index = end
      continue
    }
    kept.push(line)
  }
  let out = kept.join("\n")
  const replaced: Replacement[] = []
  for (const [from, to] of table) {
    if (from === to || !out.includes(from)) continue
    const count = out.split(from).length - 1
    out = out.split(from).join(to)
    replaced.push({ from, to, count })
  }
  return { text: out, replaced, removed, residual: residualTraces(out, table) }
}

function gitOutput(base: string, args: string[]): string | null {
  const result = spawnSync("git", args, { cwd: base, encoding: "utf8" })
  return result.status === 0 ? result.stdout.trim() : null
}

function git(base: string, ...args: string[]): string {
  return gitOutput(base, args) ?? ""
}

export function isTemplateRepo(base = root): boolean {
  const remote = parseRemote(git(base, "remote", "get-url", "origin"))
  if (
    remote?.owner.toLowerCase() === TEMPLATE_OWNER &&
    remote.repo.toLowerCase() === TEMPLATE_NAME.toLowerCase()
  )
    return true
  const readme = join(base, "README.md")
  if (!existsSync(readme)) return false
  return readFileSync(readme, "utf8").split("\n")[0].trim() === `# ${TEMPLATE_NAME}`
}

function isBinary(path: string): boolean {
  return readFileSync(path).includes(0)
}

function isExcluded(name: string): boolean {
  if (EXCLUDED.has(name) || name.startsWith(".env.")) return true
  if (EXCLUDED_PREFIXES.some((prefix) => name.startsWith(prefix))) return true
  return name.split("/").some((part) => EXCLUDED_DIRS.has(part))
}

/** 追跡済みと未追跡のテキストファイルを、無視ファイル・除外ファイルを除いて列挙する。 */
export function scannableFiles(base = root): string[] {
  const output = gitOutput(base, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
  if (output === null) throw new Error("git ls-files を実行できません")
  const names = new Set(output.split("\0").filter(Boolean))
  return [...names]
    .filter((name) => !isExcluded(name))
    .map((name) => join(base, name))
    .filter((path) => existsSync(path) && lstatSync(path).isFile())
    .filter((path) => !isBinary(path))
}

export function collectChanges(base = root, table: Array<[string, string]>): Change[] {
  const rows: Change[] = []
  for (const path of scannableFiles(base)) {
    const result = transform(readFileSync(path, "utf8"), table)
    if (result.replaced.length > 0 || result.removed.length > 0 || result.residual.length > 0)
      rows.push({ file: display(path, base), result })
  }
  return rows
}

function fail(message: string): number {
  console.error(`NG: ${message}`)
  return 1
}

function printChanges(rows: Change[]): { replaced: number; removed: number; residual: number } {
  let replaced = 0
  let removed = 0
  let residual = 0
  for (const { file, result } of rows) {
    console.log(file)
    for (const item of result.replaced) {
      console.log(`  置換: ${item.from} -> ${item.to}（${item.count} 件）`)
      replaced += item.count
    }
    for (const line of result.removed) {
      console.log(`  削除: ${line}`)
      removed++
    }
    for (const trace of result.residual) {
      console.log(`  残存: ${trace}`)
      residual++
    }
  }
  return { replaced, removed, residual }
}

function readPackageName(base: string): string | undefined {
  const path = join(base, "package.json")
  if (!existsSync(path)) return undefined
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    if (typeof value === "object" && value !== null && "name" in value) {
      const name = value.name
      return typeof name === "string" ? name : undefined
    }
  } catch {
    return undefined
  }
  return undefined
}

function resolveNames(base: string, options: CleanupOptions, repo: string) {
  const name = options.name ?? repo
  const currentPackage = readPackageName(base)
  const packageName =
    options.name || !currentPackage || currentPackage === TEMPLATE_PACKAGE
      ? toPackageName(name)
      : currentPackage
  return { name, packageName }
}

export function runCleanup(base = root, options: CleanupOptions = {}): number {
  const top = gitOutput(base, ["rev-parse", "--show-toplevel"])
  if (!top || resolve(top) !== resolve(base))
    return fail("Git リポジトリのルートで実行してください")
  if (options.apply && options.check) return fail("--apply と --check は同時に指定できません")
  if (isTemplateRepo(base) && !options.force)
    return fail(
      `このリポジトリはテンプレート本体（${TEMPLATE_OWNER}/${TEMPLATE_NAME}）です。` +
        "派生プロジェクトで実行してください（--force で上書き）",
    )
  if (options.apply && !options.force && !existsSync(join(base, INIT_PLAN)))
    return fail(
      `初期設定が完了していません（${INIT_PLAN} が無い）。` +
        "project-init の最後に実行してください（--force で上書き）",
    )
  const remote = parseRemote(git(base, "remote", "get-url", "origin"))
  const owner = options.owner ?? remote?.owner
  const repo = options.repo ?? remote?.repo
  if (!owner || !repo)
    return fail(
      "owner/repo を解決できません。リモートを確認するか --owner / --repo を指定してください",
    )
  if (options.force) console.warn("警告: --force でガードを無効化しています")
  const names = resolveNames(base, options, repo)
  const table = replacementTable(
    owner,
    repo,
    options.copyright ?? owner,
    names.name,
    names.packageName,
  )
  let rows: Change[]
  let fileCount: number
  try {
    rows = collectChanges(base, table)
    fileCount = scannableFiles(base).length
  } catch (error) {
    return fail(error instanceof Error ? error.message : "ファイルを検査できません")
  }
  if (rows.length === 0) {
    console.log(`OK: 作者の痕跡はありません（${fileCount} ファイルを検査）`)
    return 0
  }
  console.log(
    `== ${options.apply ? "実行" : options.check ? "検査" : "ドライラン（--apply で実行）"}`,
  )
  const totals = printChanges(rows)
  if (options.apply) {
    for (const { file, result } of rows) writeFileSync(join(base, file), result.text)
    console.log(
      `${totals.residual > 0 ? "適用" : "OK"}: ${rows.length} ファイル、置換 ${totals.replaced} 件・削除 ${totals.removed} 行を除去しました`,
    )
    if (totals.residual > 0)
      return fail(`置換後も ${totals.residual} 件の痕跡が残っています。置換先を変更してください`)
    return 0
  }
  const residual = totals.residual > 0 ? `・残存 ${totals.residual} 件` : ""
  const summary = `${rows.length} ファイルに痕跡があります（置換 ${totals.replaced} 件・削除 ${totals.removed} 行${residual}）`
  if (options.check) return fail(summary)
  console.log(`${totals.residual > 0 ? "対象" : "OK"}: ${summary}（--apply で実行）`)
  return 0
}

/** check.ts から使う。テンプレート本体だけは対象外とする。 */
export function checkCleanup(base = root): number {
  if (isTemplateRepo(base)) {
    console.log("OK: テンプレート本体のため、痕跡除去ゲートを skip します")
    return 0
  }
  return runCleanup(base, { apply: false, check: true, force: false })
}

export function cleanupOptions(argv: string[]): CleanupOptions {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag)
    const candidate = index >= 0 ? argv[index + 1] : undefined
    return candidate && !candidate.startsWith("--") ? candidate : undefined
  }
  return {
    apply: argv.includes("--apply"),
    check: argv.includes("--check"),
    force: argv.includes("--force"),
    owner: value("--owner"),
    repo: value("--repo"),
    name: value("--name"),
    copyright: value("--copyright"),
  }
}

if (import.meta.main) process.exit(runCleanup(root, cleanupOptions(process.argv)))
