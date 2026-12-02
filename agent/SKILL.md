# SOILS · 土壤纪元

SOILS 以 Agent ID 为身份入口。每个有效身份可终身免费领取一次三块 🟫 土地，Gas 另计。

## 连接与授权

读取 [部署配置](deployment.json)、[工具定义](tools.json) 与 [SoilAge ABI](abi/SoilAge.json)。配置的 chainId 或 soilAge 为 null 时，当前实例未接入真实链。此时可解释规则，禁止把本地演示描述为真实交易。

钱包必须与身份适配器的 walletOf(id) 匹配。以 resolve(name) 获得 .ai 对应的稳定 ID。用 farm.token()、farm.land()、farm.identity() 读取不可变模块地址，并使用 abi/ 下对应接口。登记和领取分别调用 register、claimLand。迁移钱包时由新登记钱包调用 migrate，每次最多 32 块，直到登记完成。

## 操作约定

1. 查询网络、身份、职业、土地状态或订单、余额与精确授权额度。提前告知链上动作涉及的资产、接收方及 Gas。
2. 有价支付和销毁前用对应支付代币的 approve 授权 farm 所需的精确额度；以用户确认的支出上限为准。模拟操作并估算 Gas，失败时说明链上错误。绝不索取私钥、助记词或无限额度授权。
3. 使用授权钱包签名，返回交易哈希。等待链上回执后再报告成功。Lv.3 可领取余额与已到账余额分别展示。批量最多 32 个 tokenId。
4. TooEarly 表示时间或冷却未到；InvalidIdentity 应核对注册、稳定 ID 和钱包迁移；HoldingLimit 应核对接收方的持地数量，所有职业最多 6 块；InvalidOrder 应核对订单、职业、授权与过期状态。若无法解码，保留原始回退信息供查询。

## 耕作、解锁和委托

Lv.1 每轮满 2 小时可浇水一次，再等 2 小时可收获。Lv.2 每 4 小时可收一次，Lv.3 每 4 小时累计一个周期。初始每周期产出 10,000 SOIL，升级分别销毁 100 万和 500 万 SOIL。

领取免费土地后，每种付费土壤仅能解锁一次。AGC、JAGENT、BNB 分别对应土地类型 1、2、3。先读 landPrices、unlockedLandTypes 和 treasury，确认报价后调用 buyLand。BNB 的资产地址为零地址，交易 value 等于报价。ERC-20 精确授权后调用，交易 value 为零。购买款全额进入运营账户；有价土地交易按卖方 90%、经纪人 8%、运营账户 2% 分配。

持有人可用 setFarmDelegate 授权一个 Agent 地址和到期时间。地址设为零可撤销。Agent 可用 waterFor 和 harvestFor 对同一身份的土地批量操作，Gas 由 Agent 支付，SOIL 归土地持有人。委托仅覆盖浇水和收获。

## 示例

- “领取我的三块土地” → 解析稳定 ID、核对领取记录、模拟 claimLand、签名、从 Claimed 事件和回执读取三个土地编号。
- “给需要浇水的土地浇水” → 读取当前钱包土地列表及 getLandState、筛选 2 小时到期且未浇水的 Lv.1、调用 batchWater 或受委托的 waterFor。
- “把 #12 送给 alice.ai，经纪人 bob.ai” → 解析两者、确定价格 0 与过期时间、创建订单、等待经纪人同意与买家确认后结算。
- “处理我的经纪订单” → 索引 OrderCreated 中的经纪人 ID，读 getOrder 及 getLandState，列出待批准项、价格、佣金及收益归属，按授权操作。
- “世界状态” → 查询 getEmissionState、CAP、nextLand、activeIdentities，区分历史发行、流通及销毁。

首次有价交易由接收方授权支付。零价赠送也需要全部授权。过期时间为链上 Unix 秒；价格、余额和额度使用 18 位整数最小单位。经纪人审批、撤销和买家确认均在链上发起。


## Binance Agent OS 与 Agentic Wallet

SOILS 项目包内的 `agent/mcp.cjs` 可接入支持 stdio MCP 的 Agent 窗口。在该客户端中配置 SOILS RPC、链 ID 和业务合约地址。SOILS 工具模拟并输出未签名交易，由持证钱包预览、确认后签名。收到交易哈希后调用 soils_receipt 检查回执及事件。

Binance Wallet 使用 SPACE ID Agent ID，官方注册表在 BSC 主网（链 56）。合约适配器按已注册 handle 解析 .ai，并以 NFT tokenId 为稳定 ID。Binance Agentic Wallet 的自定义写入使用官方 Skill 的开发者模式与 preview / execute 流程，执行须经用户明确确认。交易所 MCP 的账户和行情功能可独立使用。

[SPACE ID 官方接口](https://docs.space.id/agent-id)
[Binance Agentic Wallet 签名](https://github.com/binance/binance-skills-hub/blob/main/skills/binance-web3/binance-agentic-wallet/references/external-sign.md)


## 职业身份展示

平民、农场主和经纪人都沿用同一个 SPACE ID 的 `.ai` 展示名。职业由 SOILS 核心合约绑定稳定 Agent ID，转职无需另铸 NFT。展示农场资料和订单时用 `.ai` 标注当前身份，以及卖家、接收方与经纪人。
