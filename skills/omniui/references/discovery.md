# 从已有站点生成界面描述

复制整个 `omniui` 目录到目标项目 `.agents/skills/`。Node 22+。下面都在项目根执行，源码与浏览器采集结果放在构建输出之外。无需安装 OmniUI 包。

```sh
tool=.agents/skills/omniui/scripts/cli.mjs
node "$tool" scan src interface.json
node "$tool" source src/App.tsx
node "$tool" capture http://127.0.0.1:5173/ > home.capture.json
node "$tool" generate interface.json dist
node "$tool" read dist 订单
node "$tool" update interface.json dist
node "$tool" check interface.json dist
```

- 用真实源码目录和预览地址替换示例。仅 capture 使用目标项目的 `playwright-core` 和 Chrome，可传第二参数为 Chrome 绝对路径或设置 `CHROME_PATH`。本地无登录预览，只允许同源 GET。只保存控件类型、标注 ID、可见性与 AX 角色，不采输入值。检查采集文件后再引用，勿把它发布。没有浏览器时用源码生成待核草案。
- scan 初次创建、再次扫描更新草案。识别静态路径、HTML 首页、常见标签、组件与 SDK 字面量。inventory 是本地线索，removed 列出消失的自动项。动态路由和组件归属需人工校正。核对每项 public 的 page、component、role、effect、label。未审核行的 proof.reviewed 保持 false。生成器跳过并列入 pending，check 失败。给确认公开的行设置 true。冒名、权限未知、私有值都不能写入 public。不要用真实记录作标题。控件 ID 来自源码时核对 sourceId，跨页描述可以用业务语义替换机器标签。
- 将浏览器证据路径加到配置的 captures 数组。在对应 proof 加入 dom（data-capability 值）、role（AX 角色）、sdk（源码声明 ID）。按可用证据指定，缺失时不发布该项。角色存在只证明该页有此角色，业务含义仍需宿主确认。组件复用时用 Template 描述重复对象。追加搜索、后果、参数和确认见 [样例](../examples/approved.json)。对未知动作只写待核，推断无授权效力。
- 构建流程先构建应用，再 generate 到静态根。增量维护先重跑 scan、更新采集并确认新增项，再 update。generate 与 update 都只写变化文件。CI 独立运行 check，比较受管内容、待核项和过期详情。输出目录应独占写入，先在暂存目录校验，再整体切换部署。入口已存在时保留人工段与同址链接。更换 entry 时须核实原手工链接，冲突时中止。受管详情先写带修订号的文件，再换索引，最后清理本索引拥有的旧详情。正在使用旧摘要的读取者遇到失效引用须重新发现，不能照旧执行。

直接调用 `defineAction({ id: "item.open", … })` 或带泛型的同类声明可提供 `proof.sdk` 线索。只认顶层静态 ID，忽略嵌套对象和动态值。展开属性放在显式 ID 之后可能覆盖它，须人工核对。声明本身不授予权限，移除后重新扫描并检查证明。

## 多目录与增量复核

推荐单根和多根统一使用 `scan --config interface.json src`，可在末尾追加更多根。配置路径相对当前工作目录，所有根相对配置文件目录。旧式 `scan src interface.json` 的两个位置参数均相对工作目录。两种形式保存后，update 和 check 均按配置目录还原根。首次扫描后先审核，再运行 update 与 check。

```sh
tool=.agents/skills/omniui/scripts/cli.mjs
node "$tool" scan --config interface.json src agentos writing worldState Ontology hci
# 审核 interface.json 的 public 和 proof，刷新本地采集证据
node "$tool" update interface.json dist
node "$tool" check interface.json dist
node .agents/skills/omniui/examples/check-scan.mjs
```

- 根目录记录在 scanRoot 或 scanRoots。update 和 check 复用这些目录，重叠路径只读一次。跳过符号链接、隐藏项、tests、__tests__、e2e、release、dist、build、out 等目录和 test/spec 文件。仅指定可信源码目录。
- 按 inventory 的 path 和源码顺序定位控件，用 draftId 找 public 同名项。静态属性优先级为 data-capability、id、name，data-testid 和 data-name 不作证明。匿名控件使用声明摘要，不保存正文和输入值。map 只算一份声明。匿名源码变化或重复声明数量变化时需复核，建议提供唯一稳定标识。扫描为轻量词法分析，复杂模板、动态属性须人工核实。
- 隐藏时给原行添加 `"visibility":"forbidden"`，保留原 id 和 generated。该行不会发布。升级后先 update，逐项对照 removedDraftIds（消失的自动草案，scan 时见 removed）与 pending，重新核实发生变化的隐藏项。新增项默认待核，不能批量批准。removedFiles 仅表示已清理的输出文件。update 可写出已核部分，pending 非空仍会阻止 check 通过。

## Electron 采集

本地 HTTP 预览支持 `#/settings`，记录为 `/settings`，去掉查询参数。`/home`、`#/home/` 和带查询的首页统一记录为 `/home`。普通锚点和 `/home/用户名/…` 不产生路由。capture 不开放 file://。在已有隔离渲染窗口中，只提取白名单控件的标签、静态 data-capability、角色和可见性。可信主进程核对窗口和当前路由，从该窗口的无障碍树提取未忽略的角色，按以下结构写入本地 local.json。

```json
{"route":"/settings","dom":[{"tag":"button","id":"open","role":null,"visible":true}],"roles":["button"]}
```

