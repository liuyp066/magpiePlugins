# Magpie Plugins Collection

本地自定义与收集的 [Magpie](https://usemagpie.ai) 插件合集。

## 包含插件

### 1. `magpie-zhipu-agentmore` (智谱清言 AgentMore 订阅插件)
将智谱清言 (`https://agentmore.chatglm.cn`) 的免费/任务赠送积分接入 Magpie 网关：
- **支持模型**：`glm-5.3`、`glm-5.3-max` (极致推理)、`glm-5.3-flash` (低耗积分)
- **积分与有效期监控**：自动获取剩余总积分，并按到期时间分批展示（今日签到 24h 到期、邀请奖励 30 天到期、任务奖励 365 天到期），完美对接 Magpie「智能 / 额度优先」路由策略（快到期的积分优先消耗）
- **每日自动签到**：内置 `checkin` 钩子，每日自动领取 200 登录积分
- **自动续期**：支持 `chatglm_refresh_token` 自动刷新 Access Token

#### 安装与登录方式
1. 在 Magpie 的 **「扩展 -> 插件 -> 发现」** 底部输入框填入本地路径（如 `./magpie-zhipu-agentmore`）点击安装。
2. 在 **「模型 -> 供应商」** 中点击 **「智谱清言 AgentMore」**。
3. 浏览器打开 `https://agentmore.chatglm.cn` 登录账号，按 `F12` -> `Application` -> `Cookies`，复制 `chatglm_refresh_token` 的值粘贴即可登录。

---

### 2. `magpie-agent-trae` (Trae CN Agent 插件)
在 Windows 下的 Trae CN 客户端中使用 Magpie 网关配置的所有模型（Forked from `lmy414/magpie-agent-trae`）。
