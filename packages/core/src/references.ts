import type { InteractionObject, InteractionSnapshot } from "./types"

/** A virtual record and its rendered row represent one business entity. Keep distinct rows ambiguous. */
export function preferRenderedEntities(objects: InteractionObject[]): InteractionObject[] {
  const key = (object: InteractionObject) => JSON.stringify([object.entity?.type, object.entity?.id])
  const rendered = new Set(objects
    .filter(object => object.entity && object.source === "registered_group")
    .map(key))
  return objects.filter(object =>
    !object.entity || object.source !== "registered_object" || !rendered.has(key(object))
  )
}

const digits: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

// Read a whole numeral. Unsupported forms must never resolve to a shorter valid prefix.
export function parseOrdinalNumber(text: string): number | undefined {
  if (/^\d+$/.test(text)) {
    const index = Number(text)
    return Number.isSafeInteger(index) && index > 0 ? index : undefined
  }
  if (/^[一二两三四五六七八九]$/.test(text)) return digits[text]
  const tens = text.match(/^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/)
  return tens ? (digits[tens[1]] ?? 1) * 10 + (digits[tens[2]] ?? 0) : undefined
}

/** “把第十条排到第一位” names row ten. The rank belongs to the result, not the selector.
 * Keep malformed/compound destinations distinguishable from sentences without a move. */
export function splitReorderDestination(text: string) {
  if (!text.includes("第")) return
  const verb = /(?:排列|排|放置|放|移动|移|挪动|挪|调整|调)\s*(?:到|至|在)\s*第\s*(?=[0-9零〇一二两三四五六七八九十百千万亿])/.exec(text)
  if (!verb) return
  const tail = text.slice(verb.index + verb[0].length)
  const rank = /^([0-9零〇一二两三四五六七八九十百千万亿]+)\s*(?:个?位置|位|名|条|项|行|个)?(?:吧|一下)?[。！!\s]*$/.exec(tail)
  return { source: text.slice(0, verb.index), position: rank ? parseOrdinalNumber(rank[1]) : undefined }
}

export function extractOrdinal(text: string): number | undefined {
  if (!text.includes("第")) return undefined
  const move = splitReorderDestination(text)
  if (move && !move.position) return undefined
  if (move) text = move.source
  const ordinal = /第\s*([0-9零〇一二两三四五六七八九十百千万亿]+)/
  const match = ordinal.exec(text)
  if (!match) return undefined
  const rest = text.slice(match.index + match[0].length)
  if (ordinal.test(rest)) return undefined
  if (/^\s*(?:[.．点、,，和及至到～~-])\s*[0-9零〇一二两三四五六七八九十百千万亿]/.test(rest)) return undefined
  return parseOrdinalNumber(match[1])
}

export function hasUnsupportedOrdinal(text: string): boolean {
  if (!/第\s*[0-9零〇一二两三四五六七八九十百千万亿]/.test(text)) return false
  const move = splitReorderDestination(text)
  if (move) return !move.position || hasUnsupportedOrdinal(move.source)
  const compact = text.replace(/\s+/g, "")
  // A position within a subset, or a number inside a title, is not an absolute row index.
  if (/(?:已|未|待)完成的?(?:任务|事项|条目|待办|记录|项目|第)/.test(compact) ||
      /第[0-9零〇一二两三四五六七八九十百千万亿]+(?:个)?(?:季度|周|月|天|年|版|期|章|节)/.test(compact)) return true
  return extractOrdinal(text) === undefined
}

export function ordinalMatches(objects: InteractionObject[], ordinal: number): InteractionObject[] {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) return []
  // Two lists do not form one longer list. Scope the input first or ask which list.
  let firstRow: InteractionObject | undefined
  for (const object of objects) {
    if (!isListRow(object)) continue
    firstRow ??= object
    if (firstRow.parent !== object.parent || firstRow.entity?.type !== object.entity?.type) return []
  }
  if (objects.some(object => typeof object.state?.index === "number")) {
    return objects.filter(object => object.state?.index === ordinal)
  }
  const named = objects.filter(object => object.aliases?.some(alias => extractOrdinal(alias) === ordinal))
  return named.length ? named : objects.slice(ordinal - 1, ordinal)
}

