import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import path from "node:path"
import ts from "typescript"

const roots = process.argv.slice(2)

if (roots.length === 0) {
  console.error("Usage: node scripts/fix-esm-extensions.mjs <dist-dir> [...]")
  process.exit(1)
}

for (const root of roots) {
  await rewriteDirectory(path.resolve(root))
}

async function rewriteDirectory(directory) {
  const entries = await readdir(directory)
  await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(directory, entry)
      const info = await stat(fullPath)
      if (info.isDirectory()) {
        await rewriteDirectory(fullPath)
        return
      }
      if (info.isFile() && (fullPath.endsWith(".js") || fullPath.endsWith(".d.ts"))) {
        await rewriteFile(fullPath)
      }
    })
  )
}

async function rewriteFile(filePath) {
  const source = await readFile(filePath, "utf8")
  const tree = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest)
  const edits = []
  function visit(node) {
    let literal
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) literal = node.moduleSpecifier
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) literal = node.argument.literal
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) literal = node.arguments[0]
    if (literal && ts.isStringLiteral(literal) && /^\.\.?\//.test(literal.text)) {
      const next = appendJsExtension(literal.text, filePath)
      if (next !== literal.text) edits.push([literal.getStart(tree) + 1, literal.end - 1, next])
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  let rewritten = source
  for (const [start, end, next] of edits.reverse()) {
    rewritten = rewritten.slice(0, start) + next + rewritten.slice(end)
  }

  if (rewritten !== source) {
    await writeFile(filePath, rewritten)
  }
}

function appendJsExtension(specifier, filePath) {
  const suffixMatch = specifier.match(/([?#].*)$/)
  const suffix = suffixMatch?.[1] ?? ""
  const pathname = suffix ? specifier.slice(0, -suffix.length) : specifier

  if (/\.(?:[cm]?js|json|css)$/.test(pathname)) return specifier
  const target = path.resolve(path.dirname(filePath), pathname)
  if (existsSync(target + ".js")) return `${pathname}.js${suffix}`
  if (existsSync(path.join(target, "index.js"))) return `${pathname}/index.js${suffix}`
  throw new Error(`Cannot resolve ${specifier} from ${filePath}`)
}
