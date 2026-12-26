# AI 如何从当前界面找到功能并完成操作

[返回发布待办](../../TODO.md) · [验收任务 IF-08](../../TODO.md#if-08)

**本地实现与验收映射。** 按[复跑与证据说明](interface-validation.zh-CN.md)运行。开放标准描述已有软件，OmniUI 是可选实现。无 SDK 的站点也能从源码生成描述，用普通文本阅读或用受限解析器消费。目录只解释能力，不能授予执行权。

## 可复用的现状

- [React AI Bridge 示例](../../examples/react-ai-bridge/src/App.tsx)默认有写周报、买牛奶两行，追加 `?extended` 后有 20 行并写入本地存储。选择绑定 `todo.report` 或 `todo.milk`。低风险 `todo.move` 接受周五、周六，高风险 `todo.archive` 需确认。写入是 React 状态。离线模式延迟返回模拟提案，本地 MLX 模式用文本请求模型，见[示例说明](../../examples/react-ai-bridge/README.md)。
- [Bridge 入口](../../packages/react/src/ai-bridge/index.ts)已有 `useAiBridge`、`begin`、单次 `turn.propose({action,target,params})`、`pendingConfirmation`、`confirm(turnId)`、`cancel`、`getReceipt(requestId)`。后者仅查当前实例对应的操作。宿主需另核业务结果。可借用 [Todo 连续交互](../../apps/demo-todo/src/continuous-todos.ts)与[现有测试](../../apps/demo-todo/src/continuous.test.tsx)的事件场景。
- [宿主示例](../../examples/interface-host/)和[可复制脚本](../../skills/omniui/scripts/)提供发现、订单、文件、通知与分享示范。业务适配器由宿主提供，均不属于 React SDK 导出。

<a id="format"></a>
## 一份静态描述，一份实时增量

公网站点构建时在根 `llms.txt` 的受管段内写入如 `[界面能力](/interface/index.md)` 的链接。默认目录可配置，消费者跟随实际链接并按描述所在地址解析相对引用。[生成器](../../skills/omniui/scripts/build.mjs)从同一批已审核声明写入下列两种视图。

| 读者 | 如何找到“设置 → 外观” |
| --- | --- |
| 外部 AI | 跟随根入口的 Markdown 链接，进入设置分组，再读取外观页类 MDX。无须加载其他页面 |
| SDK 宿主 | 每个可信安装根使用 `const load = createDiscovery(read)`，每轮 `await load()` 复核入口并复用同版完整索引，在本地用 `index.find("外观")` 定位。按需读取详情，发声时再关联实时状态 |

目录位于 `browse-<revision>/` 下。完整索引在静态站点也可公开下载，只收录审核通过的公开声明。两个视图共用 ID、修订号和详情。入口由 `Interface` 的 `catalog` 属性指向完整索引，旧接入若直接调用 `parse(index.md)` 应升级为 `discover(read)`。
公开导航与叶片默认每份最多 2,400 个 UTF-8 字节。生成时计入模板依赖、文档头和链接。重名范围使用可区分的后缀。详情过长时构建会报错，避免拆散确认及后果语义。完整索引按声明边界分片，读取器按序复原再统一验证。首次部署前，用真实文件访问策略执行 `await verifyDiscovery(read)`，核对所有公开详情。示例与路径白名单见[升级预检](../../skills/omniui/references/discovery.md#升级预检和缓存)。

下例展示完整索引里的声明。

```md
# 软件能力
<Interface version="1" revision="r7" />
## 首页可发现
<Capability id="orders" page="/account/orders" search="product,from,to" label="历史订单" returns="product,eligible" />
<Capability id="support" page="/support" input="订单引用" returns="service" />
<Capability id="files" page="/files" search="from,to,timeZone,cursor,limit" returns="title,modifiedAt" />
## 待办
<Template id="todo" page="/tasks" key="业务ID" selection="单选或多选" label="每行是一件待办，顺序不代表身份" />
<Action id="todo.move" ref="todo" input="due:周五或周六" effect="改变日期" confirm="none" />
<Action id="todo.archive" ref="todo" effect="移出活动列表，保留记录" confirm="required" />
<Capability id="share" detail="./collaboration.md#share" visibility="demand" />
```

按需片段 `collaboration.md#share` 描述接收方搜索和外发后果。公开内容不含真实名单。

```md
<Interface version="1" revision="r7" />
## share
<Capability id="share" purpose="选择可以查看这些待办的协作者及其访问级别" />
<Template id="todo" page="/tasks" key="业务ID" />
<Lookup id="recipient" input="姓名" returns="name,org" />
<Action id="share.send" ref="todo" input="选区引用,接收方引用,访问级别" effect="向接收方开放所选任务" confirm="required" />
```

用户问“分享有什么用”时，按名称找到能力，读取同一 ID 下的 `purpose`。说明用途时无需展示联系人、发起查询或跳转。操作前再读 `effect` 和确认条件。用途只允许一行核实过的说明，不能覆盖索引中的路由或增加执行权限。详情写法见[用途和控件效果](../../skills/omniui/references/discovery.md#用途和控件效果)。

实时示意仅在获准的本地会话中使用。首帧带模板引用与当前选区，下一帧只替换变化字段。两行 Delta 之外无需复制整张列表。

```md
<Live revision="r7" window="W1" epoch="4" seq="10" page="/tasks" count="20" selected="todo.report" />
<Item ref="todo" id="todo.report" label="写周报" version="3" />
<Delta revision="r7" window="W1" epoch="4" base="10" seq="11" selected="todo.milk" />
<Delta revision="r7" window="W1" epoch="4" base="11" seq="12" selected="todo.report,todo.milk,todo.plan" />
```

选区改变后按需补齐新目标及版本，不能沿用旧 Item。丢帧、版本不符或跨窗口时丢弃增量并重取最小快照。Markdown 只允许白名单标签、文本和字面量属性，按数据解析，禁用 JS、表达式、import、原始 HTML 执行和任意资源加载。未知标签可保留可读解释，版本不支持、引用失效或确认语义未知时禁用相应操作。

<a id="read"></a>
## 默认读取策略

[集合选择器、上下文预算与批量确认](../../skills/omniui/references/selection.md) · [可运行的千条订单示例](../../skills/omniui/examples/check-selection.mjs) · [上下文与本机推理对照](../audits/omni-context-budget.zh-CN.md)

1. 按站点或应用及修订号缓存公开能力摘要，含可搜索字段。用意图匹配功能，返回能力 ID、页面、支持的筛选和详情位置。首页即可定位订单和售后，无需逐页探索。
2. 常用操作只用摘要、当前页面和目标最少状态。重复行共用模板，只传增量。默认提供主要导航、搜索、当前选区和常用动作。条件项如已选行的归档仅在适用时提供。分享默认按需，在协作页可提升为常用项。禁止提供密钥、口令、隐藏私有字段和越权目标。公开摘要中的按需索引不默认送入当前操作上下文。
3. 真正找记录时才调用宿主已有的授权搜索或操作其真实搜索界面。传关键词、筛选、分页，返回最少可见结果及稳定引用。个人结果按用户和会话隔离，不写回公共文件。无能力、无权限、歧义和故障分别处理，见 EX-07。
4. 指代绑定发声时的选区和作用域。宿主收到提案、确认返回和业务提交时校验当前权限、对象版本、选区、参数及有效期。可信界面展示对象与后果，模型无法自批。按请求去重，以业务回执判定完成。描述不能降低宿主风险规则。

<a id="cases"></a>
## 端到端验收映射

均由 [IF-08](../../TODO.md#if-08) 收集证据。每例独立重置数据。记录脱敏的读取片段、事件顺序、提案、确认、请求 ID、界面前后状态、业务差异与回执。拒绝路径核对零写入和零外发。模拟语音事件、模拟工具、真实麦克风识别、真实模型、真实业务服务分别标注，模拟结果不能代替真机或真实服务验收。

<a id="ex-01"></a>
### EX-01 首页找显示器订单和售后

[IF-02](../../TODO.md#if-02) · [IF-03](../../TODO.md#if-03) · [IF-04](../../TODO.md#if-04)

- 新建无 SDK 商城夹具。首页无订单节点，当前账户有显示器 O7 和键盘 O8，另一账户有显示器 O9。问“在哪看历史订单？帮我找买过的显示器，看看怎么售后”。
- 沿入口读摘要 orders、support。仅问入口时直接给订单页，不查个人数据。继续查询时用商品名“显示器”查当前账户，取 O7，再以 O7 查可用售后并打开对应入口。只读无需写入确认。
- 运行 Web 导航验收，留读取和查询轨迹。界面应显示 O7 对应服务，业务读回与夹具一致，不出现 O9，不创建售后单。多单先让用户选，资格未知时不许承诺可退。

<a id="ex-02"></a>
### EX-02 桌面找上月修改的文件

[IF-04](../../TODO.md#if-04) · [IF-06](../../TODO.md#if-06)

- 新建桌面夹具，时钟固定为上海时间 2026-12-15。授权目录内有 11 月 1 日零点的 F1、11 月末的 F2、12 月 1 日零点的 F3，目录外另有 F4。问“找上月修改的文件”。
- 从随包清单定位同版 files，经已授权本地 IPC 或 stdio MCP 只读检索。传 `modifiedAt ∈ [2026-11-01, 2026-12-01)`、`Asia/Shanghai`，每页一项，按游标读完。无需写确认。
- 新建桌面集成用例，核对界面与查询日志只含 F1、F2，文件无变化。撤权后重试不得复用旧结果，拒绝写工具，切换账户或窗口不得读取前一会话。

<a id="ex-03"></a>
### EX-03 二十行里只改选中的一行

[IF-05](../../TODO.md#if-05)

- 扩展 [Bridge 测试](../../examples/react-ai-bridge/src/App.test.tsx)，在 20 行中放入同名任务，选中 `todo.report`。读 todo 模板和 seq 10。说“把这个改到周五”，提案为 `{action:"todo.move",target:"todo.report",params:{due:"周五"}}`。普通改期无需确认，界面日期与存储只改这一条，成功回执只有一次，另 19 行不变。
- 重置后说“归档这项”，提案 `{action:"todo.archive",target:"todo.report"}`。显示对象、移出活动列表的后果及确认按钮。取消应保留原行、无写入。另起一轮确认后只写一次 `archived=true`，显示已归档并核对回执。非法日期拒绝。
- 新增“改期并通知参与人”变体，单独声明通知副作用。展示日期和收件人后才可批准，取消时日期和通知队列均不变。不得把通知偷偷附加到普通改期。

<a id="ex-04"></a>
### EX-04 等待时目标或窗口变化

[IF-05](../../TODO.md#if-05) · [IF-06](../../TODO.md#if-06)

- 沿用 EX-03，分别暂停在模型返回前、授权中、归档确认中。对 seq 10 说“归档这个”，再分别注入 seq 11、列表重排并更新视图版本、换页递增 epoch、W2 窗口接管。释放旧提案并尝试旧确认。
- 新建时序和双窗口测试。对上述失效快照关闭旧确认，拒绝向原行或新行提交，不按行号重新定位。仅重排且宿主能证明选区、对象、版本和作用域完全未变时，也必须保持原 ID，不得跟随位置。
- 对照已提交后才换页的情形，迟到业务回执只归原请求，不重复写、不在新窗口显示成功。保留版本、确认失效和写次数轨迹。

<a id="ex-05"></a>
### EX-05 主动请求分享与多选改口

[IF-04](../../TODO.md#if-04) · [IF-05](../../TODO.md#if-05)

- 新建协作夹具和外发记录器。普通页 seq 10 默认不带分享详情。说“把这个只读分享给法务”，按需读 share、recipient、share.send。查分享权限，再按名称查授权通讯录。可信确认列出真实任务、组织、接收方和只读权限。批准后才可提交 `targets=[todo.report], recipient=L1, access=read`。
- 合并反例使用 seq 12。“这三条归档——不对，改成只读分享给法务”。即使归档已弹确认也立即取消旧轮，迟到提案和旧确认失效。重新读取三条选区和版本，若匹配两组法务先澄清。选定 L1 后重新确认，参数改为 `targets=[todo.report,todo.milk,todo.plan]`，其余同上。
- 核对界面分享标识、授权记录和外发回执，批准一次只产生一批，归档零次。缺权限、歧义未解、取消、接收方或选区在确认后改变，均不得归档或外发。模拟发送仅证明调用参数和次数。

<a id="ex-06"></a>
### EX-06 语音改口、停止与重复终稿

同时覆盖 EX-01 跨页导航。移除设置入口后，回放“打开设置”的重复终稿。检查设置标题、地址和单次历史写入，拒绝无授权或未注册路由。见[语音直达](interface-validation.zh-CN.md#voice)。

[IF-05](../../TODO.md#if-05)

- 在连续交互测试旁新增事件回放。读 seq 10 与 todo.move，绑定录音来源、发声区间和轮次。临时转写“改到周五”，终稿“改到周五，不对，周六”，重复发送同一终稿。
- 临时文本可预览，只有有效终稿能提出一次 `todo.move(todo.report, due=周六)`，普通改期免确认。界面、写入日志和回执只出现一次周六，无周五写入。
- 正常停录用 stop，仍接收本句最后一次终稿。另轮在终稿前发 cancel，再投递迟到终稿和旧录音回调。应显示已取消，零提交。连续识别时启用 requireStop，分段结果只预览，整句结束后再提交。保留事件时间线，另行记录真实语音识别是否正确区分改口。

<a id="ex-07"></a>
### EX-07 搜索缺失、拒绝与故障

[IF-04](../../TODO.md#if-04) · [IF-05](../../TODO.md#if-05) · [IF-07](../../TODO.md#if-07)

- 复用 EX-01 的话术，分别移除 orders 搜索字段、移除整个能力、撤销登录、返回空集、返回两条、注入超时。读真实摘要与会话权限。只有入口时可打开订单页并说明筛选限制，连入口也缺时标待核。不得猜接口或宣称已搜全站。
- 新建搜索适配器契约测试。未授权提示登录或申请权限，无私有结果。成功空集才显示指定范围内无匹配。多条先询问，超时报告未完成并允许重试。检查调用记录、界面和错误回执，无确认、无写入。
- 对 EX-03 另注入写入后回执超时。显示结果待核，按原请求查业务记录，不能直接重发或报告成功。最终核对一次写入。

<a id="ex-08"></a>
### EX-08 增量更新不破坏人工内容

[IF-02](../../TODO.md#if-02) · [IF-03](../../TODO.md#if-03) · [IF-07](../../TODO.md#if-07)

- 新建零 SDK 站点与有 SDK 站点两套生成夹具。分别从无入口、含人工说明和已有自定义链接的 `llms.txt` 开始。执行“生成 → 原样再生成 → 改订单路径、增文件搜索、删分享 → 增量更新 → 检查”。读取入口、摘要、模板及 revision。
- 生成器只改受管内容，已有有效入口优先复用，冲突时报告并停止覆盖。按路由源码、DOM/AX、可选声明逐项记录来源，缺证据标待核，模型推断不得开放操作。新版本引用齐全后再切换入口，缓存按版本失效。
- 在带点的能力 ID 下生成一句用途，验证能从同属详情读出，首页索引中没有这句文字。改为顶层用途、跨页控件、冒用其他能力 ID 或重定义动作时应拒绝，原索引保持可用。
- 在 Skill 与 CI 夹具中比对文件差异、链接和摘要。重复构建字节一致，增量与全量一致，旧引用消失，人工内容保留，无私人数据。注入表达式、未知标签、断链、混版和中断更新，确保无执行、无半套发布，错误可定位。仅检查生成物，不触发业务写入或确认。

<a id="ex-09"></a>
### EX-09 移除专用包后仍可接入

[IF-01](../../TODO.md#if-01) · [IF-07](../../TODO.md#if-07)

- [根脚本](../../package.json) 经 `verify:release` 在 [CI](../../.github/workflows/ci.yml) 中验证两个包。检查打包和消费脚本、发布工作流、示例依赖及通用 DOM 识别。
- 用全新消费者分别读 EX-01 摘要、接入 Core、接入 React + Bridge 并重放 EX-03 的归档取消。预期无 SDK 可发现，React 仍显示确认，取消后存储零变更。无旧包回退。
- 保存干净安装、构建、现行文档链接、工作流和本地包清单证据。确认只打包 Core 与 React，无 registry 产物、专用发布步骤或安装指引。区分 npm registry 配置和已移除的组件 registry，不执行真实发布。
