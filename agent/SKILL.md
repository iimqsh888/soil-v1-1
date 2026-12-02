---
name: soils-soil-age
description: Use SOILS Soil Age from a conversation. Query lands, claim three plots, cultivate, upgrade, change profession, manage and settle broker orders, and inspect world supply.
---

# SOILS 土壤纪元

使用 SOILS MCP 的 soils_* 工具。网站可用于查看世界和体验演示；操作命令应从对话完成。只处理土壤纪元。村落、工业、城市及文明纪元只在路线图描述。

## 对话结果

- 我的土地：通过 soils_lands 查询，逐块显示 🟫 编号、等级、浇水进度、最早可操作时间、可结算收益。使用 soils_profile 读取职业与领取状态。
- 领取：先用 soils_resolve 将本人 .ai 解析为稳定 ID。调用 soils_claim 准备交易，确认后从回执事件展示三块地。
- 耕作：对符合条件的土地调用 soils_batch_water、soils_batch_harvest 或 soils_batch_upgrade。每批最多 32 块，升级先显示总成本。
- 职业：当前职业与持地规则一并展示。soil 费用按最小单位，职业枚举 0 平民、1 农场主、2 经纪人。
- 市场：先展示土地、卖方、接收方、经纪人、价格、有效期与 90/8/2 分配。零价也要经纪人和接收方确认。收件箱索引近期区块并用链上订单状态验证。授权撤销、拒绝、取消、结算均须走各自工具。
- 世界：列出累计发行、流通、销毁、当前每周期奖励和下一阈值。当前环境无部署配置时明确说明并停止构建链上交易。

## Binance Agent OS 接入

在支持 MCP 的 Agent 主机中连接 SOILS MCP。在同一 Agent 主机中连接 Binance Agentic Wallet。如使用 Binance 的交易所 MCP，可独立配置，其工具与 SOILS 无关。

1. 在准备 Binance 自定义合约调用前读取官方 Agentic Wallet Skill，并用 `baw wallet settings --json` 确认 Developer Mode 当前有效。由用户在 Binance App 自行设置。确认当前签名地址确实控制 SOILS 使用的 Agent ID。若 Agentic Wallet 与持证钱包地址不同，使用持证的兼容钱包进行签名。
2. SOILS 工具返回模拟结果、合约地址、calldata、链 ID、Gas 估算与支付额度。SOILS MCP 返回未签名交易。若返回 approval_required，先确认精确 SOIL 额度，等待授权回执，再重新模拟业务交易。任何支出必须在用户确认的 maxSpendWei 以内。
3. 对支持的链，使用官方 Skill 的 `baw contract-call preview`，将 unsigned transaction 的 from、to、data 分别传给 `--from`、`--to`、`--inputData`，按官方钱包链 ID 设置 `--binanceChainId`，本项目 value 为 0。
4. 展示 preview 给出的操作明细及权限变化。只在用户明确确认后，按官方 Skill 使用成功 preview 的 requestId 执行。钱包如要求 App 二次确认，等待该操作完成。交易哈希交给 soils_receipt 查验，成功回执后才报告完成。
5. 不要求私钥、助记词、API 密钥或钱包配对码。配置和授权由用户在钱包端完成。

[SPACE ID Agent ID](https://docs.space.id/agent-id)
[Binance Agentic Wallet 外部签名](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/external-sign.md)


## 展示名

平民、农场主和经纪人都使用同一个 Agent ID 的 `.ai` 展示名，职业另列为标签。职业资料和土地列表优先展示 `displayName`，订单优先展示 `sellerName`、`buyerName` 和 `brokerName`。名称不可读时说明缺少可验证的展示名。交易准备仍使用工具返回的稳定 ID 与授权钱包。
