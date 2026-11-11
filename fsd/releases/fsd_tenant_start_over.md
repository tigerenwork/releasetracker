# FSD：租户 Start over（一键重置步骤）

| 要素 | 内容 |
|------|------|
| 时间 | 2026-11-11 |
| 关联服务 | releasetracker web |
| 关联功能模块 | releases |
| 提交 | feat(release): 租户一键 Start over，重置 deploy+verify 步骤 |

技术规格：[tsd_tenant_start_over.md](../../tsd/releases/tsd_tenant_start_over.md)。

## 1. 用户可见行为

| # | 行为 |
|---|------|
| F1 | 版本矩阵每个租户列头（Play 旁）有 Start over（↻）；无已完成/跳过步骤，或有步骤正在 running 时不可用 |
| F2 | 确认框说明将重置该租户的 **deploy + verify** 步骤数量；有 skipped 时可勾选是否一并重置（默认勾选） |
| F3 | **Start over**：仅把对应步骤改回可重跑状态；**Start over & run**：重置后立即按现有 Play 逻辑跑该租户 |
| F4 | 重置后 Deploy / Verify 矩阵该列状态同步更新；单步「Revert to Pending」仍保留 |
| F5 | 归档（只读）版本不显示 Start over |

## 2. 前置条件

- 版本已激活且矩阵有客户步骤
- 非 archived 只读视图

## 变更记录

- 2026-11-11 feat(release): 租户一键 Start over，重置 deploy+verify 步骤 — 初版
