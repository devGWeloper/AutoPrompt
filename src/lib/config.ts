import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { logger } from "./logger";

export type AppEnv = "dev" | "prd";

/** Oracle connection settings for the PTX-owned DB (PTX_* tables). */
export interface DbConfig {
  user: string;
  password: string;
  connectString: string;
}

/** One request header the endpoint wants. A slot with a blank `name` is unused
 * and is skipped, so empty slots can sit in the config as placeholders. */
export interface AgentHeader {
  name: string;
  value: string;
}

/** One endpoint the flow can call. A and B are configured independently —
 * different URL, different header names AND values. There is no shared fallback
 * between them; A is simply the default. */
export interface AgentSideConfig {
  url: string;
  /** Sent as-is. `Content-Type: application/json` is added by the caller and is
   * not listed here. */
  headers: AgentHeader[];
}

/** External chat / super-agent integration (flow-level RAGAS answer generation). */
export interface AgentConfig {
  /** "external" routes answer generation to the real chat endpoint; "stub" returns a placeholder. */
  runMode: "external" | "stub";
  /** Caller's employee number. Goes out in the BODY (`user_id` and
   * `CUBE_USER_ID`), not as a header — headers are per-side and explicit. */
  userId: string;
  /** How long one endpoint call may take before it is aborted. From
   * `agent.timeoutSec` (default 90s) — a flow that fans out to several nodes is
   * slow, so this is generous on purpose. */
  timeoutMs: number;
  /** Pause between two outbound model calls, in ms. From `agent.caseDelaySec`
   * (default 0 = back-to-back). It paces both the run loop (case to case) and
   * every call to the judge LLM / embedding endpoint. The first call never
   * waits, the gap is measured from the previous call's end, and a cancel cuts
   * the wait short. */
  caseDelayMs: number;
  /** Side A. Also the default: a run that names no side calls A. */
  a: AgentSideConfig;
  /** Side B — the comparison target. */
  b: AgentSideConfig;
}

/** OpenAI-compatible endpoint (base URL + key + model). Used for the RAGAS
 * judge LLM and, separately, the embedding model. `endpoint` empty → not set. */
export interface OpenAiCompatConfig {
  endpoint: string;
  apiKey: string;
  model: string;
}

export type RagasEngineMode = "auto" | "fallback" | "ragas";

/** One GitLab project the MR gate watches (docs/gate-design.md). */
export interface GateProjectConfig {
  /** Numeric id or URL-encoded path. */
  gitlabProjectId: string;
  /** '' = every source branch. Set only to narrow the gate to one source. */
  sourceBranch: string;
  /** MRs into this branch are the gate's subject (default "prd"). */
  targetBranch: string;
  /** The dataset whose latest single run is the evidence. 0 = not set: the latest single run
   * across every dataset is the evidence. */
  datasetId: number;
}

/** MR gate — approves MRs into the target branch (prd) when the dataset's latest test run passed.
 * The periodic batch runs only when `gate.batchEnabled: true`; the webhook / manual-run
 * endpoints work whenever the gate is configured. Dry-run (comment only) unless `gate.dryRun: false`. */
export interface GateConfig {
  /** Run the periodic tick (timer). Does not affect the webhook / manual-run endpoints. */
  batchEnabled: boolean;
  dryRun: boolean;
  /** false = never post MR comments (log only). */
  comment: boolean;
  intervalMs: number;
  /** Shared secret for the webhook (X-Gitlab-Token) and manual run (X-Gate-Secret). */
  secret: string;
  /** In-house GitLab API base; calls go to `${baseUrl}/v1/…`. */
  baseUrl: string;
  /** GITLAB-AUTH header. Credential — must never reach a log or a response. */
  gitlabAuth: string;
  /** AUTH-TOKEN header. Credential — must never reach a log or a response. */
  authToken: string;
  timeoutMs: number;
  /** Directory of the gate-only log files (gate-YYYY-MM-DD.log), relative to the working directory. */
  logDir: string;
  /** Gate log files older than this many days are deleted. 0 = keep forever. */
  logRetainDays: number;
  projects: GateProjectConfig[];
}