const isListRow = (object: InteractionObject) =>
  object.role === "list_item" || object.role === "listitem" || object.role === "row"

export const hasSetReference = (text: string) =>
  /全部|所有|全选|每一?(?:个|项|条|行)|\ball\b/i.test(text)

export const hasSelectionReference = (text: string) =>
  /选中(?:的|项)|所选|勾选的|已选|\bselected\b/i.test(text)

/** Validate against the original order. A ranked or shortened model projection cannot supply it. */
export function conflictsWithOrdinal(
  text: string, target: InteractionObject, rows: InteractionObject[], focus?: InteractionSnapshot["unifiedFocus"]
): boolean {
  if (!isListRow(target) || !text.includes("第")) return false
  const move = splitReorderDestination(text)
  if (move) {
    if (!move.position || isNegativeOrQuestion(text)) return true
    const source = move.source.replace(/[\s“”「」"']/g, "").replace(/^(?:麻烦|请|帮我|帮忙|给我)*(?:把|将)?/, "")
    // A missing name cannot be repaired by guessing the first (or only) row.
    if (/^(?:这个|那个|该项|它|这条|那条|选中的?|所选项?)?$/.test(source)) {
      const ids = new Set(focus?.selectedObjectIds)
      if (focus?.semanticFocus) ids.add(focus.semanticFocus.objectId)
      return ids.size !== 1 || !ids.has(target.id)
    }
    if (!/^第[0-9零〇一二两三四五六七八九十百千万亿]+(?:个|条|行|项|位)?$/.test(source)) {
      const named = preferRenderedEntities(rows.filter(isListRow)).filter(row =>
        [row.label, ...(row.aliases ?? [])].some(name => name && name.replace(/\s/g, "") === source))
      return named.length !== 1 || named[0].id !== target.id
    }
  }
  const index = extractOrdinal(text)
  if (hasUnsupportedOrdinal(text)) {
    // A complete title may contain a number, e.g. “第二季度报告”.
    return !(target.label && text.includes(target.label) && hasUnsupportedOrdinal(target.label))
  }
  if (!index) return false
  const matches = ordinalMatches(preferRenderedEntities(rows.filter(isListRow)), index)
  return matches.length !== 1 || matches[0].id !== target.id
}

export function isNegativeOrQuestion(text: string): boolean {
  const compact = text.replace(/\s+/g, "")
  if (/^(?:(?:please|i|we|can you|could you)\s+)*(?:do\s+not|don['’]t|never|not|what\s+(?:if|happens|would)|how\s+(?:to|do|can)|should\s+i)\b/i.test(text.trim())) return true
  if (/(?:吗|么|呢|[?？])[。！!?？]*$/.test(compact)) return true
  // Transcription often drops the question mark. Keep quoted search payloads intact.
  if (/(?:什么(?:意思|含义|用途|作用)|是(?:干|做|用来做)什么的|是啥(?:意思|用途)|支持哪些(?:范围|操作|功能))(?:呀|啊|呢)?[。！!]*$/.test(compact)) return true
  if (/(?:怎么|怎样|如何|是否|为什么|能否|能不能|可不可以|是不是|难道|有什么|会发生什么)/.test(compact) ||
      /(?:的步骤|的方法|的教程|的办法|的示例|的后果|失败了?|成功了|没反应)[。！!]*$/.test(compact)) return true

  // Only inspect the lead-in here. A task title can itself contain a negation.
  const lead = compact.split(/确认|确定|删除|移除|删掉|完成|点击|勾选|打开|关闭|执行|提交|取消|清空|添加|新增|创建|选择|标记/, 1)[0]
  if (/(?:不(?:要|需要|希望|打算|愿意|想|允许|可以|应该|能|准|必|用|该)|无需|禁止|请勿|别把|别将|想知道|告诉我|请教)/.test(lead)) return true
  if (/^(?:我|你|系统)?(?:刚刚|刚才|上次|之前|已经)/.test(lead) ||
      /(?:删除|移除|完成|提交|清空)了(?:第|这个|那个)/.test(compact)) return true

  // A negation can be separated from the verb by the entire object phrase.
  if (/^(?:请|麻烦|帮我|你|先|千万|暂时|现在)*(?:不要|别|请勿|禁止|暂不|不用|不必|不能)/.test(compact)) return true
  if (/(?:不要|不用|不必|别再|请勿|禁止|暂不|不能|不想|还没|没有|不是|勿|别|不|没)(?:帮我|让你|要求你|被|再|去|把|将)?(?:确认|确定|删除|移除|删掉|完成|点击|勾选|打开|关闭|执行|提交|取消|清空|添加|选择|标记)/.test(compact)) return true
  if (/(?:撤销|取消|停止)(?:对.+的)?(?:删除|移除|清空|提交|执行)/.test(compact)) return true
  if (/(?:^|^我|个|项|条|行|任务)已(?:经)?(?:被)?(?:删除|完成|移除|提交)/.test(compact)) return true
  return /未完成[。！!]*$/.test(compact) &&
    !/(?:标记为?|标成|改成|改为|设置[成为]|设为|置为|恢复为?|选择|查看|打开|显示|只看)未完成/.test(compact)
}

const domainVerbs = new Map<string, string[]>([
  ["complete", ["complete"]],
  ["uncomplete", ["uncomplete"]],
  ["delete", ["delete"]],
  ["open", ["open", "goto", "navigate", "turnOn"]],
  ["close", ["close", "turnOff", "cancel"]],
  ["select", ["filter", "select", "goto", "navigate", "switchTo"]],
  ["navigate", ["goto", "navigate", "open", "switchTo"]],
  ["confirm", ["confirm"]],
  ["cancel", ["cancel", "close"]],
  ["increase", ["increase"]],
  ["decrease", ["decrease"]],
  ["add", ["add"]],
  ["click", ["confirm", "add", "open"]],
])

export function matchingDomainActions(target: InteractionObject, intent: string): string[] {
  const verbs = domainVerbs.get(intent)
  if (!verbs) return []
  return [...new Set(target.actions?.filter(id => verbs.includes(id.slice(id.lastIndexOf(".") + 1))))]
}

export function matchesDeicticExpression(object: InteractionObject, expression: string): boolean {
  const normalized = expression.toLowerCase().replace(/[\s，。！？、,.!?:：；;]/g, "")
  if (!normalized) return false
  if (/^(这个|这|那个|那|它|这项|那项|该项|此项|这里|那里|this|that|it)$/.test(normalized)) return true
  if (/按钮|按键|button/.test(normalized)) {
    return ["button", "menuitem", "command_item", "tab"].includes(object.role)
  }
  if (/选项|option/.test(normalized)) return object.role === "option"
  if (/输入框|文本框|搜索框|input|field|textbox|search/.test(normalized)) {
    return ["textbox", "searchbox", "combobox"].includes(object.role)
  }
  if (/开关|switch/.test(normalized)) return object.role === "switch"
  if (/弹窗|对话框|dialog|modal/.test(normalized)) return ["dialog", "alertdialog"].includes(object.role)
  if (/任务|todo|task/.test(normalized) && object.entity) return ["task", "todo"].includes(object.entity.type)
  if (/行|项|条|任务|todo|task|item|row/.test(normalized)) {
    return object.role === "list_item" || object.role === "row" || object.entity?.type === "task"
  }
  const type = object.entity?.type
  return Boolean(type && normalized.includes(type.toLowerCase()))
}
