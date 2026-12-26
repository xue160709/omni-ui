import { expect, it, vi } from "vitest"
import { createNavigationCorrector } from "../src"

const rule = {from:"研究版",to:"研究板",target:"research.board"}
const correct = createNavigationCorrector([rule])
const resolve = (text:string) => text === "打开研究板" ? rule.target : undefined

it("offers one navigation candidate without replacing an existing result or overriding a veto",()=>{
  expect(correct("打开研究版",resolve)).toEqual({text:"打开研究板",target:rule.target})
  for (const veto of ["other",null,rule.target]) expect(correct("打开研究版",()=>veto)).toBeUndefined()
  expect(correct("打开研究版",s=>resolve(s) && "other")).toBeUndefined()
})
it("never executes or chains edits, including repeated and overlapping terms",()=>{
  const fn = vi.fn()
  for(const text of ["不要打开研究版","搜索研究版","输入研究版","发送研究版","打开研究版然后归档","打开研究版和研究版","打开「研究版」"])
    expect(correct(text,fn)).toBeUndefined()
  expect(fn).not.toHaveBeenCalled()
  expect(createNavigationCorrector([rule,{...rule,from:"究版"}])("打开研究版",resolve)).toBeUndefined()
  expect(createNavigationCorrector([rule,{...rule,from:"研究板",to:"研究室"}])("打开研究版",resolve)?.text).toBe("打开研究板")
})
it("allows a shared spelling for different verified destinations but rejects conflicting rewrites",()=>{
  const rules = ["one","two"].map(target=>({from:"切道",to:"切到",target}))
  const match = createNavigationCorrector(rules)
  expect(match("切道首页",s=>s==="切到首页"?"two":undefined)?.target).toBe("two")
  expect(()=>createNavigationCorrector([rule,{...rule,to:"研究所"}])).toThrow(/conflicting/)
  expect(()=>createNavigationCorrector([{...rule,to:'" />'}])).toThrow()
})
