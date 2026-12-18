# OmniUI 发布待办

- [x] 核实 0.1.0 已发布，React 包缺少 AI Bridge 入口。原始记录见 [D1](docs/archive/2026-07-04/TODO.md)。
- [x] 2026-12-18 已发布 0.2.0。按[发布流程](docs/release.md)确认当时三个包均为 latest，SHA-512 与验收包一致。已从 npm 空缓存安装、用锁文件重装并验证 AI Bridge。

- [x] 2026-12-18 通过 [GitHub Actions](https://github.com/xue160709/omni-ui/actions/runs/50270446048) 发布 0.2.1。三个包的来源证明、SHA-512 和全新安装验证均已通过。

## 下个版本评估

- [ ] 批量操作中途取消时，向开发者展示已提交项的回执，避免在新页面重放旧页面反馈。
- [ ] 增强损坏的本地任务记录恢复，并补充异步授权期间切换 `stalePolicy` 的测试。
- [ ] 检查跨平台构建、网络超时配置和其余入口的类型消费场景。

[仓库地图](docs/README.md) · [当前变更](CHANGELOG.md) · [历史清单](docs/archive/2026-07-04/TODO.md)
