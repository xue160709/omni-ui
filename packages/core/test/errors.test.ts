import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { omniErrorCodes } from "../src/advanced"

describe("error code registry", () => {
  it("documents every registered OmniError code with a markdown anchor", () => {
    const docs = readFileSync(
      new URL("../../../docs/troubleshooting/error-codes.md", import.meta.url),
      "utf8"
    )

    for (const code of Object.values(omniErrorCodes)) {
      expect(docs, `${code} is missing from error-codes.md`).toMatch(
        new RegExp(`^### ${code}$`, "m")
      )
    }
  })
})
