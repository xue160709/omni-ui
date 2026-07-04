import { readdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"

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
      if (info.isFile() && fullPath.endsWith(".js")) {
        await rewriteFile(fullPath)
      }
    })
  )
}

async function rewriteFile(filePath) {
  const source = await readFile(filePath, "utf8")
  const rewritten = source.replace(
    /((?:from\s*|import\s*\(\s*|import\s*)["'])(\.[^"']+)(["'])/g,
    (match, prefix, specifier, suffix) => {
      const nextSpecifier = appendJsExtension(specifier)
      return nextSpecifier === specifier ? match : `${prefix}${nextSpecifier}${suffix}`
    }
  )

  if (rewritten !== source) {
    await writeFile(filePath, rewritten)
  }
}

function appendJsExtension(specifier) {
  const suffixMatch = specifier.match(/([?#].*)$/)
  const suffix = suffixMatch?.[1] ?? ""
  const pathname = suffix ? specifier.slice(0, -suffix.length) : specifier

  if (path.posix.extname(pathname)) return specifier
  return `${pathname}.js${suffix}`
}
