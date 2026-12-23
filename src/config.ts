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
  customPriceTables: z.array(customPriceTableSchema).default([])
    .description('自定义模型价格表；用于新增模型、币种或价格版本，同键时覆盖内置表'),
  panelPosition: z.string().pattern(/^(?:右下|左下|右上|左上)$/).default('右下')
    .description('悬浮面板初始停靠角'),
  collapsed: z.boolean().default(false)
    .description('悬浮面板初始是否折叠'),
})