interface AppConfig {
  appEnv: AppEnv;
  /** null when the DB block is incomplete (treated as "not connected"). */
  db: DbConfig | null;
  agent: AgentConfig;
  /** RAGAS judge LLM (OpenAI-compatible). endpoint empty → LLM scoring disabled. */
  llm: OpenAiCompatConfig;
  /** Embedding model (OpenAI-compatible). Needed for answer_relevancy / semantic
   * part of answer_correctness. endpoint empty → those degrade to null/lexical. */
  embedding: OpenAiCompatConfig;
  /** auto (LLM engine when llm configured, else fallback) | fallback | ragas. */
  ragasEngine: RagasEngineMode;
  /** MR gate settings (server-side only; holds a credential). */
  gate: GateConfig;
  /** API keys of the LLM servers the *agent* calls, by name. A registered LLM
   * server (PTX_LLMSVR_MAS.KEY_REF) points at one of these names; the value
   * lives only here and is handed to the agent per call in a request header,
   * never written to the DB. Empty values are dropped. */
  llmKeys: Record<string, string>;
  sourceFile: string | null;
}

interface RawSide {
  url?: string;
  headers?: { name?: string; value?: string }[];
}

interface RawConfig {
  db?: Partial<DbConfig>;
  agent?: {
    runMode?: string;
    userId?: string;
    timeoutSec?: number;
    caseDelaySec?: number;
    a?: RawSide;
    b?: RawSide;
  };
  llm?: Partial<OpenAiCompatConfig>;
  embedding?: Partial<OpenAiCompatConfig>;
  ragasEngine?: string;
  llmKeys?: Record<string, unknown>;
  gate?: {
    batchEnabled?: unknown;
    dryRun?: unknown;
    comment?: unknown;
    intervalSec?: unknown;
    secret?: unknown;
    logDir?: unknown;
    logRetainDays?: unknown;
    gitlab?: { baseUrl?: unknown; gitlabAuth?: unknown; authToken?: unknown; timeoutSec?: unknown };
    projects?: { gitlabProjectId?: unknown; sourceBranch?: unknown; targetBranch?: unknown; datasetId?: unknown }[];
  };
}

const DEV_FILE = "config.dev.yml";
const PRD_FILE = "config.yml";

let cached: AppConfig | null = null;

function readYaml(file: string): RawConfig | null {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = yaml.load(raw);
    return (parsed && typeof parsed === "object" ? parsed : {}) as RawConfig;
  } catch (e) {
    logger.error("config read failed", { file, err: String(e) });
    return null;
  }
}

function normalizeDb(raw: RawConfig | null): DbConfig | null {
  const v = raw?.db;
  if (!v) return null;
  const user = (v.user ?? "").trim();
  const password = (v.password ?? "").trim();
  const connectString = (v.connectString ?? "").trim();
  if (!user || !password || !connectString) return null;
  return { user, password, connectString };
}

function normalizeSide(v: RawSide | undefined): AgentSideConfig {
  const headers: AgentHeader[] = [];
  for (const h of Array.isArray(v?.headers) ? v!.headers : []) {
    const name = String(h?.name ?? "").trim();
    // An empty slot is a placeholder waiting to be filled in, not a header.
    if (!name) continue;
    headers.push({ name, value: String(h?.value ?? "").trim() });
  }
  return { url: (v?.url ?? "").trim().replace(/\/+$/, ""), headers };
}

const DEFAULT_TIMEOUT_SEC = 90;

/** Seconds → ms. A missing, non-numeric or non-positive value falls back to the
 * default rather than producing a call that aborts instantly. */
function normalizeTimeout(v: unknown): number {
  const sec = Number(v);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : DEFAULT_TIMEOUT_SEC * 1000;
}

/** Seconds → ms. Missing, non-numeric or non-positive means no pause at all.
 * Fractions are kept (0.5 → 500ms): the useful range here is sub-second. */
function normalizeCaseDelay(v: unknown): number {
  const sec = Number(v);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0;
}

function normalizeAgent(raw: RawConfig | null): AgentConfig {
  const a = raw?.agent ?? {};
  return {
    runMode: (a.runMode ?? "").trim().toLowerCase() === "external" ? "external" : "stub",
    userId: (a.userId ?? "pm-test").trim() || "pm-test",
    timeoutMs: normalizeTimeout(a.timeoutSec),
    caseDelayMs: normalizeCaseDelay(a.caseDelaySec),
    a: normalizeSide(a.a),
    b: normalizeSide(a.b),
  };
}

function normalizeOpenAi(raw: Partial<OpenAiCompatConfig> | undefined): OpenAiCompatConfig {
  return {
    endpoint: (raw?.endpoint ?? "").trim().replace(/\/+$/, ""),
    apiKey: (raw?.apiKey ?? "").trim(),
    model: (raw?.model ?? "").trim(),
  };
}

/** Names are what the settings screen offers and what the DB stores, so they
 * are held to the same identifier rule the server-side check uses. A malformed
 * name is skipped with a warning rather than failing the whole config load. */
