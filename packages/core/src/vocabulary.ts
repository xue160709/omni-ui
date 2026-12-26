// The host resolves a navigation name without invoking it. null vetoes any
// correction (protected intent, ambiguity). Only undefined means "no match".
export type NavigationResolver = (text: string) => string | null | undefined
export type NavigationCorrection = Readonly<{text: string; target: string}>
export type VocabularyRule = Readonly<{from: string; to: string; target: string}>

const term = /^[\p{L}\p{M}\p{N} _-]{1,48}$/u
const unsafe = /[\r\n「」『』“”"'‘’\x60:：;；\/\\]|不|别|勿|取消|停止|撤销|然后|并且|再去|同时|发送|输入|提交|删除|归档|置顶|分享|搜索|检索|查找|搜一下|编辑|保存|执行|\b(?:not|never|don't|search|type|send|delete|submit|archive)\b/iu

export function createNavigationCorrector(rules: readonly VocabularyRule[]) {
  if (!Array.isArray(rules) || rules.length > 2048) throw Error("invalid vocabulary size")
  const variants = new Map<string, {to:string; targets:Set<string>}>()
  for (const {from,to,target} of rules) {
    if (![from,to].every(s => typeof s === "string" && term.test(s) && s.trim() === s && !unsafe.test(s)) ||
        from === to || typeof target !== "string" || !/^[\w-]+(?:\.[\w-]+)*$/.test(target))
      throw Error("invalid vocabulary rule")
    const existing = variants.get(from)
    if (existing && existing.to !== to) throw Error("conflicting vocabulary rules")
    const rule = existing ?? {to,targets:new Set<string>()}
    rule.targets.add(target)
    variants.set(from,rule)
  }
  return (text: string, resolve: NavigationResolver): NavigationCorrection | undefined => {
    if (!variants.size || typeof text !== "string" || !text.trim() || text.length > 256 || unsafe.test(text)) return
    let match: {text:string; targets:Set<string>} | undefined
    for (const [from,rule] of variants) {
      const pos = text.indexOf(from)
      if (pos < 0) continue
      // Never guess between overlapping corrections, nor chain edits.
      if (match || text.lastIndexOf(from) !== pos) return
      match = {text:text.slice(0,pos) + rule.to + text.slice(pos+from.length),targets:rule.targets}
    }
    if (!match || unsafe.test(match.text) || resolve(text) !== undefined) return
    const target = resolve(match.text)
    if (typeof target === "string" && match.targets.has(target)) return {text:match.text,target}
  }
}
