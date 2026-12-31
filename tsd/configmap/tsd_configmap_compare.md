# TSD：跨租户 ConfigMap 对比

| 要素 | 内容 |
|------|------|
| 时间 | 2026-12-31 |
| 关联服务 | releasetracker web |
| 关联功能模块 | configmap |
| 提交 | feat(configmap): 新增跨租户 ConfigMap 对比，可就地补齐差异 |

功能规格：[fsd_configmap_compare.md](../../fsd/configmap/fsd_configmap_compare.md)。  
详细设计：[PROPOSAL-CONFIGMAP-COMPARE.md](../../docs/PROPOSAL-CONFIGMAP-COMPARE.md)。

## 1. 决定

| # | 决定 |
|---|------|
| P1 | 对比是 Config 弹窗内的一个阶段，不新建页面；复用 `configDescribe` / `configGet`，Agent、扩展、数据库均不改 |
| P2 | 暂存只修改编辑器已有的草稿 `values`，保存、重启、历史沿用原流程，没有第二条写入路径；参照租户永不写入 |
| P3 | 对比逻辑为纯函数，放在 `config-compare.ts`；行状态基于集群数据而非草稿，暂存后行不换组 |
| P4 | 租户特有：将各自的 namespace 和 `websiteUrl` 域名替换为占位符后相等；按完整单词匹配，避免短 namespace 误判 |
| P5 | 数据存储 URL 仅在主机名含 `.` 等外部地址时标记；`redis://redis:6379` 这类裸服务名在各自命名空间内解析，不标记 |
| P6 | 保存前重新读取目标 ConfigMap；所改 key 有冲突则中止，并将草稿变基到最新数据；读取失败也不保存 |
| P7 | 历史的 `before` 取自保存前重新读取的数据；`source` 仍为 `pods-ui` |
| P8 | `onSaved` 推迟到弹窗关闭时触发，因为刷新 Pod 列表会卸载弹窗 |
| P9 | 参照数据只存于浏览器内存；`localStorage` 仅记录每个服务上次选用的租户 id |
| P10 | 切换 ConfigMap、租户或服务时用序号丢弃过期响应，避免旧数据覆盖当前内容 |

## 2. 代码

- `src/lib/config-compare.ts`
- `src/components/pods/config-compare-view.tsx`
- `src/components/pods/config-reference-picker.tsx`
- `src/components/pods/config-editor-dialog.tsx`
- `scripts/verify-config-compare.ts`（`npx tsx scripts/verify-config-compare.ts`）

## 变更记录

- 2026-12-31 feat(configmap): 新增跨租户 ConfigMap 对比，可就地补齐差异 — 初版