配置加入 `"captures":["local.json"]`，为 page 为 /settings 的对应行补充 `"proof":{"dom":"open","role":"button","reviewed":true}`（仅限已核实项，保留已有证明字段）。内存导航需宿主实证，不能从文件名猜测。禁止导出窗口 URL、文件路径、文本、值、查询串或凭据，勿给渲染进程开放任意读写或网络权限。

全量盘点、包装组件、宿主注册表、语音回执和分层发布见[覆盖审计](coverage.md)。

## TypeScript 接入

保留相邻的 `scripts/interface.mjs` 和 `scripts/interface.d.mts`，从应用入口按实际相对路径导入。严格模式可用 ESNext + Bundler 或 NodeNext + NodeNext（ESM 入口）。无需安装 SDK 或自建 `declare module`。

```ts
import { discover, type InterfaceIndex } from "./.agents/skills/omniui/scripts/interface.mjs"
const load = (read: (path: string) => Promise<string>): Promise<InterfaceIndex> => discover(read)
```

按 `row.kind` 和 `result.status` 收窄类型。实时标签的属性保留字符串。搜索结果 ID 可为字符串或整数，下一页游标为非负整数或 null，0 有效。摘要与消息并存时，先按用户目标区分实体和授权范围，按目标实体的稳定 ID 去重，再截断或分页。答复说明实际检索的项目、已加载范围、排除项及是否还有下一页。

## 可移植语法和消费

声明单行、自闭合、双引号字面量，不执行 Markdown、HTML、JS、import 或表达式。`parse` 丢弃未知声明，非法属性、重复标识、缺引用和不支持的版本拒绝整份数据。公开描述先写 Interface version="1" 和 revision，然后写 Capability、Control、Template、Action、Lookup。路径是同源根相对路径，detail 是同目录文件加片段。confirm 仅 none 或 required。引用示例见 [公开描述](../examples/public.md) 和 [禁止输入](../examples/blocked.txt)。实时 Live、Item、Delta 只交给 `parse(text,true)`，不拼入公开文档。

```js
import { discover, search } from "./.agents/skills/omniui/scripts/interface.mjs"
const index = await discover(async path => {
  const res = await fetch(path, { redirect:"error", credentials:"omit" })
  if (!res.ok) throw Error("入口失效")
  return res.text()
})
const matches = index.find("订单")
const result = await search(index, "orders", {product:"显示器"}, host)
```

宿主提供 scope() 返回随账号、窗口或授权版本改变的标量，canRead(id) 校验最新权限，query(id,filters) 调用真实业务搜索并按权限筛选，只返回 items 和可选整数 next。宿主按能力设置 policies，例如 `{orders:{filters:["product"],returns:["product","eligible"]}}`。search 和 returns 为逗号分隔的字段名，只能缩小宿主白名单。筛选必须全部受支持，空条件需显式 allowEmpty。id 保留，数值 0 有效。禁止把私有结果写进摘要。根据 unknown、navigate、denied、unavailable、unsupported、empty、more（空页仍有后续）、choose、found 分别提示、导航或澄清。摘要按应用及 revision 缓存。默认只传 index.context(page,targets,{allowed})，目标只含 id、version。授权后用 disclose 指定 label、due，明确意图时再调用 index.detail(id,permitted)。visibility 支持 default、conditional、demand、forbidden。协作页可用 collaboration 提升分享，操作权限仍由宿主决定。

## 实时和桌面

`session.mjs` 导出 liveContext(snapshot,lookup)、operations(host)、voice(startTurn)。只读快照给 window、revision、epoch、seq、page、selected，服务端按稳定 ID 查 version。增量只返回新增或版本变化的 targets 与移除的 removed ID。base 不匹配、跨作用域或上次读取失败时返回完整最小选区。宿主确认及提交用 read() 重新取全选区，不以增量代替完整状态。宿主用 begin 捕获发声锚点，propose 只一次。authorize 负责逐次检查权限，resolve 从当前业务数据重建操作后果，commit 在业务事务内检查版本和幂等键。只有可信 UI 可持有 approve/cancel。请求不确定时按原 requestId 查账。不得把确认回调或存储对象传给模型。

Electron 由可信主进程核对 IPC 来源窗口、当前项目、真实选区与事件序号。异步返回和提交前再次核对授权、窗口及选区版本，过期即丢弃。磁盘记录可能落后于渲染窗口，缺少实时证据时先重新同步，禁止按旧选区执行。

桌面把相同的输出目录随包提供。可信主进程 fork scripts/desktop.mjs，唯一参数为随包根。父进程验证用户授权后在独占 IPC 发送 {id,control:"grant",account,window,revision,token,root,expires}，token 为每会话独立随机值（至少 16 字符），expires 为有限的毫秒整数时间戳，root 必须是绝对路径且为真实授权目录。不得将外部消息透传为 control。业务只允许 {id,request:{account,window,revision,token,method,filters}}，method 为 describe 或 files，返回 {id,result}。files 的 search 需声明 from,to,timeZone,cursor,limit，returns 声明 title,modifiedAt。files 仅返回授权目录直属普通文件的名称、引用和修改时间，排除隐藏项和链接。使用 month.mjs 的 desktopView(request,render) 按时区分页，撤权时先 clear 再发 {id,control:"revoke"}，退出时结束进程。不要给模型目录路径、凭证或写工具。
