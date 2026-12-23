// src/aggregator.ts
function emptyUsageMetrics() {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    requestCount: 0,
    unreportedUsageCount: 0,
    failedAttemptCount: 0,
    abortedAttemptCount: 0,
    otherAttemptCount: 0,
    durationMs: 0,
    timedOutputTokens: 0
  };
}
function mergeUsageMetrics(metricsList) {
  const merged = emptyUsageMetrics();
  for (const metrics of metricsList) {
    merged.inputTokens += metrics.inputTokens;
    merged.cacheReadTokens += metrics.cacheReadTokens;
    merged.cacheWriteTokens += metrics.cacheWriteTokens;
    merged.outputTokens += metrics.outputTokens;
    merged.totalTokens += metrics.totalTokens;
    merged.requestCount += metrics.requestCount;
    merged.unreportedUsageCount += metrics.unreportedUsageCount;
    merged.failedAttemptCount += metrics.failedAttemptCount;
    merged.abortedAttemptCount += metrics.abortedAttemptCount;
    merged.otherAttemptCount += metrics.otherAttemptCount;
    merged.durationMs += metrics.durationMs;
    merged.timedOutputTokens += metrics.timedOutputTokens;
  }
  return merged;
}
function accumulate(metrics, usage, durationMs) {
  metrics.requestCount += 1;
  if (usage === null) {
    metrics.unreportedUsageCount += 1;
    return;
  }
  metrics.inputTokens += usage.inputTokens;
  metrics.cacheReadTokens += usage.cacheReadTokens;
  metrics.cacheWriteTokens += usage.cacheWriteTokens;
  metrics.outputTokens += usage.outputTokens;
  metrics.totalTokens += usage.totalTokens;
  if (durationMs !== null && Number.isFinite(durationMs) && durationMs > 0) {
    metrics.durationMs += Math.round(durationMs);
    metrics.timedOutputTokens += usage.outputTokens;
  }
}
function averageTokensPerSecond(metrics) {
  if (metrics.durationMs <= 0) return null;
  return metrics.timedOutputTokens / (metrics.durationMs / 1e3);
}
var UsageAggregator = class {
  sessions = /* @__PURE__ */ new Map();
  seenStepKeys = /* @__PURE__ */ new Set();
  seenMessageIds = /* @__PURE__ */ new Map();
  getSession(sessionId) {
    return this.sessions.get(sessionId);
  }
  listSessions() {
    return [...this.sessions.values()];
  }
  getTurn(sessionId, turn) {
    return this.sessions.get(sessionId)?.turns.find((item) => item.turn === turn);
  }
  recordTurnStart(sessionId, turn, time) {
    const session = this.ensureSession(sessionId);
    const item = this.ensureTurn(session, turn, time);
    session.currentTurn = session.currentTurn === null ? turn : Math.max(session.currentTurn, turn);
    item.openedAt = item.openedAt === null ? time : Math.min(item.openedAt, time);
    if (item.closedAt !== null && item.closedAt < time) item.closedAt = null;
    return session;
  }
  recordTurnEnd(sessionId, turn, time) {
    const session = this.ensureSession(sessionId);
    const item = this.ensureTurn(session, turn, time);
    if (item.openedAt === null || time < item.openedAt) item.openedAt = time;
    item.closedAt = time;
    return session;
  }
  /**
   * Record a failed, retried, cancelled, or otherwise message-less attempt.
   * It contributes zero token buckets and does not increment requestCount.
   */
  recordAttempt(sessionId, input) {
    const session = this.ensureSession(sessionId);
    const item = this.ensureTurn(session, input.turn, input.time);
    session.currentTurn = session.currentTurn === null ? input.turn : Math.max(session.currentTurn, input.turn);
    const field = input.outcome === "error" ? "failedAttemptCount" : input.outcome === "aborted" ? "abortedAttemptCount" : "otherAttemptCount";
    session[field] += 1;
    item[field] += 1;
    return session;
  }
  /**
   * Book one committed assistant/message exactly once. A null usage still
   * increments requestCount/unreportedUsageCount, but contributes no tokens.
   */
  bookStep(sessionId, input) {
    const session = this.ensureSession(sessionId);
    if (this.seenStepKeys.has(input.key)) return { added: false, duplicate: "key", state: session };
    const ids = this.seenMessageIds.get(sessionId) ?? /* @__PURE__ */ new Set();
    if (ids.has(input.messageId)) return { added: false, duplicate: "message", state: session };
    const turn = this.ensureTurn(session, input.turn, input.time);
    if (session.currentTurn === null || input.turn > session.currentTurn) session.currentTurn = input.turn;
    const durationMs = input.durationMs !== null && Number.isFinite(input.durationMs) && input.durationMs >= 0 ? input.durationMs : null;
    const record = {
      ...input,
      sessionId,
      usage: input.usage === null ? null : { ...input.usage },
      durationMs
    };
    accumulate(session, record.usage, record.durationMs);
    accumulate(turn, record.usage, record.durationMs);
    turn.steps.push(record);
    this.seenStepKeys.add(input.key);
    ids.add(input.messageId);
    this.seenMessageIds.set(sessionId, ids);
    return { added: true, state: session };
  }
  ensureSession(sessionId) {
    let session = this.sessions.get(sessionId);
    if (session === void 0) {
      session = { ...emptyUsageMetrics(), sessionId, currentTurn: null, turns: [] };
      this.sessions.set(sessionId, session);
    }
    return session;
  }
  ensureTurn(session, turn, time) {
    let item = session.turns.find((candidate) => candidate.turn === turn);
    if (item === void 0) {
      item = {
        ...emptyUsageMetrics(),
        turn,
        openedAt: Number.isFinite(time) ? time : null,
        closedAt: null,
        steps: []
      };
      session.turns.push(item);
    }
    return item;
  }
};

// src/api-ark.ts
import { createHash, createHmac } from "node:crypto";

// src/calendar.ts
var HOLIDAY_RANGES = [
  // 2024
  { start: "2024-01-01", end: "2024-01-01", name: "元旦" },
  { start: "2024-02-10", end: "2024-02-17", name: "春节" },
  { start: "2024-04-04", end: "2024-04-06", name: "清明节" },
  { start: "2024-05-01", end: "2024-05-05", name: "劳动节" },
  { start: "2024-06-10", end: "2024-06-10", name: "端午节" },
  { start: "2024-09-15", end: "2024-09-17", name: "中秋节" },
  { start: "2024-10-01", end: "2024-10-07", name: "国庆节" },
  // 2025
  { start: "2025-01-01", end: "2025-01-01", name: "元旦" },
  { start: "2025-01-28", end: "2025-02-04", name: "春节" },
  { start: "2025-04-04", end: "2025-04-06", name: "清明节" },
  { start: "2025-05-01", end: "2025-05-05", name: "劳动节" },
  { start: "2025-05-31", end: "2025-06-02", name: "端午节" },
  { start: "2025-10-01", end: "2025-10-08", name: "国庆节、中秋节" },
  // 2026
  { start: "2026-01-01", end: "2026-01-03", name: "元旦" },
  { start: "2026-02-15", end: "2026-02-23", name: "春节" },
  { start: "2026-04-04", end: "2026-04-06", name: "清明节" },
  { start: "2026-05-01", end: "2026-05-05", name: "劳动节" },
  { start: "2026-06-19", end: "2026-06-21", name: "端午节" },
  { start: "2026-09-25", end: "2026-09-27", name: "中秋节" },
  { start: "2026-10-01", end: "2026-10-07", name: "国庆节" },
  // 2027
  { start: "2027-01-01", end: "2027-01-03", name: "元旦" },
  { start: "2027-02-05", end: "2027-02-13", name: "春节" },
  { start: "2027-04-03", end: "2027-04-05", name: "清明节" },
  { start: "2027-05-01", end: "2027-05-05", name: "劳动节" },
  { start: "2027-06-09", end: "2027-06-09", name: "端午节" },
  { start: "2027-09-15", end: "2027-09-15", name: "中秋节" },
  { start: "2027-10-01", end: "2027-10-07", name: "国庆节" }
];
var DAY_MS = 864e5;
var WEEKDAY_INDEX = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};
function utcDateMs(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}
function buildHolidayMap() {
  const map = /* @__PURE__ */ new Map();
  for (const range of HOLIDAY_RANGES) {
    const start = utcDateMs(range.start);
    const end = utcDateMs(range.end);
    if (start === null || end === null || end < start) continue;
    for (let ms = start; ms <= end; ms += DAY_MS) {
      map.set(new Date(ms).toISOString().slice(0, 10), range.name);
    }
  }
  return map;
}
var HOLIDAYS = buildHolidayMap();
var COVERED_YEARS = new Set(HOLIDAY_RANGES.map((range) => Number(range.start.slice(0, 4))));
var BUILTIN_HOLIDAY_YEARS = [...COVERED_YEARS].sort((a, b) => a - b);
var BEIJING_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23"
});
function getBeijingClock(timeMs) {
  if (!Number.isFinite(timeMs)) return null;
  const instant = new Date(timeMs);
  if (Number.isNaN(instant.getTime())) return null;
  let parts;
  try {
    parts = BEIJING_FORMATTER.formatToParts(instant);
  } catch {
    return null;
  }
  const value = (type) => parts.find((part) => part.type === type)?.value;
  const year = Number(value("year"));
  const month = Number(value("month"));
  const day = Number(value("day"));
  const hour = Number(value("hour"));
  const minute = Number(value("minute"));
  const weekday = WEEKDAY_INDEX[value("weekday") ?? ""];
  if (![year, month, day, hour, minute, weekday].every(Number.isInteger)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const beijingDate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, hour, minute, weekday, beijingDate, minutesOfDay: hour * 60 + minute };
}
function classifyBeijingPeak(timeMs) {
  const clock = getBeijingClock(timeMs);
  if (clock === null) return null;
  const holidayName = HOLIDAYS.get(clock.beijingDate) ?? null;
  const isWeekday = clock.weekday >= 1 && clock.weekday <= 5;
  const inMorningPeak = clock.minutesOfDay >= 9 * 60 && clock.minutesOfDay < 12 * 60;
  const inAfternoonPeak = clock.minutesOfDay >= 14 * 60 && clock.minutesOfDay < 18 * 60;
  const period = isWeekday && holidayName === null && (inMorningPeak || inAfternoonPeak) ? "peak" : "offPeak";
  return {
    ...clock,
    period,
    holidayName,
    isHoliday: holidayName !== null,
    calendarCovered: COVERED_YEARS.has(clock.year)
  };
}

