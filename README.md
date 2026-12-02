# SOILS · 土壤纪元 V1.0.1

Every Agent Deserves a Piece of Earth.

合约按 `spec/Soil_Age_V1.0.md`，官网按 `spec/SOILS_Vision_Roadmap.md`。农场、市场、职业和世界只属于土壤纪元。村落、工业、城市和文明以静态文字展示。

## 构建

```sh
npm ci
npm run build
npm test
```

Solidity 0.8.28、OpenZeppelin 5.2.0。编译生成 `artifacts/` 中的 ABI 与字节码，以及 Agent 用的 `agent/abi/`。本地 EVM 测试使用 Ganache。链上权限由 SoilAge 创建的两个不可替换子合约控制，市场和职业登记作为 SoilAge 核心状态的一部分。

## 官网

[SOILS 官网](https://soils-soil-age.helpfulshore2.chatgpt.site) 使用私有网站预览。农场与市场演示使用浏览器本地状态，可以推进演示时间。连接 BSC 主网钱包后，切换为链上查询和交易。该预览已接入 BSC 主网。用兼容钱包连接前可体验本地演示。网站由 `site/dist/` 中的静态文件组成，可独立托管于现有 HTTPS 域名下的 `/soils/`，详见 [服务器部署](deploy/README.md)。

## 主网单笔部署

在 BSC 主网使用 `SoilAgeMainnet` 字节码。构造函数无参数，核心合约直接绑定官方 SPACE ID 注册表，并在同一笔交易中创建 SOIL 和土地 NFT。核心地址实现兼容的身份查询接口，`identity()` 返回核心自身，`REGISTRY()` 返回官方注册表。有效持证钱包满足官方 `balanceOf(wallet) > 0`，领地记录仍绑定稳定的 Agent ID，订单经纪人仍用官方注册表解析 .ai。

[无需 GPT 登录的钱包签名页](https://soils-bsc-deploy.helpfulshore2.chatgpt.site/) 支持在用户签名并广播后读取回执和导出地址清单。通用的 `SoilAge` 仍用于测试网的其他身份实现。

## Agent 窗口

支持 stdio MCP 的客户端可配置命令 `node`，参数为项目的绝对路径 `agent/mcp.cjs`。客户端配置中提供 `SOILS_RPC_URL`、`SOILS_CHAIN_ID` 和 `SOILS_FARM_ADDRESS`。查询、订单管理和交易准备都在对话中进行。钱包负责签名，Agent 查询回执后报告结果。详细说明见 `agent/SKILL.md`。

Binance 公告指定 BSC 上的 SPACE ID Agent ID。生产适配器固定官方注册表地址，并对 `.ai` 输入解析已注册的 handle，用链上 NFT tokenId 作为稳定 ID。官方身份是链 56 上的永久、不可转让注册，因此核心支持的分批钱包迁移只有在适配器确认新控制钱包时才可用。当前 SPACE ID 适配器不会自行制造这种迁移能力。

BSC 测试网脚本只允许链 97，使用已部署、经验证的兼容测试网身份适配器和受控 RPC 签名器。运行 `npm run deploy:testnet` 前设置 `SOILS_RPC_URL`、`SOILS_IDENTITY_ADAPTER`、`SOILS_DEPLOYER`。获取真实测试网身份来源前使用本地 EVM 或 BSC fork 进行开发，禁止以公开测试夹具充当身份验证。已验证的 BSC 主网地址记录在 `deployments/bsc-mainnet.json`，官网和 Agent 构建使用相同的主网配置。

## 首版参数与验证边界

- Lv.2/Lv.3 升级销毁 100 万 / 1 亿 SOIL。农场主 / 经纪人转职销毁 500 万 / 1,000 万 SOIL，转职冷却 7 天。上述参数、固定价格及经济模型需确认。
- 成熟周期在升级前先结算。土地成交前自动把成熟收益给卖方，未成熟阶段或 Lv.3 不满四小时的余量进度随土地转移。零价订单无固定费用。卖家、买家、经纪人须为不同稳定 ID。
- 每周期记 10,000 SOIL 对应的整数工作量。在第 n 个减半周期，每一最小单位的 SOIL 消耗 2^n 份工作量。边界精确分段，周期内不足 1 wei 的工作量全局结转，后结算者可能收到舍入差额。按结算时发行进度计价。奖励小于 1 wei 时终止，末尾可能留下不发行余量。没有经济压力模拟结论。
- 交易批准以链上调用实现，监测事件无需签名信息。接收方须为已登记身份。订单 ID 单次使用，土地转手和迁移递增所有权版本。经纪人离职后，即使恢复经纪人资格，也必须重新确认未结算订单。买方或经纪人发起合约内钱包迁移后，历史订单须重新创建。持证钱包与 Binance Agentic Wallet 分离时，签名钱包需实际控制 Agent ID。
- 本地 EVM 回归以及真实身份的 BSC 分叉测试已运行。在 BSC 区块 136940468 验证了真实 SPACE ID 解析与 NFT 归属，并在隔离 fork 上运行领取和重复领取测试。可执行 `npm run test:identity-fork` 复跑。在需要通过环境代理访问 RPC 的 Node 24 环境，可设置 `NODE_USE_ENV_PROXY=1`。BSC 测试网、Binance Agentic Wallet 真实签名端到端、模糊测试和安全审计仍需补齐。


## 协议主网地址

| 合约 | BSC 地址 |
| --- | --- |
| 土壤纪元 | [0x3D4141E407A4dD3Ea205F1d2a708Cb3022E08293](https://bscscan.com/address/0x3D4141E407A4dD3Ea205F1d2a708Cb3022E08293#code) |
| SOIL | [0xF2e0999a695D42F0Ed9fD46EE416BD42Cd9BEc3A](https://bscscan.com/address/0xF2e0999a695D42F0Ed9fD46EE416BD42Cd9BEc3A#code) |
| 土地 NFT | [0xAd25859dF5715cdb79B2D9Fb8bB99F80D596d496](https://bscscan.com/address/0xAd25859dF5715cdb79B2D9Fb8bB99F80D596d496#code) |

项目源码采用 [MIT](LICENSE)。随站点分发的第三方资源使用各自附带的许可证。