const LLM_KEY_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function normalizeLlmKeys(raw: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const name = k.trim();
    const value = typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
    if (!LLM_KEY_NAME_RE.test(name)) {
      logger.warn("llmKeys entry skipped — bad name", { name });
      continue;
    }
    if (value) out[name] = value;
  }
  return out;
}

const GATE_DEFAULT_INTERVAL_SEC = 300;
const GATE_MIN_INTERVAL_SEC = 30;
const GATE_DEFAULT_TIMEOUT_SEC = 15;

function str(v: unknown): string {
  return typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
}

const GATE_DEFAULT_LOG_RETAIN_DAYS = 30;

/** Days to keep gate log files. Blank / malformed → 30; 0 → keep forever. */
function normalizeRetainDays(v: unknown): number {
  if (str(v) === "") return GATE_DEFAULT_LOG_RETAIN_DAYS;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : GATE_DEFAULT_LOG_RETAIN_DAYS;
}

/** Safe defaults: disabled, dry-run, comments on. Anything malformed falls back
 * to the cautious side rather than failing the whole config load. */
function normalizeGate(raw: RawConfig | null): GateConfig {
  const g = raw?.gate ?? {};
  const interval = Number(g.intervalSec);
  const timeout = Number(g.gitlab?.timeoutSec);
  const projects: GateProjectConfig[] = [];
  for (const p of Array.isArray(g.projects) ? g.projects : []) {
    const gitlabProjectId = str(p?.gitlabProjectId);
    // A placeholder slot (blank gitlabProjectId) is not a project.
    if (!gitlabProjectId) continue;
    // datasetId blank / 0 = not set → every dataset. Anything else must be a positive integer;
    // a malformed value is skipped loudly rather than silently widened to "every dataset".
    const rawDataset = str(p?.datasetId);
    const datasetId = rawDataset === "" ? 0 : Number(rawDataset);
    if (!Number.isInteger(datasetId) || datasetId < 0) {
      logger.warn("gate project skipped — datasetId must be a positive integer, or blank / 0 for every dataset", {
        project: gitlabProjectId,
      });
      continue;
    }
    projects.push({
      gitlabProjectId,
      sourceBranch: str(p?.sourceBranch),
      targetBranch: str(p?.targetBranch) || "prd",
      datasetId,
    });
  }
  return {
    batchEnabled: g.batchEnabled === true,
    dryRun: g.dryRun !== false,
    comment: g.comment !== false,
    intervalMs:
      (Number.isFinite(interval) && interval >= GATE_MIN_INTERVAL_SEC ? interval : GATE_DEFAULT_INTERVAL_SEC) * 1000,
    secret: str(g.secret),
    baseUrl: str(g.gitlab?.baseUrl).replace(/\/+$/, ""),
    gitlabAuth: str(g.gitlab?.gitlabAuth),
    authToken: str(g.gitlab?.authToken),
    timeoutMs: (Number.isFinite(timeout) && timeout > 0 ? timeout : GATE_DEFAULT_TIMEOUT_SEC) * 1000,
    logDir: str(g.logDir) || "logs",
    logRetainDays: normalizeRetainDays(g.logRetainDays),
    projects,
  };
}

function normalizeRagasEngine(v: string | undefined): RagasEngineMode {
  const m = (v ?? "").trim().toLowerCase();
  return m === "fallback" || m === "ragas" ? m : "auto";
}