// src/api-ark.ts
var ARK_HOST = "ark.cn-beijing.volcengineapi.com";
var ARK_REGION = "cn-beijing";
var ARK_SERVICE = "ark";
var ARK_VERSION = "2024-01-01";
var MAX_TIMER_MS = 2147483647;
var MAX_BACKOFF_EXPONENT = 30;
var SIGNED_HEADERS = "content-type;host;x-content-sha256;x-date";
var CONTENT_TYPE = "application/json";
var ArkRequestError = class extends Error {
  constructor(code) {
    super(code);
    this.code = code;
    this.name = "ArkRequestError";
  }
  code;
};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function hmacSha256(key, value) {
  return createHmac("sha256", key).update(value, "utf8").digest();
}
function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}
function formatXDate(now) {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}
function signArkRequest(options) {
  const host = options.host ?? ARK_HOST;
  const now = options.now ?? /* @__PURE__ */ new Date();
  const xDate = formatXDate(now);
  const shortDate = xDate.slice(0, 8);
  const contentSha256 = sha256Hex(options.body);
  const query = `Action=${encodeRfc3986(options.action)}&Version=${encodeRfc3986(ARK_VERSION)}`;
  const canonicalHeaders = [
    `content-type:${CONTENT_TYPE}`,
    `host:${host}`,
    `x-content-sha256:${contentSha256}`,
    `x-date:${xDate}`,
    ""
  ].join("\n");
  const canonicalRequest = ["POST", "/", query, canonicalHeaders, SIGNED_HEADERS, contentSha256].join("\n");
  const credentialScope = `${shortDate}/${ARK_REGION}/${ARK_SERVICE}/request`;
  const stringToSign = ["HMAC-SHA256", xDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmacSha256(options.secretAccessKey, shortDate);
  const kRegion = hmacSha256(kDate, ARK_REGION);
  const kService = hmacSha256(kRegion, ARK_SERVICE);
  const kSigning = hmacSha256(kService, "request");
  const signature = hmacSha256(kSigning, stringToSign).toString("hex");
  const authorization = `HMAC-SHA256 Credential=${options.accessKeyId}/${credentialScope}, SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`;
  return {
    url: `https://${host}/?${query}`,
    headers: {
      "Content-Type": CONTENT_TYPE,
      "X-Date": xDate,
      "X-Content-Sha256": contentSha256,
      "Authorization": authorization,
      "Accept": CONTENT_TYPE
    },
    body: options.body,
    xDate,
    contentSha256,
    canonicalRequest,
    stringToSign
  };
}
function readCount(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === "string" && /^(?:0|[1-9]\d*)$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}
function safeSum(values) {
  let total = 0;
  for (const value of values) {
    total += value;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}
function extractResult(raw) {
  if (!isRecord(raw)) return { ok: false, error: "invalid-response" };
  if (isRecord(raw.ResponseMetadata) && isRecord(raw.ResponseMetadata.Error)) {
    const code = raw.ResponseMetadata.Error.Code;
    if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code)) return { ok: false, error: `ark:${code}` };
    return { ok: false, error: "ark-api-error" };
  }
  if (!isRecord(raw.Result)) return { ok: false, error: "invalid-response" };
  return { ok: true, value: raw.Result };
}
function parseArkAggregateUsage(raw, model) {
  const envelope = extractResult(raw);
  if (!envelope.ok) return envelope;
  const result = envelope.value;
  if (!Array.isArray(result.Fields) || !Array.isArray(result.Data)) return { ok: false, error: "invalid-response" };
  const columns = /* @__PURE__ */ new Map();
  for (const [index, field] of result.Fields.entries()) {
    if (isRecord(field) && typeof field.Name === "string") columns.set(field.Name, index);
  }
  const inputIndex = columns.get("InputTokens");
  const outputIndex = columns.get("OutputTokens");
  if (inputIndex === void 0 || outputIndex === void 0) return { ok: false, error: "invalid-response" };
  const totalIndex = columns.get("TotalTokens");
  const countIndex = columns.get("ReqCnt");
  const modelIndex = columns.get("ModelName");
  if (result.Data.length === 0) return { ok: false, error: "empty-result" };
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let requestCount = 0;
  let rows = 0;
  for (const row of result.Data) {
    if (!Array.isArray(row)) return { ok: false, error: "invalid-response" };
    if (modelIndex !== void 0 && row[modelIndex] !== void 0 && String(row[modelIndex]) !== model) continue;
    const input = readCount(row[inputIndex]);
    const output = readCount(row[outputIndex]);
    const total = totalIndex === void 0 ? input === null || output === null ? null : input + output : readCount(row[totalIndex]);
    const count = countIndex === void 0 ? null : readCount(row[countIndex]);
    if (input === null || output === null || total === null || countIndex !== void 0 && count === null) {
      return { ok: false, error: "invalid-response" };
    }
    const nextInput = safeSum([inputTokens, input]);
    const nextOutput = safeSum([outputTokens, output]);
    const nextTotal = safeSum([totalTokens, total]);
    const nextCount = count === null ? requestCount : safeSum([requestCount, count]);
    if (nextInput === null || nextOutput === null || nextTotal === null || nextCount === null) {
      return { ok: false, error: "invalid-response" };
    }
    inputTokens = nextInput;
    outputTokens = nextOutput;
    totalTokens = nextTotal;
    requestCount = nextCount;
    rows += 1;
  }
  if (rows === 0) return { ok: false, error: "empty-result" };
  return {
    ok: true,
    value: {
      inputTokens,
      outputTokens,
      totalTokens,
      cacheHitTokens: null,
      requestCount: countIndex === void 0 ? null : requestCount
    }
  };
}
function parseArkRequestUsage(raw) {
  const envelope = extractResult(raw);
  if (!envelope.ok) return envelope;
  const records = envelope.value.Records;
  if (!Array.isArray(records)) return { ok: false, error: "invalid-response" };
  if (records.length === 0) return { ok: false, error: "empty-result" };
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheHitTokens = 0;
  let hasCacheHit = false;
  let tokenRecords = 0;
  for (const record of records) {
    if (!isRecord(record)) return { ok: false, error: "invalid-response" };
    const input = readCount(record.InputTokens);
    const output = readCount(record.OutputTokens);
    if (input === null && output === null) continue;
    if (input === null || output === null) return { ok: false, error: "invalid-response" };
    const cache = readCount(record.CacheHitTokens);
    const nextInput = safeSum([inputTokens, input]);
    const nextOutput = safeSum([outputTokens, output]);
    const nextCache = cache === null ? cacheHitTokens : safeSum([cacheHitTokens, cache]);
    if (nextInput === null || nextOutput === null || nextCache === null) return { ok: false, error: "invalid-response" };
    inputTokens = nextInput;
    outputTokens = nextOutput;
    if (cache !== null) {
      cacheHitTokens = nextCache;
      hasCacheHit = true;
    }
    tokenRecords += 1;
  }
  if (tokenRecords === 0) return { ok: false, error: "empty-result" };
  const totalTokens = safeSum([inputTokens, outputTokens]);
  if (totalTokens === null) return { ok: false, error: "invalid-response" };
  return {
    ok: true,
    value: {
      inputTokens,
      outputTokens,
      totalTokens,
      cacheHitTokens: hasCacheHit ? cacheHitTokens : null,
      requestCount: null
    }
  };
}
function compareArkTotals(local, official) {
  if (official.inputTokens === null || official.outputTokens === null || official.totalTokens === null) return false;
  if (local.inputTokens !== official.inputTokens) return false;
  if (local.outputTokens !== official.outputTokens) return false;
  if (local.totalTokens !== official.totalTokens) return false;
  if (official.cacheHitTokens !== null && local.cacheHitTokens !== official.cacheHitTokens) return false;
  if (official.requestCount !== null && local.requestCount !== official.requestCount) return false;
  return true;
}
function retryDelayMs(baseDelayMs, failedAttempts) {
  if (baseDelayMs <= 0) return 0;
  const multiplier = 2 ** Math.min(Math.max(0, failedAttempts), MAX_BACKOFF_EXPONENT);
  return Math.min(Number.MAX_SAFE_INTEGER, baseDelayMs * multiplier);
}
function failureCode(error) {
  if (error instanceof ArkRequestError) return error.code;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "timeout";
  return "network-error";
}
function localTotals(usage) {
  if (usage === null) {
    return { inputTokens: null, outputTokens: null, totalTokens: null, cacheHitTokens: null, requestCount: null };
  }
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cacheHitTokens: usage.cacheReadTokens,
    requestCount: 1
  };
}
function addLocalTotals(base, extra2) {
  return {
    inputTokens: (base.inputTokens ?? 0) + (extra2.inputTokens ?? 0),
    outputTokens: (base.outputTokens ?? 0) + (extra2.outputTokens ?? 0),
    totalTokens: (base.totalTokens ?? 0) + (extra2.totalTokens ?? 0),
    cacheHitTokens: (base.cacheHitTokens ?? 0) + (extra2.cacheHitTokens ?? 0),
    requestCount: (base.requestCount ?? 0) + (extra2.requestCount ?? 0)
  };
}
var ArkReconciler = class {
  constructor(config, fetchImpl = fetch, now = Date.now) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.enabled = config.enableArkReconcile === true;
    this.configured = config.arkAccessKeyId.trim().length > 0 && config.arkSecretAccessKey.trim().length > 0;
  }
  config;
  fetchImpl;
  now;
  targets = /* @__PURE__ */ new Map();
  timers = /* @__PURE__ */ new Map();
  controllers = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  enabled;
  configured;
  disposed = false;
  getState() {
    if (!this.enabled) return { status: "disabled", targets: [] };
    if (!this.configured) return { status: "unconfigured", targets: [] };
    const targets = [...this.targets.values()].map((target) => ({
      key: target.key,
      scope: target.scope,
      model: target.model,
      periodKey: target.periodKey,
      stepKeys: [...target.steps.keys()],
      local: { ...target.local },
      official: target.official === null ? null : { ...target.official },
      status: target.status,
      attempts: target.attempts,
      maxAttempts: 1 + this.config.arkMaxRetry,
      nextAttemptAt: target.nextAttemptAt,
      error: target.error,
      updatedAt: target.updatedAt
    }));
    if (targets.length === 0) return { status: "idle", targets };
    const status = targets.some((target) => target.status === "waiting" || target.status === "querying") ? "pending" : targets.every((target) => target.status === "calibrated") ? "calibrated" : targets.some((target) => target.status === "mismatch") ? "mismatch" : "error";
    return { status, targets };
  }
  /** Subscribe to state transitions for SSE/UI publication; never passes secrets. */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
      }
    }
  }
  /**
   * Add one committed usage-bearing step to reconciliation.
   * Real requestId -> single-request endpoint; absent -> day+model aggregate endpoint.
   */
  track(step) {
    if (this.disposed || !this.enabled || !this.configured) return;
    if (step.usage === null) return;
    const model = step.model.trim();
    if (model.length === 0) return;
    const requestTime = step.time;
    const endTime = step.time + (step.durationMs ?? 0);
    if (!Number.isFinite(requestTime) || !Number.isFinite(endTime)) return;
    const endClock = getBeijingClock(endTime);
    const startClock = getBeijingClock(requestTime);
    if (endClock === null || startClock === null) return;
    const requestId = step.requestId?.trim() ?? "";
    const isRequest = requestId.length > 0;
    const key = isRequest ? `request:${step.key}` : `aggregate:${startClock.beijingDate}:${model}`;
    const dueAt = endTime + Math.max(0, this.config.arkReconcileDelayMs);
    const local = localTotals(step.usage);
    const existing = this.targets.get(key);
    if (existing !== void 0) {
      if (existing.steps.has(step.key)) return;
      existing.steps.set(step.key, step);
      existing.local = isRequest ? local : addLocalTotals(existing.local, local);
      existing.revision += 1;
      const wasWaiting = existing.status === "waiting" && existing.nextAttemptAt !== null && existing.nextAttemptAt > this.now();
      this.cancelActivity(key);
      existing.attempts = 0;
      existing.official = null;
      existing.status = "waiting";
      existing.error = null;
      existing.nextAttemptAt = wasWaiting ? Math.max(existing.nextAttemptAt ?? 0, dueAt) : dueAt;
      existing.updatedAt = null;
      this.schedule(existing);
      this.notify();
      return;
    }
    const target = {
      key,
      scope: isRequest ? "request" : "aggregate",
      model,
      periodKey: isRequest ? requestId : startClock.beijingDate,
      steps: /* @__PURE__ */ new Map([[step.key, step]]),
      local,
      official: null,
      status: "waiting",
      attempts: 0,
      nextAttemptAt: dueAt,
      error: null,
      updatedAt: null,
      revision: 1
    };
    this.targets.set(key, target);
    this.schedule(target);
    this.notify();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.listeners.clear();
  }
  cancelActivity(key) {
    const timer = this.timers.get(key);
    if (timer !== void 0) clearTimeout(timer);
    this.timers.delete(key);
    const controller = this.controllers.get(key);
    if (controller !== void 0) controller.abort();
    this.controllers.delete(key);
  }
  schedule(target) {
    const existing = this.timers.get(target.key);
    if (existing !== void 0) clearTimeout(existing);
    this.timers.delete(target.key);
    if (this.disposed || target.nextAttemptAt === null) return;
    const wait = Math.min(MAX_TIMER_MS, Math.max(0, target.nextAttemptAt - this.now()));
    const revision = target.revision;
    const timer = setTimeout(() => {
      this.timers.delete(target.key);
      const current = this.targets.get(target.key);
      if (this.disposed || current === void 0 || current.revision !== revision) return;
      if (current.nextAttemptAt !== null && this.now() < current.nextAttemptAt) {
        this.schedule(current);
        return;
      }
      void this.execute(current.key, revision);
    }, wait);
    timer.unref?.();
    this.timers.set(target.key, timer);
  }
  async execute(key, revision) {
    const target = this.targets.get(key);
    if (this.disposed || target === void 0 || target.revision !== revision) return;
    target.status = "querying";
    target.attempts += 1;
    target.error = null;
    target.nextAttemptAt = null;
    this.notify();
    const controller = new AbortController();
    this.controllers.set(key, controller);
    try {
      const request = this.buildRequest(target);
      const timeoutMs = Math.max(1, this.config.arkReconcileDelayMs);
      const signal = typeof AbortSignal.any === "function" ? AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]) : controller.signal;
      const response = await this.fetchImpl(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal
      });
      if (this.disposed || target.revision !== revision) return;
      if (!response.ok) throw new ArkRequestError(`HTTP ${response.status}`);
      let raw;
      try {
        raw = await response.json();
      } catch {
        throw new ArkRequestError("invalid-response");
      }
      if (this.disposed || target.revision !== revision) return;
      const parsed = target.scope === "request" ? parseArkRequestUsage(raw) : parseArkAggregateUsage(raw, target.model);
      if (!parsed.ok) throw new ArkRequestError(parsed.error);
      target.official = parsed.value;
      target.status = compareArkTotals(target.local, parsed.value) ? "calibrated" : "mismatch";
      target.error = null;
      target.updatedAt = this.now();
      this.notify();
    } catch (error) {
      if (this.disposed || target.revision !== revision) return;
      target.error = failureCode(error);
      if (target.attempts <= this.config.arkMaxRetry) {
        target.status = "waiting";
        target.nextAttemptAt = this.now() + retryDelayMs(this.config.arkReconcileDelayMs, target.attempts);
        this.schedule(target);
        this.notify();
      } else {
        target.status = "error";
        target.nextAttemptAt = null;
        target.updatedAt = this.now();
        this.notify();
      }
    } finally {
      if (this.controllers.get(key) === controller) this.controllers.delete(key);
    }
  }
  buildRequest(target) {
    if (target.scope === "request") {
      const step = [...target.steps.values()][0];
      if (step === void 0) throw new ArkRequestError("invalid-request");
      const endTime = step.time + (step.durationMs ?? 0);
      const clock = getBeijingClock(endTime);
      if (clock === null) throw new ArkRequestError("invalid-request");
      const queryHour = `${clock.beijingDate} ${String(clock.hour).padStart(2, "0")}:00:00`;
      const body2 = JSON.stringify({ QueryHour: queryHour, RequestID: target.periodKey });
      return signArkRequest({
        action: "GetInferenceRequestUsage",
        body: body2,
        accessKeyId: this.config.arkAccessKeyId.trim(),
        secretAccessKey: this.config.arkSecretAccessKey.trim(),
        now: new Date(this.now())
      });
    }
    const date2 = target.periodKey;
    const body = JSON.stringify({
      QueryInterval: "Hour",
      StartTime: date2,
      EndTime: date2,
      Filters: [{ Key: "ModelName", Values: [target.model] }]
    });
    return signArkRequest({
      action: "GetInferenceUsage",
      body,
      accessKeyId: this.config.arkAccessKeyId.trim(),
      secretAccessKey: this.config.arkSecretAccessKey.trim(),
      now: new Date(this.now())
    });
  }
};

