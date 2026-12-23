/** Validated host-local configuration for 鱼饭. Price values live only in pricing.defaults. */

import z from '@deepseek-ai/schemastery'

/** Prices are decimal yuan-per-million-token strings so pricing can parse them into integers. */
export interface PriceRateTable {
  cacheHit: string
  cacheMiss: string
  output: string
}

export interface CustomPriceTable {
  model: string
  currency: string
  effectiveDate: string
  peak: PriceRateTable
  offPeak: PriceRateTable
}

export interface YufanConfig {
  displayCurrency: string
  balancePollingMs: number
  enableBalance: boolean
  deepseekApiKey: string
  enableArkReconcile: boolean
  arkAccessKeyId: string
  arkSecretAccessKey: string
  arkReconcileDelayMs: number
  arkMaxRetry: number
  customPriceTables: CustomPriceTable[]
  panelPosition: string
  collapsed: boolean
}

const decimalPrice = z.string()
  .pattern(/^\d+(?:\.\d{1,6})?$/)
  .description('非负十进制价格字符串（元/百万 token，最多 6 位小数）')

const priceRatesSchema = z.object({
  cacheHit: decimalPrice,
  cacheMiss: decimalPrice,
  output: decimalPrice,
})

const customPriceTableSchema = z.object({
  model: z.string().min(1),
  currency: z.string().pattern(/^[A-Z]{3}$/),
  effectiveDate: z.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
  peak: priceRatesSchema,
  offPeak: priceRatesSchema,
})

export const Config = z.object({
  displayCurrency: z.string().pattern(/^[A-Z]{3}$/).default('CNY')
    .description('展示币种代码；只匹配同币种价格表，不换汇'),
  balancePollingMs: z.number().step(1).min(1).default(300000)
    .description('DeepSeek 余额轮询间隔（毫秒）'),
  enableBalance: z.boolean().default(true)
    .description('是否允许查询 DeepSeek 余额；没有可用 Key 时不发请求'),
  deepseekApiKey: z.string().default('')
    .description('仅 Host 本地使用的 DeepSeek API Key；非空时始终优先使用本 Key，为空时才回退宿主 DEEPSEEK_API_KEY 凭据。'),
  enableArkReconcile: z.boolean().default(false)
    .description('是否启用火山方舟官方用量对账'),
  arkAccessKeyId: z.string().default('')
    .description('仅 Host 本地使用的火山引擎 Access Key ID，不进入客户端'),
  arkSecretAccessKey: z.string().default('')
    .description('仅 Host 本地使用的火山引擎 Secret Access Key，不进入客户端或日志'),
  arkReconcileDelayMs: z.number().step(1).min(0).default(300000)
    .description('请求结束后首次对账的延迟（毫秒）'),
  arkMaxRetry: z.number().step(1).min(0).max(100).default(6)
    .description('火山方舟对账失败后的最大重试次数'),
  customPriceTables: z.array(customPriceTableSchema).default([])
    .description('自定义模型价格表；用于新增模型、币种或价格版本，同键时覆盖内置表'),
  panelPosition: z.string().pattern(/^(?:右下|左下|右上|左上)$/).default('右下')
    .description('悬浮面板初始停靠角'),
  collapsed: z.boolean().default(false)
    .description('悬浮面板初始是否折叠'),
})