export function loadConfig(): AppConfig {
  if (cached) return cached;
  const root = process.cwd();
  const devPath = path.join(root, DEV_FILE);
  const prdPath = path.join(root, PRD_FILE);

  let appEnv: AppEnv;
  let sourceFile: string | null;
  let raw: RawConfig | null;

  if (fs.existsSync(devPath)) {
    appEnv = "dev";
    sourceFile = devPath;
    raw = readYaml(devPath);
  } else if (fs.existsSync(prdPath)) {
    appEnv = "prd";
    sourceFile = prdPath;
    raw = readYaml(prdPath);
  } else {
    appEnv = "dev";
    sourceFile = null;
    raw = null;
    logger.warn("no config file found", { tried: [devPath, prdPath] });
  }

  cached = {
    appEnv,
    db: normalizeDb(raw),
    agent: normalizeAgent(raw),
    llm: normalizeOpenAi(raw?.llm),
    embedding: normalizeOpenAi(raw?.embedding),
    ragasEngine: normalizeRagasEngine(raw?.ragasEngine),
    gate: normalizeGate(raw),
    llmKeys: normalizeLlmKeys(raw?.llmKeys),
    sourceFile,
  };
  logger.info("config loaded", {
    appEnv: cached.appEnv,
    sourceFile: cached.sourceFile,
    dbConfigured: cached.db !== null,
    runMode: cached.agent.runMode,
    agentTimeoutSec: cached.agent.timeoutMs / 1000,
    agentCaseDelaySec: cached.agent.caseDelayMs / 1000,
    agentUrlA: cached.agent.a.url,
    agentUrlB: cached.agent.b.url,
    // Names only — the values are credentials and must not reach the log.
    agentHeadersA: cached.agent.a.headers.map((h) => h.name),
    agentHeadersB: cached.agent.b.headers.map((h) => h.name),
    ragasEngine: cached.ragasEngine,
    llmConfigured: cached.llm.endpoint !== "",
    embeddingConfigured: cached.embedding.endpoint !== "",
    // Names only, as with the agent headers above.
    llmKeys: Object.keys(cached.llmKeys),
    // Set / not-set flags only — the auth keys and secret never reach the log.
    gate: {
      batchEnabled: cached.gate.batchEnabled,
      baseUrlSet: cached.gate.baseUrl !== "",
      gitlabAuthSet: cached.gate.gitlabAuth !== "",
      authTokenSet: cached.gate.authToken !== "",
      secretSet: cached.gate.secret !== "",
      projects: cached.gate.projects.map((p) => ({ project: p.gitlabProjectId, datasetId: p.datasetId || "(all)" })),
      rawProjectsIsList: Array.isArray(raw?.gate?.projects),
    },
  });
  return cached;
}

export function getAppEnv(): AppEnv {
  return loadConfig().appEnv;
}

export function getDbConfig(): DbConfig | null {
  return loadConfig().db;
}

export function getAgentConfig(): AgentConfig {
  return loadConfig().agent;
}

/** The one wire timeout every outbound call gets — chat endpoint, judge LLM and
 * embeddings alike: `agent.timeoutSec`, 90s by default. Node's own fetch timers
 * are lined up with it in `fetchWithTimeout` (lib/http.ts). */
export function getCallTimeoutMs(): number {
  return loadConfig().agent.timeoutMs;
}

/** How long to wait between two outbound model calls — `agent.caseDelaySec`,
 * 0 by default. A throttle for endpoints that cannot take calls back to back.
 * Two places read it: the run loop pauses between cases (services/flow), and
 * every judge-LLM and embedding request queues behind it (ragas/llmClient) —
 * so a purpose fill or a scoring pass is paced the same as a run. */
export function getCaseDelayMs(): number {
  return loadConfig().agent.caseDelayMs;
}

/** The endpoint a run talks to. Anything that does not name a side gets A —
 * A *is* the default, so there is no separate shared URL to fall back to. */
export function getFlowSide(side?: "a" | "b" | null): AgentSideConfig {
  const a = loadConfig().agent;
  return side === "b" ? a.b : a.a;
}

/** That side's URL. '' when it is not configured. */
export function getFlowBaseUrl(side?: "a" | "b" | null): string {
  return getFlowSide(side).url;
}

/** That side's configured headers (Content-Type not included). */
export function getFlowHeaders(side?: "a" | "b" | null): AgentHeader[] {
  return getFlowSide(side).headers;
}

export function getLlmConfig(): OpenAiCompatConfig {
  return loadConfig().llm;
}

export function getEmbeddingConfig(): OpenAiCompatConfig {
  return loadConfig().embedding;
}

/** The agent's LLM-server keys, name → value. Server-side only. */
export function getLlmKeys(): Record<string, string> {
  return loadConfig().llmKeys;
}

/** Just the names — what the settings screen may offer. */
export function getLlmKeyNames(): string[] {
  return Object.keys(loadConfig().llmKeys);
}

/** MR gate settings. Server-side only — contains the bot token and shared secret. */
export function getGateConfig(): GateConfig {
  return loadConfig().gate;
}

export function getRagasEngineMode(): RagasEngineMode {
  return loadConfig().ragasEngine;
}

/**
 * Resolve which scorer to use, mirroring the old backend get_scorer():
 * - "fallback" → always the lexical fallback
 * - "auto"/"ragas" → the LLM engine when an LLM endpoint is configured, else fallback
 */
export function resolveRagasEngine(): "RAGAS" | "FALLBACK" {
  const c = loadConfig();
  if (c.ragasEngine === "fallback") return "FALLBACK";
  return c.llm.endpoint !== "" ? "RAGAS" : "FALLBACK";
}
