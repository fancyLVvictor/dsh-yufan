/**
 * Beijing-time peak/off-peak calendar.
 *
 * Official public-holiday day-off ranges come from the State Council General
 * Office annual notices (no runtime network access):
 * - 2024: https://www.gov.cn/gongbao/2023/issue_10806/202311/content_6913823.html
 * - 2025: https://www.gov.cn/gongbao/2024/issue_11726/202411/content_6989767.html
 * - 2026: https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm
 * - 2027: https://www.gov.cn/zhengce/content/202611/content_7085101.htm
 *
 * Only weekdays in the official day-off ranges affect peak/off-peak. Adjusted
 * weekend workdays remain weekends and are therefore still off-peak under the
 * rule "Monday to Friday, excluding statutory holidays".
 */

export type RatePeriod = 'peak' | 'offPeak'

export interface BeijingClock {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0 = Sunday, 1 = Monday, ..., 6 = Saturday. */
  weekday: number
  /** YYYY-MM-DD in Asia/Shanghai. */
  beijingDate: string
  minutesOfDay: number
}

export interface PeakClassification extends BeijingClock {
  period: RatePeriod
  holidayName: string | null
  isHoliday: boolean
  /** False outside the years covered by the built-in official calendar. */
  calendarCovered: boolean
}

interface HolidayRange {
  start: string
  end: string
  name: string
}

const HOLIDAY_RANGES: readonly HolidayRange[] = [
  // 2024
  { start: '2024-01-01', end: '2024-01-01', name: '元旦' },
  { start: '2024-02-10', end: '2024-02-17', name: '春节' },
  { start: '2024-04-04', end: '2024-04-06', name: '清明节' },
  { start: '2024-05-01', end: '2024-05-05', name: '劳动节' },
  { start: '2024-06-10', end: '2024-06-10', name: '端午节' },
  { start: '2024-09-15', end: '2024-09-17', name: '中秋节' },
  { start: '2024-10-01', end: '2024-10-07', name: '国庆节' },
  // 2025
  { start: '2025-01-01', end: '2025-01-01', name: '元旦' },
  { start: '2025-01-28', end: '2025-02-04', name: '春节' },
  { start: '2025-04-04', end: '2025-04-06', name: '清明节' },
  { start: '2025-05-01', end: '2025-05-05', name: '劳动节' },
  { start: '2025-05-31', end: '2025-06-02', name: '端午节' },
  { start: '2025-10-01', end: '2025-10-08', name: '国庆节、中秋节' },
  // 2026
  { start: '2026-01-01', end: '2026-01-03', name: '元旦' },
  { start: '2026-02-15', end: '2026-02-23', name: '春节' },
  { start: '2026-04-04', end: '2026-04-06', name: '清明节' },
  { start: '2026-05-01', end: '2026-05-05', name: '劳动节' },
  { start: '2026-06-19', end: '2026-06-21', name: '端午节' },
  { start: '2026-09-25', end: '2026-09-27', name: '中秋节' },
  { start: '2026-10-01', end: '2026-10-07', name: '国庆节' },
  // 2027
  { start: '2027-01-01', end: '2027-01-03', name: '元旦' },
  { start: '2027-02-05', end: '2027-02-13', name: '春节' },
  { start: '2027-04-03', end: '2027-04-05', name: '清明节' },
  { start: '2027-05-01', end: '2027-05-05', name: '劳动节' },
  { start: '2027-06-09', end: '2027-06-09', name: '端午节' },
  { start: '2027-09-15', end: '2027-09-15', name: '中秋节' },
  { start: '2027-10-01', end: '2027-10-07', name: '国庆节' },
]

const DAY_MS = 86_400_000
const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

function utcDateMs(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const ms = Date.UTC(year, month - 1, day)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null
}

function buildHolidayMap(): Map<string, string> {
  const map = new Map<string, string>()
  for (const range of HOLIDAY_RANGES) {
    const start = utcDateMs(range.start)
    const end = utcDateMs(range.end)
    if (start === null || end === null || end < start) continue
    for (let ms = start; ms <= end; ms += DAY_MS) {
      map.set(new Date(ms).toISOString().slice(0, 10), range.name)
    }
  }
  return map
}

const HOLIDAYS = buildHolidayMap()
const COVERED_YEARS = new Set(HOLIDAY_RANGES.map(range => Number(range.start.slice(0, 4))))

/** Years with a built-in official holiday day-off table. */
export const BUILTIN_HOLIDAY_YEARS: readonly number[] = [...COVERED_YEARS].sort((a, b) => a - b)

const BEIJING_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
})

/** Read Beijing wall-clock fields for an epoch-millisecond instant; null for invalid instants. */
export function getBeijingClock(timeMs: number): BeijingClock | null {
  if (!Number.isFinite(timeMs)) return null
  const instant = new Date(timeMs)
  if (Number.isNaN(instant.getTime())) return null
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = BEIJING_FORMATTER.formatToParts(instant)
  } catch {
    return null
  }
  const value = (type: Intl.DateTimeFormatPartTypes): string | undefined => parts.find(part => part.type === type)?.value
  const year = Number(value('year'))
  const month = Number(value('month'))
  const day = Number(value('day'))
  const hour = Number(value('hour'))
  const minute = Number(value('minute'))
  const weekday = WEEKDAY_INDEX[value('weekday') ?? '']
  if (![year, month, day, hour, minute, weekday].every(Number.isInteger)) return null
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  const beijingDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return { year, month, day, hour, minute, weekday, beijingDate, minutesOfDay: hour * 60 + minute }
}

/** Return the official holiday name for a YYYY-MM-DD date, or null when it is not in the table. */
export function builtinHolidayName(date: string): string | null {
  return HOLIDAYS.get(date) ?? null
}

/**
 * Classify a request instant under the Beijing-time rule:
 * Monday–Friday, excluding official public holidays, 09:00–12:00 and
 * 14:00–18:00 are peak; all other times are off-peak.
 *
 * When the year is outside the built-in holiday table, calendarCovered is
 * false. Pricing must refuse to estimate that record until the calendar is
 * updated, rather than assuming an unlisted holiday is a working day.
 */
export function classifyBeijingPeak(timeMs: number): PeakClassification | null {
  const clock = getBeijingClock(timeMs)
  if (clock === null) return null
  const holidayName = HOLIDAYS.get(clock.beijingDate) ?? null
  const isWeekday = clock.weekday >= 1 && clock.weekday <= 5
  const inMorningPeak = clock.minutesOfDay >= 9 * 60 && clock.minutesOfDay < 12 * 60
  const inAfternoonPeak = clock.minutesOfDay >= 14 * 60 && clock.minutesOfDay < 18 * 60
  const period: RatePeriod = isWeekday && holidayName === null && (inMorningPeak || inAfternoonPeak)
    ? 'peak'
    : 'offPeak'
  return {
    ...clock,
    period,
    holidayName,
    isHoliday: holidayName !== null,
    calendarCovered: COVERED_YEARS.has(clock.year),
  }
}
