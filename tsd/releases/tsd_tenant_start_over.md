# TSD：租户 Start over（一键重置步骤）

| 要素 | 内容 |
|------|------|
| 时间 | 2026-11-11 |
| 关联服务 | releasetracker web |
| 关联功能模块 | releases |
| 提交 | feat(release): 租户一键 Start over，重置 deploy+verify 步骤 |

功能规格：[fsd_tenant_start_over.md](../../fsd/releases/fsd_tenant_start_over.md)。

## 1. 决定

| # | 决定 |
|---|------|
| P1 | Start over 作用域为**整租户**：同时重置该客户在本 release 下的 deploy + verify 步骤（与列头 Play 一致） |
| P2 | 可重置状态：`done`；默认一并重置 `skipped`（UI 可取消）；`running` 时禁止 |
| P3 | 批量写为 `reverted`（与单步 Revert 一致，便于 Play/auto-run 立刻可跑）；不改 notes |
| P4 | 提供「Start over」与「Start over & run」；后者重置后派发既有 `RUN_CUSTOMER_EVENT` |
| P5 | 通过 `CUSTOMER_STEPS_PATCHED_EVENT` 同步 Deploy/Verify 两个矩阵的乐观更新 |

## 2. 代码

- `src/lib/actions/customer-steps.ts` — `startOverCustomerSteps`
- `src/components/releases/start-over-customer-button.tsx`
- `src/components/releases/release-matrix-client.tsx`

## 变更记录

- 2026-11-11 feat(release): 租户一键 Start over，重置 deploy+verify 步骤 — 初版
