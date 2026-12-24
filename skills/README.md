# OmniUI Skill

[中文接入指令 · SKILL.md](omniui/SKILL.md) · [Codex 显示信息](omniui/agents/openai.yaml)

[生成、读取与校验界面描述](omniui/references/discovery.md)无需 SDK。需要操作时，让编程助手先找出现有页面的行标识、权限和更新函数，再接入 SDK。只有需要对接已有助手时才加入 AI Bridge。应用运行时无需加载这个目录。

## 在本仓库使用

`.agents/skills/omniui` 是指向 `skills/omniui` 的相对符号链接。使用支持项目级 Skill 的客户端，在仓库中新开会话后尝试以下指令。

> $omniui 先看我的订单列表。复用现有的改期函数，接入“把这个改到周五”，检查请求返回前切换订单会发生什么。

若列表中没有出现 OmniUI Skill，可以直接指定 `skills/omniui/SKILL.md`。只需维护这一份源文件。Git 提交、架构审查等仓库维护工具留在 `.agents/skills/`。

## 在其他项目使用

将 `skills/omniui/` 整个目录复制到目标项目的 `.agents/skills/omniui/`。如果目标目录已存在，先对照内容再更新。复制后打开目标项目的新会话。使用其他 Skill 目录的客户端可将同一目录放到该客户端的项目发现路径。

## Using the skill elsewhere

Copy the [omniui directory](omniui/) into the target repository as `.agents/skills/omniui/`. Open a new session in a compatible agent and try `$omniui Connect the selected order to my existing reschedule action and test stale selection.` Discovery works without an SDK. React integration is optional.
