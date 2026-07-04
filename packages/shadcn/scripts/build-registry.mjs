import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(__dirname, "..")
const repoRoot = path.resolve(packageRoot, "../..")
const registryRoot = path.join(packageRoot, "registry")
const outputRoots = [
  path.join(repoRoot, "apps/demo-todo/public/r"),
  path.join(repoRoot, "public/r"),
]

const source = JSON.parse(await readFile(path.join(registryRoot, "registry.json"), "utf8"))

const index = {
  $schema: source.$schema,
  name: source.name,
  homepage: source.homepage,
  items: source.items.map(({ files: _files, ...item }) => item),
}

for (const outputRoot of outputRoots) {
  await mkdir(outputRoot, { recursive: true })
  await writeFile(path.join(outputRoot, "index.json"), `${JSON.stringify(index, null, 2)}\n`)
}

for (const item of source.items) {
  const files = await Promise.all(
    item.files.map(async (file) => ({
      ...file,
      content: await readFile(path.join(packageRoot, file.path), "utf8"),
    }))
  )

  for (const outputRoot of outputRoots) {
    await writeFile(
      path.join(outputRoot, `${item.name}.json`),
      `${JSON.stringify({ ...item, files }, null, 2)}\n`
    )
  }
}

console.log(
  `Built ${source.items.length} registry items in ${outputRoots
    .map((outputRoot) => path.relative(repoRoot, outputRoot))
    .join(", ")}`
)