// src/api-balance.ts
var BALANCE_ENDPOINT = "https://api.deepseek.com/user/balance";
var HOST_KEY_REFERENCE = "DEEPSEEK_API_KEY";
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeKey(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || !/^[\x21-\x7E]+$/.test(trimmed)) return null;
  return trimmed;
}
function readDecimalText(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}
function parseBalanceResponse(raw) {
  if (!isRecord2(raw)) return null;
  if (typeof raw.is_available !== "boolean" || !Array.isArray(raw.balance_infos)) return null;
  const balances = [];
  for (const item of raw.balance_infos) {
    if (!isRecord2(item)) return null;
    const currency = typeof item.currency === "string" ? item.currency.trim().toUpperCase() : "";
    const totalBalance = readDecimalText(item.total_balance);
    const grantedBalance = readDecimalText(item.granted_balance);
    const toppedUpBalance = readDecimalText(item.topped_up_balance);
    if (currency.length === 0 || totalBalance === null || grantedBalance === null || toppedUpBalance === null) return null;
    balances.push({ currency, totalBalance, grantedBalance, toppedUpBalance });
  }
  return { isAvailable: raw.is_available, balances };
}
function emptyState(status, lastAttemptAt = null) {
  return {
    status,
    isAvailable: null,
    balances: [],
    lastUpdatedAt: null,
    lastAttemptAt,
    error: null,
    keySource: null
  };
}
async function resolveBalanceKey(config, host) {
  const configuredPluginKey = normalizeKey(config.deepseekApiKey);
  if (typeof config.deepseekApiKey === "string" && config.deepseekApiKey.trim().length > 0) {
    return configuredPluginKey === null ? null : { key: configuredPluginKey, source: "plugin-settings" };
  }
  const credentials = typeof host.get === "function" ? host.get("credentials") : void 0;
  if (isRecord2(credentials) && typeof credentials.resolve === "function") {
    try {
      const resolve2 = credentials.resolve.bind(credentials);
      const resolved = await resolve2(HOST_KEY_REFERENCE);
      const rawValue = typeof resolved === "string" ? resolved : isRecord2(resolved) && typeof resolved.value === "string" ? resolved.value : void 0;
      const key = normalizeKey(rawValue);
      if (key !== null) return { key, source: "host-credential" };
    } catch {
    }
  }
  return null;
}
var BalanceMonitor = class {
  constructor(config, host = {}, fetchImpl = fetch, now = Date.now) {
    this.config = config;
    this.host = host;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.state = emptyState(config.enableBalance ? "waiting" : "disabled");
  }
  config;
  host;
  fetchImpl;
  now;
  state;
  timer = null;
  lifetime = new AbortController();
  listeners = /* @__PURE__ */ new Set();
  inFlight = null;
  started = false;
  disposed = false;
  getState() {
    return { ...this.state, balances: this.state.balances.map((item) => ({ ...item })) };
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /** Start the interval and perform one immediate poll (or resolve to unconfigured without network). */
  async start() {
    if (this.started || this.disposed) return;
    this.started = true;
    if (!this.config.enableBalance) {
      this.setState(emptyState("disabled"));
      return;
    }
    this.timer = setInterval(() => {
      void this.poll();
    }, Math.max(1, this.config.balancePollingMs));
    this.timer.unref?.();
    await this.poll();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.lifetime.abort();
    this.listeners.clear();
  }
  setState(next) {
    if (this.disposed) return;
    this.state = next;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
      }
    }
  }
  async poll() {
    if (this.disposed || !this.config.enableBalance) return;
    if (this.inFlight !== null) {
      await this.inFlight;
      return;
    }
    const work = this.pollOnce();
    this.inFlight = work;
    try {
      await work;
    } finally {
      if (this.inFlight === work) this.inFlight = null;
    }
  }
  async pollOnce() {
    const attemptAt = this.now();
    const resolved = await resolveBalanceKey(this.config, this.host);
    if (this.disposed) return;
    if (resolved === null) {
      this.setState(emptyState("unconfigured", attemptAt));
      return;
    }
    const timeoutMs = Math.max(1, this.config.balancePollingMs);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = typeof AbortSignal.any === "function" ? AbortSignal.any([this.lifetime.signal, timeoutSignal]) : timeoutSignal;
    try {
      const response = await this.fetchImpl(BALANCE_ENDPOINT, {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${resolved.key}`,
          "Accept": "application/json"
        },
        signal
      });
      if (this.disposed) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          if (this.timer !== null) clearInterval(this.timer);
          this.timer = null;
          this.setState({
            ...this.state,
            status: "auth-denied",
            error: "auth-denied",
            lastAttemptAt: attemptAt,
            keySource: resolved.source
          });
          return;
        }
        this.setState({
          ...this.state,
          status: "error",
          error: `HTTP ${response.status}`,
          lastAttemptAt: attemptAt,
          keySource: resolved.source
        });
        return;
      }
      let raw;
      try {
        raw = await response.json();
      } catch {
        if (this.disposed) return;
        this.setState({ ...this.state, status: "error", error: "invalid-response", lastAttemptAt: attemptAt, keySource: resolved.source });
        return;
      }
      if (this.disposed) return;
      const parsed = parseBalanceResponse(raw);
      if (parsed === null) {
        this.setState({ ...this.state, status: "error", error: "invalid-response", lastAttemptAt: attemptAt, keySource: resolved.source });
        return;
      }
      this.setState({
        status: "ready",
        isAvailable: parsed.isAvailable,
        balances: parsed.balances,
        lastUpdatedAt: this.now(),
        lastAttemptAt: attemptAt,
        error: null,
        keySource: resolved.source
      });
    } catch (error) {
      if (this.disposed) return;
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      this.setState({
        ...this.state,
        status: "error",
        error: timedOut ? "timeout" : "network-error",
        lastAttemptAt: attemptAt,
        keySource: resolved.source
      });
    }
  }
};

// src/normalizer.ts
function isCount(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalCount(raw, key) {
  const value = raw[key];
  if (value === void 0 || value === null) return { ok: true, value: 0 };
  return isCount(value) ? { ok: true, value } : { ok: false };
}
function normalizeUsage(raw) {
  if (!isRecord3(raw)) return null;
  const uncachedInput = raw.inputTokens;
  const output = raw.outputTokens;
  if (!isCount(uncachedInput) || !isCount(output)) return null;
  const cacheRead = optionalCount(raw, "cacheReadTokens");
  const cacheWrite = optionalCount(raw, "cacheWriteTokens");
  if (!cacheRead.ok || !cacheWrite.ok) return null;
  const inputTokens = uncachedInput + cacheRead.value + cacheWrite.value;
  const totalTokens = inputTokens + output;
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(totalTokens)) return null;
  return {
    inputTokens,
    cacheReadTokens: cacheRead.value,
    cacheWriteTokens: cacheWrite.value,
    outputTokens: output,
    totalTokens,
    reportedTotalTokens: isCount(raw.totalTokens) ? raw.totalTokens : null
  };
}

// src/collector.ts
function emptyAuxiliaryRequestCounts() {
  return { searchLlmRequests: 0, titleLlmRequests: 0 };
}
function isRecord4(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function readIndex(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function readText(value) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}
function stepKey(turn, step) {
  return `${turn}:${step}`;
}
function attemptOutcomeFromStream(stream) {
  if (!Array.isArray(stream)) return "other";
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (!isRecord4(record) || record.type !== "chunk" || !isRecord4(record.chunk)) continue;
    if (record.chunk.type !== "finish" || !isRecord4(record.chunk.reason)) continue;
    const kind = record.chunk.reason.kind;
    if (kind === "error") return "error";
    if (kind === "aborted") return "aborted";
    return "other";
  }
  return "other";
}
var UsageCollector = class {
  constructor(aggregator = new UsageAggregator(), options = {}) {
    this.aggregator = aggregator;
    this.options = options;
  }
  aggregator;
  options;
  states = /* @__PURE__ */ new Map();
  auxiliaryBySession = /* @__PURE__ */ new Map();
  auxiliaryByDate = /* @__PURE__ */ new Map();
  lineage = /* @__PURE__ */ new Map();
  /** Replay the child-owned durable history of every currently live Session once. */
  seed(sessions) {
    for (const session of sessions) this.ingestSession(session);
  }
  getSessionUsage(sessionId) {
    return this.aggregator.getSession(sessionId);
  }
  /** Descendant sessions explicitly marked as subagent children of the given Session. */
  getSubagentSessionIds(sessionId) {
    const children = /* @__PURE__ */ new Map();
    for (const [id, info] of this.lineage) {
      if (info.origin !== "subagent" || info.parentSession === null) continue;
      const list = children.get(info.parentSession) ?? [];
      list.push(id);
      children.set(info.parentSession, list);
    }
    const result = [];
    const seen = /* @__PURE__ */ new Set([sessionId]);
    const queue = [sessionId];
    while (queue.length > 0) {
      const parent = queue.shift();
      if (parent === void 0) break;
      for (const child of children.get(parent) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        result.push(child);
        queue.push(child);
      }
    }
    return result;
  }
  /** All auxiliary request events observed for one Session (replayed or live). */
  getAuxiliaryCounts(sessionId) {
    return { ...this.auxiliaryBySession.get(sessionId) ?? emptyAuxiliaryRequestCounts() };
  }
  /** All auxiliary request events observed across known Sessions for one Beijing date. */
  getAuxiliaryCountsForDate(beijingDate) {
    return { ...this.auxiliaryByDate.get(beijingDate) ?? emptyAuxiliaryRequestCounts() };
  }
  /**
   * Rebuild one Session's own history from its durable snapshot if not seen yet.
   * Safe to call from a read path or the first live event for that Session.
   */
  ingestSession(session) {
    const id = String(session.id);
    this.rememberLineage(session);
    if (this.states.has(id)) return;
    const state = { maxAppliedSeq: -1, stepStarts: /* @__PURE__ */ new Map() };
    this.states.set(id, state);
    try {
      const snapshot2 = typeof session.snapshotEvents === "function" ? session.snapshotEvents() : [];
      for (const event of snapshot2) {
        if (!this.isOwnEvent(session, event)) continue;
        this.applyEvent(session, state, event);
        if (event.seq > state.maxAppliedSeq) state.maxAppliedSeq = event.seq;
      }
    } catch (error) {
      this.states.delete(id);
      throw error;
    }
  }
  /** Handle one post-commit Cordis session/event callback. */
  handleEvent(session, event) {
    const id = String(session.id);
    this.rememberLineage(session);
    if (!this.states.has(id)) this.ingestSession(session);
    const state = this.states.get(id);
    if (state === void 0) return;
    if (!this.isOwnEvent(session, event)) return;
    if (event.seq <= state.maxAppliedSeq) return;
    this.applyEvent(session, state, event);
    if (event.seq > state.maxAppliedSeq) state.maxAppliedSeq = event.seq;
  }
  /** Fork-inherited prefix never contributes to this plugin's ledger. */
  isOwnEvent(session, event) {
    if (typeof session.isOwnSeq === "function") return session.isOwnSeq(event.seq);
    const inherited = typeof session.inheritedEventCount === "number" ? session.inheritedEventCount : 0;
    return event.seq >= inherited;
  }
  applyEvent(session, state, event) {
    if (typeof event.type !== "string" || !Number.isFinite(event.time)) return;
    const id = String(session.id);
    const data = isRecord4(event.data) ? event.data : null;
    if (event.type === "web/deepseek-search-llm-request" || event.type === "session/title-llm-request") {
      const clock = getBeijingClock(event.time);
      if (clock !== null) {
        const field = event.type === "web/deepseek-search-llm-request" ? "searchLlmRequests" : "titleLlmRequests";
        this.incrementAuxiliary(this.auxiliaryBySession, id, field);
        this.incrementAuxiliary(this.auxiliaryByDate, clock.beijingDate, field);
      }
      return;
    }
    switch (event.type) {
      case "session/end-seed":
        if (data?.inherited === true) state.stepStarts.clear();
        return;
      case "turn/start": {
        const turn = data === null ? null : readIndex(data.turn);
        if (turn !== null) this.aggregator.recordTurnStart(id, turn, event.time);
        return;
      }
      case "turn/end": {
        const turn = data === null ? null : readIndex(data.turn);
        if (turn === null) return;
        this.aggregator.recordTurnEnd(id, turn, event.time);
        const prefix = `${turn}:`;
        for (const key of state.stepStarts.keys()) {
          if (key.startsWith(prefix)) state.stepStarts.delete(key);
        }
        return;
      }
      case "step/start": {
        const turn = data === null ? null : readIndex(data.turn);
        const step = data === null ? null : readIndex(data.step);
        if (turn !== null && step !== null) state.stepStarts.set(stepKey(turn, step), event.time);
        return;
      }
      case "step/end": {
        const turn = data === null ? null : readIndex(data.turn);
        const step = data === null ? null : readIndex(data.step);
        if (turn !== null && step !== null) state.stepStarts.delete(stepKey(turn, step));
        return;
      }
      case "assistant/message":
        this.bookAssistantMessage(session, state, event, data);
        return;
      case "assistant/attempt": {
        if (data === null) return;
        const turn = readIndex(data.turn);
        const step = readIndex(data.step);
        if (turn === null || step === null) return;
        this.aggregator.recordAttempt(id, {
          turn,
          step,
          time: event.time,
          outcome: attemptOutcomeFromStream(data.stream)
        });
        return;
      }
      default:
        return;
    }
  }
  rememberLineage(session) {
    const header = session.header;
    if (header === void 0 || header === null) return;
    const parentSession = typeof header.parentSession === "string" && header.parentSession.length > 0 ? header.parentSession : null;
    const origin = typeof header.origin === "string" && header.origin.length > 0 ? header.origin : null;
    if (parentSession === null && origin === null) return;
    this.lineage.set(String(session.id), { parentSession, origin });
  }
  incrementAuxiliary(target, key, field) {
    const counts = target.get(key) ?? emptyAuxiliaryRequestCounts();
    counts[field] += 1;
    target.set(key, counts);
  }
  bookAssistantMessage(session, state, event, data) {
    if (data === null) return;
    const turn = readIndex(data.turn);
    const step = readIndex(data.step);
    if (turn === null || step === null) return;
    const id = String(session.id);
    const message = isRecord4(data.message) ? data.message : null;
    const source = message !== null && isRecord4(message.source) ? message.source : null;
    const messageId = message === null ? null : readText(message.id);
    const model = source === null ? null : readText(source.model);
    const provider = source === null ? null : readText(source.provider);
    const startTime = state.stepStarts.get(stepKey(turn, step));
    const durationMs = startTime !== void 0 && event.time >= startTime ? event.time - startTime : null;
    const requestTimeMs = startTime ?? event.time;
    const result = this.aggregator.bookStep(id, {
      key: `${id}:assistant:${event.seq}`,
      seq: event.seq,
      messageId: messageId ?? `event:${event.seq}`,
      turn,
      step,
      time: requestTimeMs,
      provider: provider ?? "",
      model: model ?? "",
      usage: normalizeUsage(data.usage),
      durationMs,
      interrupted: data.interrupted === true,
      // Successful sessions currently do not persist provider headers. Never guess one.
      requestId: readText(data.requestId)
    });
    if (result.added) {
      state.stepStarts.delete(stepKey(turn, step));
      const bookedTurn = this.aggregator.getTurn(id, turn);
      const booked = bookedTurn?.steps[bookedTurn.steps.length - 1];
      if (booked !== void 0) this.options.onStepBooked?.(booked);
    }
  }
};

// node_modules/@deepseek-ai/cosmokit/lib/index.js
function isNullable(value) {
  return value === null || value === void 0;
}
function isPlainObject(data) {
  return data && typeof data === "object" && !Array.isArray(data);
}
function filterKeys(object, filter) {
  return Object.fromEntries(Object.entries(object).filter(([key, value]) => filter(key, value)));
}
function mapValues(object, transform) {
  return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value, key)]));
}
function pick(source, keys, forced) {
  if (!keys) return { ...source };
  const result = {};
  for (const key of keys) if (forced || source[key] !== void 0) result[key] = source[key];
  return result;
}
var write = /* @__PURE__ */ Symbol.for("cosmokit.volatile.write");
function snapshot(value, ancestors = /* @__PURE__ */ new Set()) {
  if (typeof value === "function") throw new TypeError("volatile config cannot contain functions");
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw new TypeError("volatile config cannot contain cycles");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return Object.freeze(value.map((item) => snapshot(item, ancestors)));
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError("volatile config objects must be plain objects or arrays");
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])));
  } finally {
    ancestors.delete(value);
  }
}
function createVolatile(value) {
  let current = snapshot(value);
  return Object.freeze({
    get: () => current,
    [write]: (value2) => {
      current = value2;
    }
  });
}
function isVolatile(value) {
  return typeof value === "object" && value !== null && write in value;
}
function is(type, value) {
  if (arguments.length === 1) return (value2) => is(type, value2);
  return type in globalThis && value instanceof globalThis[type] || Object.prototype.toString.call(value).slice(8, -1) === type;
}
function isArrayBufferLike(value) {
  return is("ArrayBuffer", value) || is("SharedArrayBuffer", value);
}
function isArrayBufferSource(value) {
  return isArrayBufferLike(value) || ArrayBuffer.isView(value);
}
var Binary;
(function(Binary2) {
  Binary2.is = isArrayBufferLike;
  Binary2.isSource = isArrayBufferSource;
  function fromSource(source) {
    if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
    else return source;
  }
  Binary2.fromSource = fromSource;
  function toBase64(source) {
    source = fromSource(source);
    if (typeof Buffer !== "undefined") return Buffer.from(source).toString("base64");
    let binary = "";
    const bytes = new Uint8Array(source);
    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }
  Binary2.toBase64 = toBase64;
  function fromBase64(source) {
    if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "base64"));
    return Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
  }
  Binary2.fromBase64 = fromBase64;
  function toHex(source) {
    source = fromSource(source);
    if (typeof Buffer !== "undefined") return Buffer.from(source).toString("hex");
    return Array.from(new Uint8Array(source), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  Binary2.toHex = toHex;
  function fromHex(source) {
    if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "hex"));
    const hex = source.length % 2 === 0 ? source : source.slice(0, source.length - 1);
    const buffer = [];
    for (let i = 0; i < hex.length; i += 2) buffer.push(parseInt(`${hex[i]}${hex[i + 1]}`, 16));
    return Uint8Array.from(buffer).buffer;
  }
  Binary2.fromHex = fromHex;
})(Binary || (Binary = {}));
var base64ToArrayBuffer = Binary.fromBase64;
var arrayBufferToBase64 = Binary.toBase64;
var hexToArrayBuffer = Binary.fromHex;
var arrayBufferToHex = Binary.toHex;
function clone(source, refs = /* @__PURE__ */ new Map()) {
  if (!source || typeof source !== "object") return source;
  if (is("Date", source)) return new Date(source.valueOf());
  if (is("RegExp", source)) return new RegExp(source.source, source.flags);
  if (isArrayBufferLike(source)) return source.slice(0);
  if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
  const cached = refs.get(source);
  if (cached) return cached;
  if (Array.isArray(source)) {
    const result2 = [];
    refs.set(source, result2);
    source.forEach((value, index) => {
      result2[index] = Reflect.apply(clone, null, [value, refs]);
    });
    return result2;
  }
  const result = Object.create(Object.getPrototypeOf(source));
  refs.set(source, result);
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = { ...Reflect.getOwnPropertyDescriptor(source, key) };
    if ("value" in descriptor) descriptor.value = Reflect.apply(clone, null, [descriptor.value, refs]);
    Reflect.defineProperty(result, key, descriptor);
  }
  return result;
}
function deepEqual(a, b, strict) {
  const ancestors = /* @__PURE__ */ new Set();
  function compare(a2, b2) {
    if (a2 === b2) return true;
    if (isVolatile(a2) || isVolatile(b2)) return isVolatile(a2) && isVolatile(b2);
    if (!strict && isNullable(a2) && isNullable(b2)) return true;
    if (typeof a2 !== typeof b2 || typeof a2 !== "object" || !a2 || !b2) return false;
    if (ancestors.has(a2)) return false;
    function check(test, then) {
      return test(a2) ? test(b2) ? then(a2, b2) : false : test(b2) ? false : void 0;
    }
    ancestors.add(a2);
    try {
      return check(Array.isArray, (a3, b3) => {
        if (a3.length !== b3.length) return false;
        for (let index = 0; index < a3.length; index++) if (!compare(a3[index], b3[index])) return false;
        return true;
      }) ?? check(is("Date"), (a3, b3) => a3.valueOf() === b3.valueOf()) ?? check(is("URL"), (a3, b3) => a3.href === b3.href) ?? check(is("RegExp"), (a3, b3) => a3.source === b3.source && a3.flags === b3.flags) ?? check(isArrayBufferLike, (a3, b3) => {
        if (a3.byteLength !== b3.byteLength) return false;
        const viewA = new Uint8Array(a3);
        const viewB = new Uint8Array(b3);
        for (let i = 0; i < viewA.length; i++) if (viewA[i] !== viewB[i]) return false;
        return true;
      }) ?? ((!strict || [a2, b2].every((value) => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) && Object.keys({
        ...a2,
        ...b2
      }).every((key) => compare(a2[key], b2[key])));
    } finally {
      ancestors.delete(a2);
    }
  }
  return compare(a, b);
}
var Time;
(function(Time2) {
  Time2.millisecond = 1;
  Time2.second = 1e3;
  Time2.minute = Time2.second * 60;
  Time2.hour = Time2.minute * 60;
  Time2.day = Time2.hour * 24;
  Time2.week = Time2.day * 7;
  let timezoneOffset = (/* @__PURE__ */ new Date()).getTimezoneOffset();
  function setTimezoneOffset(offset) {
    timezoneOffset = offset;
  }
  Time2.setTimezoneOffset = setTimezoneOffset;
  function getTimezoneOffset() {
    return timezoneOffset;
  }
  Time2.getTimezoneOffset = getTimezoneOffset;
  function getDateNumber(date2 = /* @__PURE__ */ new Date(), offset) {
    if (typeof date2 === "number") date2 = new Date(date2);
    if (offset === void 0) offset = timezoneOffset;
    return Math.floor((date2.valueOf() / Time2.minute - offset) / 1440);
  }
  Time2.getDateNumber = getDateNumber;
  function fromDateNumber(value, offset) {
    const date2 = new Date(value * Time2.day);
    if (offset === void 0) offset = timezoneOffset;
    return new Date(+date2 + offset * Time2.minute);
  }
  Time2.fromDateNumber = fromDateNumber;
  const numeric = /\d+(?:\.\d+)?/.source;
  const timeRegExp = new RegExp(`^${[
    "w(?:eek(?:s)?)?",
    "d(?:ay(?:s)?)?",
    "h(?:our(?:s)?)?",
    "m(?:in(?:ute)?(?:s)?)?",
    "s(?:ec(?:ond)?(?:s)?)?"
  ].map((unit) => `(${numeric}${unit})?`).join("")}$`);
  function parseTime(source) {
    const capture = timeRegExp.exec(source);
    if (!capture) return 0;
    return (parseFloat(capture[1]) * Time2.week || 0) + (parseFloat(capture[2]) * Time2.day || 0) + (parseFloat(capture[3]) * Time2.hour || 0) + (parseFloat(capture[4]) * Time2.minute || 0) + (parseFloat(capture[5]) * Time2.second || 0);
  }
  Time2.parseTime = parseTime;
  function parseDate(date2) {
    const parsed = parseTime(date2);
    if (parsed) date2 = Date.now() + parsed;
    else if (/^\d{1,2}(:\d{1,2}){1,2}$/.test(date2)) date2 = `${(/* @__PURE__ */ new Date()).toLocaleDateString()}-${date2}`;
    else if (/^\d{1,2}-\d{1,2}-\d{1,2}(:\d{1,2}){1,2}$/.test(date2)) date2 = `${(/* @__PURE__ */ new Date()).getFullYear()}-${date2}`;
    return date2 ? new Date(date2) : /* @__PURE__ */ new Date();
  }
  Time2.parseDate = parseDate;
  function format(ms) {
    const abs = Math.abs(ms);
    if (abs >= Time2.day - Time2.hour / 2) return Math.round(ms / Time2.day) + "d";
    else if (abs >= Time2.hour - Time2.minute / 2) return Math.round(ms / Time2.hour) + "h";
    else if (abs >= Time2.minute - Time2.second / 2) return Math.round(ms / Time2.minute) + "m";
    else if (abs >= Time2.second) return Math.round(ms / Time2.second) + "s";
    return ms + "ms";
  }
  Time2.format = format;
  function toDigits(source, length = 2) {
    return source.toString().padStart(length, "0");
  }
  Time2.toDigits = toDigits;
  function template(template2, time = /* @__PURE__ */ new Date()) {
    return template2.replace("yyyy", time.getFullYear().toString()).replace("yy", time.getFullYear().toString().slice(2)).replace("MM", toDigits(time.getMonth() + 1)).replace("dd", toDigits(time.getDate())).replace("hh", toDigits(time.getHours())).replace("mm", toDigits(time.getMinutes())).replace("ss", toDigits(time.getSeconds())).replace("SSS", toDigits(time.getMilliseconds(), 3));
  }
  Time2.template = template;
})(Time || (Time = {}));

// node_modules/@deepseek-ai/schemastery/lib/index.mjs
var kSchema = /* @__PURE__ */ Symbol.for("schemastery");
var kValidationError = /* @__PURE__ */ Symbol.for("ValidationError");
globalThis.__schemastery_index__ ??= 0;
globalThis.__schemastery_refs__ = void 0;
var ValidationError = class extends TypeError {
  options;
  name = "ValidationError";
  constructor(message, options) {
    let prefix = "$";
    for (const segment of options.path || []) if (typeof segment === "string") prefix += "." + segment;
    else if (typeof segment === "number") prefix += "[" + segment + "]";
    else if (typeof segment === "symbol") prefix += `[Symbol(${segment.toString()})]`;
    if (prefix.startsWith(".")) prefix = prefix.slice(1);
    super((prefix === "$" ? "" : `${prefix} `) + message);
    this.options = options;
  }
  static is(error) {
    return !!error?.[kValidationError];
  }
};
Object.defineProperty(ValidationError.prototype, kValidationError, { value: true });
var Schema = function(options) {
  const schema = function(data, options2 = {}) {
    return Schema.resolve(data, schema, options2)[0];
  };
  if (options.refs) {
    const refs = mapValues(options.refs, (options2) => new Schema(options2));
    const getRef = (uid) => refs[uid];
    for (const key in refs) {
      const options2 = refs[key];
      options2.sKey = getRef(options2.sKey);
      options2.inner = getRef(options2.inner);
      options2.list = options2.list && options2.list.map(getRef);
      options2.dict = options2.dict && mapValues(options2.dict, getRef);
    }
    return refs[options.uid];
  }
  Object.assign(schema, options);
  if (typeof schema.callback === "string") try {
    schema.callback = new Function("return " + schema.callback)();
  } catch {
  }
  Object.defineProperty(schema, "uid", { value: globalThis.__schemastery_index__++ });
  Object.setPrototypeOf(schema, Schema.prototype);
  schema.meta ||= {};
  schema.toString = schema.toString.bind(schema);
  return schema;
};
Schema.prototype = Object.create(Function.prototype);
Schema.prototype[kSchema] = true;
Object.defineProperty(Schema.prototype, "~standard", { get() {
  return {
    version: 1,
    vendor: "schemastery",
    validate: (value) => {
      try {
        return { value: Schema.resolve(value, this, {})[0] };
      } catch (error) {
        if (ValidationError.is(error)) return { issues: [{
          message: error.message,
          path: error.options.path
        }] };
        throw error;
      }
    }
  };
} });
Schema.ValidationError = ValidationError;
Schema.prototype.toJSON = function toJSON() {
  if (globalThis.__schemastery_refs__) {
    globalThis.__schemastery_refs__[this.uid] ??= JSON.parse(JSON.stringify({ ...this }));
    return this.uid;
  }
  globalThis.__schemastery_refs__ = { [this.uid]: { ...this } };
  globalThis.__schemastery_refs__[this.uid] = JSON.parse(JSON.stringify({ ...this }));
  const result = {
    uid: this.uid,
    refs: globalThis.__schemastery_refs__
  };
  globalThis.__schemastery_refs__ = void 0;
  return result;
};
Schema.prototype.set = function set(key, value) {
  this.dict[key] = value;
  return this;
};
Schema.prototype.push = function push(value) {
  this.list.push(value);
  return this;
};
function mergeDesc(original, messages) {
  const result = typeof original === "string" ? { "": original } : { ...original };
  for (const locale in messages) {
    const value = messages[locale];
    if (value?.$description || value?.$desc) result[locale] = value.$description || value.$desc;
    else if (typeof value === "string") result[locale] = value;
  }
  return result;
}
function getInner(value) {
  return value?.$value ?? value?.$inner;
}
function extractKeys(data) {
  return filterKeys(data ?? {}, (key) => !key.startsWith("$"));
}
Schema.prototype.i18n = function i18n(messages) {
  const schema = Schema(this);
  const desc = mergeDesc(schema.meta.description, messages);
  if (Object.keys(desc).length) schema.meta.description = desc;
  if (schema.dict) schema.dict = mapValues(schema.dict, (inner, key) => {
    return inner.i18n(mapValues(messages, (data) => getInner(data)?.[key] ?? data?.[key]));
  });
  if (schema.list) schema.list = schema.list.map((inner, index) => {
    return inner.i18n(mapValues(messages, (data = {}) => {
      if (Array.isArray(getInner(data))) return getInner(data)[index];
      if (Array.isArray(data)) return data[index];
      return extractKeys(data);
    }));
  });
  if (schema.inner) schema.inner = schema.inner.i18n(mapValues(messages, (data) => {
    if (getInner(data)) return getInner(data);
    return extractKeys(data);
  }));
  if (schema.sKey) schema.sKey = schema.sKey.i18n(mapValues(messages, (data) => data?.$key));
  return schema;
};
Schema.prototype.extra = function extra(key, value) {
  const schema = Schema(this);
  schema.meta = {
    ...schema.meta,
    [key]: value
  };
  return schema;
};
for (const key of [
  "required",
  "disabled",
  "collapse",
  "hidden",
  "loose"
]) Object.assign(Schema.prototype, { [key](value = true) {
  const schema = Schema(this);
  schema.meta = {
    ...schema.meta,
    [key]: value
  };
  return schema;
} });
Schema.prototype.deprecated = function deprecated() {
  const schema = Schema(this);
  schema.meta.badges ||= [];
  schema.meta.badges.push({
    text: "deprecated",
    type: "danger"
  });
  return schema;
};
Schema.prototype.experimental = function experimental() {
  const schema = Schema(this);
  schema.meta.badges ||= [];
  schema.meta.badges.push({
    text: "experimental",
    type: "warning"
  });
  return schema;
};
Schema.prototype.pattern = function pattern(regexp) {
  const schema = Schema(this);
  const pattern2 = pick(regexp, ["source", "flags"]);
  schema.meta = {
    ...schema.meta,
    pattern: pattern2
  };
  return schema;
};
Schema.prototype.simplify = function simplify(value) {
  if (isVolatile(value)) value = value.get();
  if (deepEqual(value, this.meta.default, this.type === "dict")) return null;
  if (isNullable(value)) return value;
  if (this.type === "object" || this.type === "dict") {
    const result = {};
    for (const key in value) {
      const item = (this.type === "object" ? this.dict[key] : this.inner)?.simplify(value[key]);
      if (this.type === "dict" || !isNullable(item)) result[key] = item;
    }
    if (deepEqual(result, this.meta.default, this.type === "dict")) return null;
    return result;
  } else if (this.type === "array" || this.type === "tuple") {
    const result = [];
    value.forEach((value2, index) => {
      const schema = this.type === "array" ? this.inner : this.list[index];
      const item = schema ? schema.simplify(value2) : value2;
      result.push(item);
    });
    return result;
  } else if (this.type === "intersect") {
    const result = {};
    for (const item of this.list) Object.assign(result, item.simplify(value));
    return result;
  } else if (this.type === "union") for (const schema of this.list) try {
    Schema.resolve(value, schema, {});
    return schema.simplify(value);
  } catch {
  }
  return value;
};
Schema.prototype.toString = function toString(inline) {
  return formatters[this.type]?.(this, inline) ?? `Schema<${this.type}>`;
};
Schema.prototype.role = function role(role, extra2) {
  const schema = Schema(this);
  schema.meta = {
    ...schema.meta,
    role,
    extra: extra2
  };
  return schema;
};
for (const key of [
  "default",
  "link",
  "comment",
  "description",
  "max",
  "min",
  "step"
]) Object.assign(Schema.prototype, { [key](value) {
  const schema = Schema(this);
  schema.meta = {
    ...schema.meta,
    [key]: value
  };
  return schema;
} });
Schema.prototype.volatile = function volatile() {
  if (this.meta.volatile) throw new TypeError("volatile schema is already wrapped");
  return this.extra("volatile", true);
};
var resolvers = {};
var checkedVolatile = /* @__PURE__ */ Symbol("checked-volatile-schema");
function validateVolatileSchema(schema, path = [], blocked = false, seen = /* @__PURE__ */ new Map()) {
  const states = seen.get(schema) ?? /* @__PURE__ */ new Set();
  if (states.has(blocked)) return;
  states.add(blocked);
  seen.set(schema, states);
  if (schema.meta?.volatile && blocked) throw new ValidationError("volatile fields require a fixed object path without an enclosing volatile field", { path });
  const nested = blocked || !!schema.meta?.volatile;
  if (schema.dict) for (const [key, child] of Object.entries(schema.dict)) validateVolatileSchema(child, [...path, key], nested, seen);
  if (schema.sKey) validateVolatileSchema(schema.sKey, [...path, "<key>"], true, seen);
  if (schema.inner && (schema.type !== "lazy" || schema.inner[kSchema])) validateVolatileSchema(schema.inner, [...path, "*"], true, seen);
  if (schema.list) for (let index = 0; index < schema.list.length; index++) validateVolatileSchema(schema.list[index], [...path, String(index)], true, seen);
}
Schema.extend = function extend(type, resolve2) {
  resolvers[type] = resolve2;
};
Schema.resolve = function resolve(data, schema, options = {}, strict = false) {
  if (!schema) return [data];
  if (!options[checkedVolatile]) {
    validateVolatileSchema(schema, options.path);
    options = {
      ...options,
      [checkedVolatile]: true
    };
  }
  if (schema.meta?.volatile) {
    const inner = Schema(schema);
    inner.meta = {
      ...schema.meta,
      volatile: false
    };
    const [value, adapted] = Schema.resolve(data, inner, options, strict);
    try {
      return [createVolatile(value), adapted];
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error), options);
    }
  }
  if (options.ignore?.(data, schema)) return [data];
  if (isNullable(data) && schema.type !== "lazy") {
    if (schema.meta.required) throw new ValidationError(`missing required value`, options);
    let current = schema;
    let fallback = schema.meta.default;
    while (current?.type === "intersect" && isNullable(fallback)) {
      current = current.list[0];
      fallback = current?.meta.default;
    }
    if (isNullable(fallback)) return [data];
    data = clone(fallback);
  }
  const callback = resolvers[schema.type];
  if (!callback) throw new ValidationError(`unsupported type "${schema.type}"`, options);
  try {
    return callback(data, schema, options, strict);
  } catch (error) {
    if (!schema.meta.loose) throw error;
    return [schema.meta.default];
  }
};
Schema.from = function from(source) {
  if (isNullable(source)) return Schema.any();
  else if ([
    "string",
    "number",
    "boolean"
  ].includes(typeof source)) return Schema.const(source).required();
  else if (source[kSchema]) return source;
  else if (typeof source === "function") switch (source) {
    case String:
      return Schema.string().required();
    case Number:
      return Schema.number().required();
    case Boolean:
      return Schema.boolean().required();
    case Function:
      return Schema.function().required();
    default:
      return Schema.is(source).required();
  }
  else throw new TypeError(`cannot infer schema from ${source}`);
};
Schema.lazy = function lazy(builder) {
  const toJSON2 = () => {
    if (!schema.inner[kSchema]) {
      schema.inner = schema.builder();
      schema.inner.meta = {
        ...schema.meta,
        ...schema.inner.meta
      };
    }
    return schema.inner.toJSON();
  };
  const schema = new Schema({
    type: "lazy",
    builder,
    inner: { toJSON: toJSON2 }
  });
  return schema;
};
Schema.natural = function natural() {
  return Schema.number().step(1).min(0);
};
Schema.percent = function percent() {
  return Schema.number().step(0.01).min(0).max(1).role("slider");
};
Schema.date = function date() {
  return Schema.union([Schema.is(Date), Schema.transform(Schema.string().role("datetime"), (value, options) => {
    const date2 = new Date(value);
    if (isNaN(+date2)) throw new ValidationError(`invalid date "${value}"`, options);
    return date2;
  }, true)]);
};
Schema.regExp = function regExp(flag = "") {
  return Schema.union([Schema.is(RegExp), Schema.transform(Schema.string().role("regexp", { flag }), (value, options) => {
    try {
      return new RegExp(value, flag);
    } catch (e) {
      throw new ValidationError(e.message, options);
    }
  }, true)]);
};
Schema.arrayBuffer = function arrayBuffer(encoding) {
  return Schema.union([
    Schema.is(ArrayBuffer),
    Schema.is(SharedArrayBuffer),
    Schema.transform(Schema.any(), (value, options) => {
      if (Binary.isSource(value)) return Binary.fromSource(value);
      throw new ValidationError(`expected ArrayBufferSource but got ${value}`, options);
    }, true),
    ...encoding ? [Schema.transform(Schema.string(), (value, options) => {
      try {
        return encoding === "base64" ? Binary.fromBase64(value) : Binary.fromHex(value);
      } catch (e) {
        throw new ValidationError(e.message, options);
      }
    }, true)] : []
  ]);
};
Schema.extend("lazy", (data, schema, options, strict) => {
  if (!schema.inner[kSchema]) {
    schema.inner = schema.builder();
    schema.inner.meta = {
      ...schema.meta,
      ...schema.inner.meta
    };
    validateVolatileSchema(schema.inner, options.path, true);
  }
  return Schema.resolve(data, schema.inner, options, strict);
});
Schema.extend("any", (data) => {
  return [data];
});
Schema.extend("never", (data, _, options) => {
  throw new ValidationError(`expected nullable but got ${data}`, options);
});
Schema.extend("const", (data, { value }, options) => {
  if (deepEqual(data, value)) return [value];
  throw new ValidationError(`expected ${value} but got ${data}`, options);
});
function checkWithinRange(data, meta, description, options, skipMin = false) {
  const { max = Infinity, min = -Infinity } = meta;
  if (data > max) throw new ValidationError(`expected ${description} <= ${max} but got ${data}`, options);
  if (data < min && !skipMin) throw new ValidationError(`expected ${description} >= ${min} but got ${data}`, options);
}
Schema.extend("string", (data, { meta }, options) => {
  if (typeof data !== "string") throw new ValidationError(`expected string but got ${data}`, options);
  if (meta.pattern) {
    const regexp = new RegExp(meta.pattern.source, meta.pattern.flags);
    if (!regexp.test(data)) throw new ValidationError(`expect string to match regexp ${regexp}`, options);
  }
  checkWithinRange(data.length, meta, "string length", options);
  return [data];
});
function decimalShift(data, digits) {
  const str = data.toString();
  if (str.includes("e")) return data * Math.pow(10, digits);
  const index = str.indexOf(".");
  if (index === -1) return data * Math.pow(10, digits);
  const frac = str.slice(index + 1);
  const integer = str.slice(0, index);
  if (frac.length <= digits) return +(integer + frac.padEnd(digits, "0"));
  return +(integer + frac.slice(0, digits) + "." + frac.slice(digits));
}
function isMultipleOf(data, min, step) {
  step = Math.abs(step);
  if (!/^\d+\.\d+$/.test(step.toString())) return (data - min) % step === 0;
  const index = step.toString().indexOf(".");
  const digits = step.toString().slice(index + 1).length;
  return Math.abs(decimalShift(data, digits) - decimalShift(min, digits)) % decimalShift(step, digits) === 0;
}
Schema.extend("number", (data, { meta }, options) => {
  if (typeof data !== "number") throw new ValidationError(`expected number but got ${data}`, options);
  checkWithinRange(data, meta, "number", options);
  const { step } = meta;
  if (step && !isMultipleOf(data, meta.min ?? 0, step)) throw new ValidationError(`expected number multiple of ${step} but got ${data}`, options);
  return [data];
});
Schema.extend("boolean", (data, _, options) => {
  if (typeof data === "boolean") return [data];
  throw new ValidationError(`expected boolean but got ${data}`, options);
});
Schema.extend("bitset", (data, { bits, meta }, options) => {
  let value = 0, keys = [];
  if (typeof data === "number") {
    value = data;
    for (const key in bits) if (data & bits[key]) keys.push(key);
  } else if (Array.isArray(data)) {
    keys = data;
    for (const key of keys) {
      if (typeof key !== "string") throw new ValidationError(`expected string but got ${key}`, options);
      if (key in bits) value |= bits[key];
    }
  } else throw new ValidationError(`expected number or array but got ${data}`, options);
  if (value === meta.default) return [value];
  return [value, keys];
});
Schema.extend("function", (data, _, options) => {
  if (typeof data === "function") return [data];
  throw new ValidationError(`expected function but got ${data}`, options);
});
Schema.extend("is", (data, { constructor }, options) => {
  if (typeof constructor === "function") {
    if (data instanceof constructor) return [data];
    throw new ValidationError(`expected ${constructor.name} but got ${data}`, options);
  } else {
    if (isNullable(data)) throw new ValidationError(`expected ${constructor} but got ${data}`, options);
    let prototype = Object.getPrototypeOf(data);
    while (prototype) {
      if (prototype.constructor?.name === constructor) return [data];
      prototype = Object.getPrototypeOf(prototype);
    }
    throw new ValidationError(`expected ${constructor} but got ${data}`, options);
  }
});
function property(data, key, schema, options) {
  try {
    const [value, adapted] = Schema.resolve(data[key], schema, {
      ...options,
      path: [...options.path || [], key]
    });
    if (adapted !== void 0) data[key] = adapted;
    return value;
  } catch (e) {
    if (!options?.autofix) throw e;
    delete data[key];
    return schema.meta.volatile ? createVolatile(schema.meta.default) : schema.meta.default;
  }
}
Schema.extend("array", (data, { inner, meta }, options) => {
  if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
  checkWithinRange(data.length, meta, "array length", options, !isNullable(inner.meta.default));
  return [data.map((_, index) => property(data, index, inner, options))];
});
Schema.extend("dict", (data, { inner, sKey }, options, strict) => {
  if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
  const result = {};
  for (const key in data) {
    let rKey;
    try {
      rKey = Schema.resolve(key, sKey, options)[0];
    } catch (error) {
      if (strict) continue;
      throw error;
    }
    result[rKey] = property(data, key, inner, options);
    data[rKey] = data[key];
    if (key !== rKey) delete data[key];
  }
  return [result];
});
Schema.extend("tuple", (data, { list }, options, strict) => {
  if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
  const result = list.map((inner, index) => property(data, index, inner, options));
  if (strict) return [result];
  result.push(...data.slice(list.length));
  return [result];
});
function merge(result, data) {
  for (const key in data) {
    if (key in result) continue;
    result[key] = data[key];
  }
}
Schema.extend("object", (data, { dict }, options, strict) => {
  if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
  const result = {};
  for (const key in dict) {
    const value = property(data, key, dict[key], options);
    if (!isNullable(value) || key in data) result[key] = value;
  }
  if (!strict) merge(result, data);
  return [result];
});
Schema.extend("union", (data, { list, toString: toString2 }, options, strict) => {
  const messages = [];
  for (const inner of list) try {
    return Schema.resolve(data, inner, options, strict);
  } catch (error) {
    messages.push(error);
  }
  throw new ValidationError(`expected ${toString2()} but got ${JSON.stringify(data)}`, options);
});
Schema.extend("intersect", (data, { list, toString: toString2 }, options, strict) => {
  if (!list.length) return [data];
  let result;
  for (const inner of list) {
    const value = Schema.resolve(data, inner, options, true)[0];
    if (isNullable(value)) continue;
    if (isNullable(result)) result = value;
    else if (typeof result !== typeof value) throw new ValidationError(`expected ${toString2()} but got ${JSON.stringify(data)}`, options);
    else if (typeof value === "object") merge(result ??= {}, value);
    else if (result !== value) throw new ValidationError(`expected ${toString2()} but got ${JSON.stringify(data)}`, options);
  }
  if (!strict && isPlainObject(data)) merge(result, data);
  return [result];
});
Schema.extend("transform", (data, { inner, callback, preserve }, options) => {
  const [result, adapted = data] = Schema.resolve(data, inner, options, true);
  if (preserve) return [callback(result)];
  else return [callback(result), callback(adapted)];
});
var formatters = {};
function defineMethod(name2, keys, format) {
  formatters[name2] = format;
  Object.assign(Schema, { [name2](...args) {
    const schema = new Schema({ type: name2 });
    keys.forEach((key, index) => {
      switch (key) {
        case "sKey":
          schema.sKey = args[index] ?? Schema.string();
          break;
        case "inner":
          schema.inner = Schema.from(args[index]);
          break;
        case "list":
          schema.list = args[index].map(Schema.from);
          break;
        case "dict":
          schema.dict = mapValues(args[index], Schema.from);
          break;
        case "bits":
          schema.bits = {};
          for (const key2 in args[index]) {
            if (typeof args[index][key2] !== "number") continue;
            schema.bits[key2] = args[index][key2];
          }
          break;
        case "callback": {
          const callback = schema.callback = args[index];
          callback["toJSON"] ||= () => callback.toString();
          break;
        }
        case "constructor": {
          const constructor = schema.constructor = args[index];
          if (typeof constructor === "function") constructor["toJSON"] ||= () => constructor["name"];
          break;
        }
        default:
          schema[key] = args[index];
      }
    });
    if (name2 === "object" || name2 === "dict") schema.meta.default = {};
    else if (name2 === "array" || name2 === "tuple") schema.meta.default = [];
    else if (name2 === "bitset") schema.meta.default = 0;
    return schema;
  } });
}
defineMethod("is", ["constructor"], ({ constructor }) => {
  if (typeof constructor === "function") return constructor.name;
  else return constructor;
});
defineMethod("any", [], () => "any");
defineMethod("never", [], () => "never");
defineMethod("const", ["value"], ({ value }) => typeof value === "string" ? JSON.stringify(value) : value);
defineMethod("string", [], () => "string");
defineMethod("number", [], () => "number");
defineMethod("boolean", [], () => "boolean");
defineMethod("bitset", ["bits"], () => "bitset");
defineMethod("function", [], () => "function");
defineMethod("array", ["inner"], ({ inner }) => `${inner.toString(true)}[]`);
defineMethod("dict", ["inner", "sKey"], ({ inner, sKey }) => `{ [key: ${sKey.toString()}]: ${inner.toString()} }`);
defineMethod("tuple", ["list"], ({ list }) => `[${list.map((inner) => inner.toString()).join(", ")}]`);
defineMethod("object", ["dict"], ({ dict }) => {
  if (Object.keys(dict).length === 0) return "{}";
  return `{ ${Object.entries(dict).map(([key, inner]) => {
    return `${key}${inner.meta.required ? "" : "?"}: ${inner.toString()}`;
  }).join(", ")} }`;
});
defineMethod("union", ["list"], ({ list }, inline) => {
  const result = list.map(({ toString: format }) => format()).join(" | ");
  return inline ? `(${result})` : result;
});
defineMethod("intersect", ["list"], ({ list }) => {
  return `${list.map((inner) => inner.toString(true)).join(" & ")}`;
});
defineMethod("transform", [
  "inner",
  "callback",
  "preserve"
], ({ inner }, isInner) => inner.toString(isInner));

// src/config.ts
var decimalPrice = Schema.string().pattern(/^\d+(?:\.\d{1,6})?$/).description("非负十进制价格字符串（元/百万 token，最多 6 位小数）");
var priceRatesSchema = Schema.object({
  cacheHit: decimalPrice,
  cacheMiss: decimalPrice,
  output: decimalPrice
});
var customPriceTableSchema = Schema.object({
  model: Schema.string().min(1),
  currency: Schema.string().pattern(/^[A-Z]{3}$/),
  effectiveDate: Schema.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
  peak: priceRatesSchema,
  offPeak: priceRatesSchema
});
var Config = Schema.object({
  displayCurrency: Schema.string().pattern(/^[A-Z]{3}$/).default("CNY").description("展示币种代码；只匹配同币种价格表，不换汇"),
  balancePollingMs: Schema.number().step(1).min(1).default(3e5).description("DeepSeek 余额轮询间隔（毫秒）"),
  enableBalance: Schema.boolean().default(true).description("是否允许查询 DeepSeek 余额；没有可用 Key 时不发请求"),
  deepseekApiKey: Schema.string().default("").description("仅 Host 本地使用的 DeepSeek API Key；非空时始终优先使用本 Key，为空时才回退宿主 DEEPSEEK_API_KEY 凭据。"),
  enableArkReconcile: Schema.boolean().default(false).description("是否启用火山方舟官方用量对账"),
  arkAccessKeyId: Schema.string().default("").description("仅 Host 本地使用的火山引擎 Access Key ID，不进入客户端"),
  arkSecretAccessKey: Schema.string().default("").description("仅 Host 本地使用的火山引擎 Secret Access Key，不进入客户端或日志"),
  arkReconcileDelayMs: Schema.number().step(1).min(0).default(3e5).description("请求结束后首次对账的延迟（毫秒）"),
  arkMaxRetry: Schema.number().step(1).min(0).max(100).default(6).description("火山方舟对账失败后的最大重试次数"),
  customPriceTables: Schema.array(customPriceTableSchema).default([]).description("自定义模型价格表；用于新增模型、币种或价格版本，同键时覆盖内置表"),
  panelPosition: Schema.string().pattern(/^(?:右下|左下|右上|左上)$/).default("右下").description("悬浮面板初始停靠角"),
  collapsed: Schema.boolean().default(false).description("悬浮面板初始是否折叠")
});

// src/ledger-store.ts
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
var LEDGER_VERSION = 1;
var PERIODS = /* @__PURE__ */ new Set(["peak", "offPeak"]);
var UNPRICED_REASONS = /* @__PURE__ */ new Set([
  "invalid-time",
  "invalid-usage",
  "unknown-model",
  "currency-mismatch",
  "no-effective-price",
  "invalid-price",
  "calendar-uncovered"
]);
function isRecord5(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isAmountString(value) {
  return typeof value === "string" && /^(?:0|[1-9]\d*)$/.test(value);
}
function isRateTable(value) {
  return isRecord5(value) && typeof value.cacheHit === "string" && typeof value.cacheMiss === "string" && typeof value.output === "string";
}
function parseAmount(value) {
  return isAmountString(value) ? BigInt(value) : null;
}
function quoteToStored(quote) {
  if (quote.status === "unpriced") {
    return {
      status: "unpriced",
      model: quote.model,
      currency: quote.currency,
      reason: quote.reason,
      period: quote.period,
      beijingDate: quote.beijingDate,
      calendarCovered: quote.calendarCovered
    };
  }
  return {
    status: "priced",
    model: quote.model,
    currency: quote.currency,
    period: quote.period,
    beijingDate: quote.beijingDate,
    calendarCovered: true,
    priceVersion: { ...quote.priceVersion },
    unitRates: { ...quote.unitRates },
    amountMicros: quote.amountMicros.toString(),
    breakdown: {
      cacheRead: {
        tokens: quote.breakdown.cacheRead.tokens,
        amountMicros: quote.breakdown.cacheRead.amountMicros.toString()
      },
      cacheMissInput: {
        tokens: quote.breakdown.cacheMissInput.tokens,
        amountMicros: quote.breakdown.cacheMissInput.amountMicros.toString()
      },
      output: {
        tokens: quote.breakdown.output.tokens,
        amountMicros: quote.breakdown.output.amountMicros.toString()
      }
    }
  };
}
function storedToQuote(raw) {
  if (!isRecord5(raw)) return null;
  if (raw.status === "unpriced") {
    if (typeof raw.model !== "string" || typeof raw.currency !== "string") return null;
    if (typeof raw.reason !== "string" || !UNPRICED_REASONS.has(raw.reason)) return null;
    if (raw.period !== null && !(typeof raw.period === "string" && PERIODS.has(raw.period))) return null;
    if (raw.beijingDate !== null && typeof raw.beijingDate !== "string") return null;
    if (raw.calendarCovered !== null && typeof raw.calendarCovered !== "boolean") return null;
    return {
      status: "unpriced",
      model: raw.model,
      currency: raw.currency,
      reason: raw.reason,
      period: raw.period,
      beijingDate: raw.beijingDate,
      calendarCovered: raw.calendarCovered
    };
  }
  if (raw.status !== "priced") return null;
  if (typeof raw.model !== "string" || typeof raw.currency !== "string" || typeof raw.beijingDate !== "string") return null;
  if (typeof raw.period !== "string" || !PERIODS.has(raw.period) || raw.calendarCovered !== true) return null;
  if (!isRecord5(raw.priceVersion)) return null;
  if (raw.priceVersion.source !== "builtin" && raw.priceVersion.source !== "custom") return null;
  if (typeof raw.priceVersion.model !== "string" || typeof raw.priceVersion.currency !== "string" || typeof raw.priceVersion.effectiveDate !== "string") return null;
  if (!isRateTable(raw.unitRates) || !isRecord5(raw.breakdown)) return null;
  const amountMicros = parseAmount(raw.amountMicros);
  if (amountMicros === null) return null;
  const parseGroup = (value) => {
    if (!isRecord5(value) || !isNonNegativeInteger(value.tokens)) return null;
    const amount = parseAmount(value.amountMicros);
    return amount === null ? null : { tokens: value.tokens, amountMicros: amount };
  };
  const cacheRead = parseGroup(raw.breakdown.cacheRead);
  const cacheMissInput = parseGroup(raw.breakdown.cacheMissInput);
  const output = parseGroup(raw.breakdown.output);
  if (cacheRead === null || cacheMissInput === null || output === null) return null;
  return {
    status: "priced",
    model: raw.model,
    currency: raw.currency,
    period: raw.period,
    beijingDate: raw.beijingDate,
    calendarCovered: true,
    priceVersion: {
      source: raw.priceVersion.source,
      model: raw.priceVersion.model,
      currency: raw.priceVersion.currency,
      effectiveDate: raw.priceVersion.effectiveDate
    },
    unitRates: {
      cacheHit: raw.unitRates.cacheHit,
      cacheMiss: raw.unitRates.cacheMiss,
      output: raw.unitRates.output
    },
    amountMicros,
    breakdown: { cacheRead, cacheMissInput, output }
  };
}
function errorCode(error) {
  if (isRecord5(error) && typeof error.code === "string") return error.code;
  if (error instanceof Error) return error.message === "invalid-ledger-format" ? error.message : "ledger-io-error";
  return "ledger-error";
}
function resolveLedgerPath(env = process.env) {
  const explicit = env.DSH_YUFAN_LEDGER_PATH?.trim();
  if (explicit) return explicit;
  const profile = env.DSH_PROFILE_DIR?.trim();
  if (profile) return join(profile, "yufan", "ledger.json");
  const home = env.DSH_HOME?.trim();
  if (home) return join(home, "yufan", "ledger.json");
  return join(homedir(), ".dsh", "yufan", "ledger.json");
}
var PriceLockStore = class {
  constructor(filePath) {
    this.filePath = filePath;
    this.load();
  }
  filePath;
  entries = /* @__PURE__ */ new Map();
  readOnly = false;
  lastFailure = null;
  get healthy() {
    return !this.readOnly;
  }
  get lastError() {
    return this.lastFailure;
  }
  get size() {
    return this.entries.size;
  }
  get(stepKey2) {
    return this.entries.get(stepKey2);
  }
  /** Read-only price locks whose request occurred on one Beijing calendar date. */
  entriesForDate(beijingDate) {
    const result = [];
    for (const entry of this.entries) {
      if (entry[1].beijingDate === beijingDate) result.push(entry);
    }
    return result;
  }
  /**
   * Persist one new price decision. On a write failure the in-memory entry is
   * rolled back so callers cannot show a lock that did not survive restart.
   */
  lock(stepKey2, price) {
    if (this.readOnly) return false;
    const previous = this.entries.get(stepKey2);
    this.entries.set(stepKey2, price);
    try {
      this.flush();
      this.lastFailure = null;
      return true;
    } catch (error) {
      if (previous === void 0) this.entries.delete(stepKey2);
      else this.entries.set(stepKey2, previous);
      this.lastFailure = errorCode(error);
      return false;
    }
  }
  load() {
    let text;
    try {
      text = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (isRecord5(error) && error.code === "ENOENT") return;
      this.readOnly = true;
      this.lastFailure = errorCode(error);
      return;
    }
    try {
      const parsed = JSON.parse(text);
      if (!isRecord5(parsed) || parsed.version !== LEDGER_VERSION || !isRecord5(parsed.entries)) {
        throw new Error("invalid-ledger-format");
      }
      const entries = /* @__PURE__ */ new Map();
      for (const [key, raw] of Object.entries(parsed.entries)) {
        const quote = storedToQuote(raw);
        if (quote === null) throw new Error("invalid-ledger-format");
        entries.set(key, quoteToStored(quote));
      }
      for (const [key, value] of entries) this.entries.set(key, value);
    } catch (error) {
      this.entries.clear();
      this.readOnly = true;
      this.lastFailure = errorCode(error);
    }
  }
  flush() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const document = {
      version: LEDGER_VERSION,
      entries: Object.fromEntries(this.entries)
    };
    const temp = `${this.filePath}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(document, null, 2)}
`, "utf8");
      renameSync(temp, this.filePath);
    } catch (error) {
      try {
        rmSync(temp, { force: true });
      } catch {
      }
      throw error;
    }
  }
};

// src/pricing.defaults.ts
var BUILTIN_PRICE_TABLES = [
  {
    model: "deepseek-flash",
    currency: "CNY",
    effectiveDate: "2026-12-18",
    offPeak: {
      cacheHit: "0.02",
      cacheMiss: "1.00",
      output: "4.00"
    },
    peak: {
      cacheHit: "0.04",
      cacheMiss: "2.00",
      output: "8.00"
    }
  },
  {
    model: "deepseek-v4-pro",
    currency: "CNY",
    effectiveDate: "2026-12-18",
    offPeak: {
      cacheHit: "0.15",
      cacheMiss: "4.50",
      output: "13.50"
    },
    peak: {
      cacheHit: "0.30",
      cacheMiss: "9.00",
      output: "27.00"
    }
  }
];

// src/model-aliases.ts
var OFFICIAL_MODEL_ALIASES = Object.freeze({
  "deepseek-v4-flash": "deepseek-flash",
  "deepseek-v4-flash-vision-exp": "deepseek-flash"
});
function normalizeModelKey(model) {
  return String(model).trim().toLowerCase();
}

// src/pricing.ts
var MICRO_UNITS_PER_YUAN = 1000000n;
var TOKENS_PER_MILLION = 1000000n;
var HALF_MICRO_UNIT = 500000n;
function isRecord6(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isValidDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}
function parseRate(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value);
  if (match === null) return null;
  const fraction = (match[2] ?? "").padEnd(6, "0");
  return BigInt(match[1]) * MICRO_UNITS_PER_YUAN + BigInt(fraction === "" ? "0" : fraction);
}
function parseRates(raw) {
  if (!isRecord6(raw)) return null;
  const cacheHit = parseRate(raw.cacheHit);
  const cacheMiss = parseRate(raw.cacheMiss);
  const output = parseRate(raw.output);
  if (cacheHit === null || cacheMiss === null || output === null) return null;
  return { cacheHit, cacheMiss, output };
}
function buildCatalog(customTables) {
  const byIdentity = /* @__PURE__ */ new Map();
  const groups = [
    { source: "builtin", tables: BUILTIN_PRICE_TABLES },
    { source: "custom", tables: customTables }
  ];
  for (const group of groups) {
    for (const table of group.tables) {
      if (!isRecord6(table)) continue;
      if (typeof table.model !== "string" || table.model.length === 0) continue;
      if (typeof table.currency !== "string" || typeof table.effectiveDate !== "string") continue;
      if (!isValidDate(table.effectiveDate)) continue;
      const currency = table.currency.toUpperCase();
      const modelKey = normalizeModelKey(table.model);
      if (modelKey.length === 0) continue;
      const key = `${modelKey}\0${currency}\0${table.effectiveDate}`;
      byIdentity.set(key, {
        source: group.source,
        model: table.model,
        modelKey,
        currency,
        effectiveDate: table.effectiveDate,
        peak: table.peak,
        offPeak: table.offPeak
      });
    }
  }
  return [...byIdentity.values()];
}
function validUsage(usage) {
  if (!isRecord6(usage)) return false;
  const fields = ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens", "totalTokens"];
  for (const field of fields) {
    const value = usage[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return false;
  }
  if (!Number.isSafeInteger(usage.cacheReadTokens + usage.cacheWriteTokens)) return false;
  if (usage.cacheReadTokens + usage.cacheWriteTokens > usage.inputTokens) return false;
  return true;
}
function unpriced(model, currency, reason, classification) {
  return {
    status: "unpriced",
    model,
    currency,
    reason,
    period: classification?.period ?? null,
    beijingDate: classification?.beijingDate ?? null,
    calendarCovered: classification?.calendarCovered ?? null
  };
}
function tokenCostMicros(tokens, rateMicrosPerMillion) {
  return (BigInt(tokens) * rateMicrosPerMillion + HALF_MICRO_UNIT) / TOKENS_PER_MILLION;
}
function priceUsage(input) {
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const modelKey = normalizeModelKey(model);
  const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
  const classification = classifyBeijingPeak(input.requestTimeMs);
  if (classification === null) return unpriced(model, currency, "invalid-time", null);
  if (!validUsage(input.usage)) return unpriced(model, currency, "invalid-usage", classification);
  const catalog = buildCatalog(input.customPriceTables ?? []);
  let modelEntries = catalog.filter((entry) => entry.modelKey === modelKey);
  if (modelEntries.length === 0 && Object.hasOwn(OFFICIAL_MODEL_ALIASES, modelKey)) {
    const canonicalKey = normalizeModelKey(OFFICIAL_MODEL_ALIASES[modelKey]);
    modelEntries = catalog.filter((entry) => entry.modelKey === canonicalKey);
  }
  if (modelEntries.length === 0) return unpriced(model, currency, "unknown-model", classification);
  const currencyEntries = modelEntries.filter((entry) => entry.currency === currency);
  if (currencyEntries.length === 0) return unpriced(model, currency, "currency-mismatch", classification);
  const eligible = currencyEntries.filter((entry) => entry.effectiveDate <= classification.beijingDate).sort((left, right) => right.effectiveDate.localeCompare(left.effectiveDate));
  const selected = eligible[0];
  if (selected === void 0) return unpriced(model, currency, "no-effective-price", classification);
  const rates = parseRates(classification.period === "peak" ? selected.peak : selected.offPeak);
  if (rates === null) return unpriced(model, currency, "invalid-price", classification);
  if (!classification.calendarCovered) return unpriced(model, currency, "calendar-uncovered", classification);
  const cacheReadTokens = input.usage.cacheReadTokens;
  const cacheMissInputTokens = input.usage.inputTokens - cacheReadTokens;
  const cacheReadAmount = tokenCostMicros(cacheReadTokens, rates.cacheHit);
  const cacheMissAmount = tokenCostMicros(cacheMissInputTokens, rates.cacheMiss);
  const outputAmount = tokenCostMicros(input.usage.outputTokens, rates.output);
  const unitRates = classification.period === "peak" ? selected.peak : selected.offPeak;
  return {
    status: "priced",
    model,
    currency,
    period: classification.period,
    beijingDate: classification.beijingDate,
    calendarCovered: true,
    priceVersion: {
      source: selected.source,
      model: selected.model,
      currency: selected.currency,
      effectiveDate: selected.effectiveDate
    },
    unitRates: {
      cacheHit: unitRates.cacheHit,
      cacheMiss: unitRates.cacheMiss,
      output: unitRates.output
    },
    amountMicros: cacheReadAmount + cacheMissAmount + outputAmount,
    breakdown: {
      cacheRead: { tokens: cacheReadTokens, amountMicros: cacheReadAmount },
      cacheMissInput: { tokens: cacheMissInputTokens, amountMicros: cacheMissAmount },
      output: { tokens: input.usage.outputTokens, amountMicros: outputAmount }
    }
  };
}

// src/index.ts
var name = "yufan";
var inject = ["sessions", "webServer"];
var VERSION = "0.1.3";
var SNAPSHOT_ROUTE = "/yufan/api/snapshot";
var EVENTS_ROUTE = "/yufan/api/events";
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}
function usageView(metrics) {
  return {
    inputTokens: metrics.inputTokens,
    cacheReadTokens: metrics.cacheReadTokens,
    cacheWriteTokens: metrics.cacheWriteTokens,
    outputTokens: metrics.outputTokens,
    totalTokens: metrics.totalTokens,
    requestCount: metrics.requestCount,
    unreportedUsageCount: metrics.unreportedUsageCount,
    failedAttemptCount: metrics.failedAttemptCount,
    abortedAttemptCount: metrics.abortedAttemptCount,
    otherAttemptCount: metrics.otherAttemptCount,
    durationMs: metrics.durationMs,
    averageTokensPerSecond: averageTokensPerSecond(metrics)
  };
}
function costView(steps, ledger, currency) {
  let priced = 0;
  let unpriced2 = 0;
  let amount = 0n;
  let cacheRead = 0n;
  let cacheMissInput = 0n;
  let output = 0n;
  for (const step of steps) {
    if (step.usage === null) continue;
    const lock = ledger.get(step.key);
    if (lock?.status === "priced" && lock.currency === currency) {
      priced += 1;
      amount += BigInt(lock.amountMicros);
      cacheRead += BigInt(lock.breakdown.cacheRead.amountMicros);
      cacheMissInput += BigInt(lock.breakdown.cacheMissInput.amountMicros);
      output += BigInt(lock.breakdown.output.amountMicros);
    } else {
      unpriced2 += 1;
    }
  }
  const status = priced === 0 && unpriced2 === 0 ? "empty" : priced === 0 ? "unpriced" : unpriced2 === 0 ? "priced" : "partial";
  return {
    status,
    currency,
    amountMicros: priced > 0 ? amount.toString() : null,
    cacheReadMicros: priced > 0 ? cacheRead.toString() : null,
    cacheMissInputMicros: priced > 0 ? cacheMissInput.toString() : null,
    outputMicros: priced > 0 ? output.toString() : null,
    pricedRequestCount: priced,
    unpricedRequestCount: unpriced2
  };
}
function costViewFromPrices(prices, currency) {
  let priced = 0;
  let unpriced2 = 0;
  let amount = 0n;
  let cacheRead = 0n;
  let cacheMissInput = 0n;
  let output = 0n;
  for (const lock of prices) {
    if (lock.status === "priced" && lock.currency === currency) {
      priced += 1;
      amount += BigInt(lock.amountMicros);
      cacheRead += BigInt(lock.breakdown.cacheRead.amountMicros);
      cacheMissInput += BigInt(lock.breakdown.cacheMissInput.amountMicros);
      output += BigInt(lock.breakdown.output.amountMicros);
    } else {
      unpriced2 += 1;
    }
  }
  const status = priced === 0 && unpriced2 === 0 ? "empty" : priced === 0 ? "unpriced" : unpriced2 === 0 ? "priced" : "partial";
  return {
    status,
    currency,
    amountMicros: priced > 0 ? amount.toString() : null,
    cacheReadMicros: priced > 0 ? cacheRead.toString() : null,
    cacheMissInputMicros: priced > 0 ? cacheMissInput.toString() : null,
    outputMicros: priced > 0 ? output.toString() : null,
    pricedRequestCount: priced,
    unpricedRequestCount: unpriced2
  };
}
function stepView(step, ledger, currency, ledgerHealthy) {
  const base = {
    key: step.key,
    seq: step.seq,
    messageId: step.messageId,
    turn: step.turn,
    step: step.step,
    time: step.time,
    durationMs: step.durationMs,
    provider: step.provider,
    model: step.model,
    interrupted: step.interrupted,
    usage: step.usage
  };
  const lock = ledger.get(step.key);
  if (lock?.status === "priced" && lock.currency === currency) {
    return {
      ...base,
      period: lock.period,
      beijingDate: lock.beijingDate,
      effectiveDate: lock.priceVersion.effectiveDate,
      priceStatus: "priced",
      priceReason: null,
      amountMicros: lock.amountMicros,
      breakdown: {
        cacheReadMicros: lock.breakdown.cacheRead.amountMicros,
        cacheMissInputMicros: lock.breakdown.cacheMissInput.amountMicros,
        outputMicros: lock.breakdown.output.amountMicros
      }
    };
  }
  if (lock?.status === "unpriced") {
    return {
      ...base,
      period: lock.period,
      beijingDate: lock.beijingDate,
      effectiveDate: null,
      priceStatus: "unpriced",
      priceReason: lock.reason,
      amountMicros: null,
      breakdown: null
    };
  }
  if (lock?.status === "priced") {
    return {
      ...base,
      period: lock.period,
      beijingDate: lock.beijingDate,
      effectiveDate: null,
      priceStatus: "unpriced",
      priceReason: "currency-mismatch",
      amountMicros: null,
      breakdown: null
    };
  }
  const classification = classifyBeijingPeak(step.time);
  return {
    ...base,
    period: classification?.period ?? null,
    beijingDate: classification?.beijingDate ?? null,
    effectiveDate: null,
    priceStatus: "unpriced",
    priceReason: step.usage === null ? "unreported-usage" : ledgerHealthy ? "missing-lock" : "ledger-unavailable",
    amountMicros: null,
    breakdown: null
  };
}
function apply(ctx, config) {
  const ledger = new PriceLockStore(resolveLedgerPath());
  const ark = new ArkReconciler(config);
  const collector = new UsageCollector(new UsageAggregator(), {
    onStepBooked(step) {
      try {
        if (ledger.get(step.key) !== void 0) return;
        const quote = priceUsage({
          usage: step.usage,
          requestTimeMs: step.time,
          model: step.model,
          currency: config.displayCurrency,
          customPriceTables: config.customPriceTables
        });
        ledger.lock(step.key, quoteToStored(quote));
      } catch {
      }
      try {
        ark.track(step);
      } catch {
      }
    }
  });
  collector.seed(ctx.sessions.list());
  const balance = new BalanceMonitor(config, ctx);
  const currency = config.displayCurrency;
  const buildSnapshot = (sessionId) => {
    const liveSession = ctx.sessions.get(sessionId);
    if (liveSession !== void 0) collector.ingestSession(liveSession);
    const usage = collector.getSessionUsage(sessionId);
    if (liveSession === void 0 && usage === void 0) return null;
    const now = Date.now();
    const stepsByMessageId = {};
    const turnByMessageId = {};
    const turns = [];
    for (const turn of usage?.turns ?? []) {
      const views = turn.steps.map((step) => stepView(step, ledger, currency, ledger.healthy));
      for (const view of views) {
        if (Object.prototype.hasOwnProperty.call(turnByMessageId, view.messageId)) turnByMessageId[view.messageId] = null;
        else turnByMessageId[view.messageId] = turn.turn;
        stepsByMessageId[view.messageId] = view;
      }
      turns.push({
        turn: turn.turn,
        openedAt: turn.openedAt,
        closedAt: turn.closedAt,
        usage: usageView(turn),
        cost: costView(turn.steps, ledger, currency),
        steps: views
      });
    }
    const allSteps = usage?.turns.flatMap((turn) => turn.steps) ?? [];
    const session = {
      sessionId,
      currentTurn: usage?.currentTurn ?? null,
      updatedAt: now,
      usage: usageView(usage ?? emptyUsageMetrics()),
      cost: costView(allSteps, ledger, currency),
      turns,
      stepsByMessageId,
      turnByMessageId,
      ledgerHealthy: ledger.healthy
    };
    const subagentIds = collector.getSubagentSessionIds(sessionId);
    let related = null;
    if (subagentIds.length > 0) {
      const members = [usage, ...subagentIds.map((id) => collector.getSessionUsage(id))].filter((item) => item !== void 0);
      const memberSteps = members.flatMap((item) => item.turns.flatMap((turn) => turn.steps));
      related = {
        subagentCount: subagentIds.length,
        usage: usageView(mergeUsageMetrics(members)),
        cost: costView(memberSteps, ledger, currency)
      };
    }
    const todayDate = getBeijingClock(now)?.beijingDate ?? null;
    let today = null;
    if (todayDate !== null) {
      const locks = ledger.entriesForDate(todayDate);
      const sessionIds = /* @__PURE__ */ new Set();
      for (const [key] of locks) {
        const marker = key.lastIndexOf(":assistant:");
        if (marker > 0) sessionIds.add(key.slice(0, marker));
      }
      today = {
        beijingDate: todayDate,
        currency,
        cost: costViewFromPrices(locks.map(([, lock]) => lock), currency),
        requestCount: locks.length,
        sessionCount: sessionIds.size
      };
    }
    const auxiliary = {
      session: collector.getAuxiliaryCounts(sessionId),
      today: todayDate === null ? emptyAuxiliaryRequestCounts() : collector.getAuxiliaryCountsForDate(todayDate)
    };
    return {
      schemaVersion: 1,
      generatedAt: now,
      sessionId,
      panel: {
        displayCurrency: currency,
        panelPosition: config.panelPosition,
        collapsed: config.collapsed
      },
      session,
      related,
      today,
      auxiliary,
      balance: balance.getState(),
      ark: ark.getState()
    };
  };
  const sseClients = /* @__PURE__ */ new Set();
  let broadcastScheduled = false;
  const writeSnapshot = (res, snapshot2) => {
    try {
      res.write(`data: ${JSON.stringify(snapshot2)}

`);
      return true;
    } catch {
      return false;
    }
  };
  const broadcast = () => {
    if (sseClients.size === 0) return;
    const bySession = /* @__PURE__ */ new Map();
    for (const client of [...sseClients]) {
      if (!bySession.has(client.sessionId)) bySession.set(client.sessionId, buildSnapshot(client.sessionId));
      const snapshot2 = bySession.get(client.sessionId);
      if (snapshot2 === null || snapshot2 === void 0) continue;
      if (!writeSnapshot(client.res, snapshot2)) {
        sseClients.delete(client);
        try {
          client.res.end();
        } catch {
        }
      }
    }
  };
  const scheduleBroadcast = () => {
    if (sseClients.size === 0 || broadcastScheduled) return;
    broadcastScheduled = true;
    queueMicrotask(() => {
      broadcastScheduled = false;
      broadcast();
    });
  };
  ctx.on("session/event", (session, event) => {
    collector.handleEvent(session, event);
    scheduleBroadcast();
  });
  const unsubscribeBalance = balance.subscribe(scheduleBroadcast);
  const unsubscribeArk = ark.subscribe(scheduleBroadcast);
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: SNAPSHOT_ROUTE,
    resource: async (request) => {
      const sessionId = new URL(request.url).searchParams.get("sessionId")?.trim() ?? "";
      if (sessionId.length === 0) return jsonResponse({ error: "missing-session-id" }, 400);
      const snapshot2 = buildSnapshot(sessionId);
      if (snapshot2 === null) return jsonResponse({ error: "session-not-found" }, 404);
      return jsonResponse(snapshot2);
    }
  }), "yufan: snapshot route");
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: EVENTS_ROUTE,
    handler: (request, response) => {
      const sessionId = new URL(request.url ?? "/", "http://localhost").searchParams.get("sessionId")?.trim() ?? "";
      if (sessionId.length === 0) {
        response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        response.end("missing sessionId");
        return;
      }
      const snapshot2 = buildSnapshot(sessionId);
      if (snapshot2 === null) {
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("session-not-found");
        return;
      }
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no"
      });
      response.flushHeaders();
      response.write(": connected\n\n");
      const client = { sessionId, res: response };
      sseClients.add(client);
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        sseClients.delete(client);
        try {
          response.end();
        } catch {
        }
      };
      request.on("close", cleanup);
      response.on("close", cleanup);
      response.on("error", cleanup);
      if (!writeSnapshot(response, snapshot2)) cleanup();
    }
  }), "yufan: snapshot SSE route");
  ctx.effect(() => () => {
    unsubscribeBalance();
    unsubscribeArk();
    balance.dispose();
    ark.dispose();
    for (const client of [...sseClients]) {
      sseClients.delete(client);
      try {
        client.res.end();
      } catch {
      }
    }
  }, "yufan: background read-only services and SSE clients");
  void balance.start();
  const api = {
    version: VERSION,
    ensureSession(sessionId) {
      const session = ctx.sessions.get(sessionId);
      if (session !== void 0) collector.ingestSession(session);
      return collector.getSessionUsage(sessionId);
    },
    getSessionUsage(sessionId) {
      return collector.getSessionUsage(sessionId);
    },
    getPriceLock(stepKey2) {
      return ledger.get(stepKey2);
    },
    isLedgerHealthy() {
      return ledger.healthy;
    },
    getBalanceState() {
      return balance.getState();
    },
    getArkState() {
      return ark.getState();
    }
  };
  ctx.provide("yufan", api);
}
export {
  Config,
  VERSION,
  apply,
  inject,
  name
};
