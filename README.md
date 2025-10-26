# Binance Listing Monitor

Node.js 工具，用于统计和监控币安现货与合约（USDT 永续）新上币的交易数据。脚本会定期抓取最新上币列表，输出交易量、涨跌幅等关键指标，并在发现新上币时记录日志。

## 快速开始

1. 安装依赖：
   ```bash
   npm install
   ```
2. 运行监控：
   ```bash
   npm start
   ```

首次运行会在项目根目录创建 `binance-listings-cache.json` 用于记录已知的上币时间，从而在后续周期中识别新增项目。

## 配置

通过环境变量调整监控行为：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BINANCE_MONITOR_INTERVAL_MS` | `60000` | 轮询间隔（毫秒） |
| `BINANCE_MONITOR_RECENT_DAYS` | `7` | 统计最近多少天内的上币 |
| `BINANCE_MONITOR_QUOTES` | `USDT,BUSD,FDUSD,USDC` | 关注的计价货币列表，逗号分隔 |
| `BINANCE_MONITOR_TOP_VOLUME` | `10` | 报表中显示交易量/涨幅榜的条数 |
| `BINANCE_MONITOR_CACHE` | `./binance-listings-cache.json` | 缓存文件路径 |
| `BINANCE_SPOT_BASE_URL` | `https://api.binance.com` | 现货 API 基地址 |
| `BINANCE_FUTURES_BASE_URL` | `https://fapi.binance.com` | 合约 API 基地址 |
| `BINANCE_MONITOR_TIMEOUT_MS` | `10000` | HTTP 请求超时（毫秒） |
| `LOG_LEVEL` | `info` | 日志级别（`trace` - `fatal`） |

如果需要本地可读日志，可安装 `pino-pretty` 并将 `NODE_ENV` 设置为 `development`：

```bash
npm install --save-dev pino-pretty
NODE_ENV=development npm start
```

## 输出内容

每次轮询结果会以结构化日志输出，包含：

- `newSpotCount` / `newFuturesCount`：新的上币数量。
- `spotSummary` / `futuresSummary`：
  - `totalListed`：统计范围内的上币数量。
  - `withStats`：成功获取 24 小时行情的数量。
  - `topVolume`：按成交额排序的前 N 个交易对。
  - `topMovers`：按涨跌幅绝对值排序的前 N 个交易对。

示例：

```json
{
  "level": 30,
  "time": 1700000000000,
  "msg": "Binance listings report",
  "newSpotCount": 1,
  "newFuturesCount": 0,
  "spotSummary": {
    "label": "spot",
    "totalListed": 5,
    "topVolume": [
      {
        "symbol": "ABCUSDT",
        "stats": {
          "lastPrice": 1.23,
          "quoteVolume": 1234567
        }
      }
    ]
  }
}
```

## 二次开发

`src/monitor.js` 导出 `BinanceMonitor` 类，如需集成到其他服务，可直接 `import` 并调用 `runOnce()` 获取即时报表，或使用 `watch()` 启动持续监控。

## 注意事项

- 合约部分默认使用 Binance USDT 永续（`fapi`）端点，如需支持币本位或交割合约，可添加额外请求。
- 接口存在速率限制，脚本对 24 小时行情请求做了 100 个交易对的批量分块与轻量延迟，如需更高频率请自行优化或增加缓存。
- 建议在正式环境配置代理或错误告警，保证网络异常时仍能感知到监控失败。
