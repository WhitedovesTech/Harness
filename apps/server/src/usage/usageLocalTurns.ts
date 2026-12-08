import { type UsageProviderKind, UsageReadError } from "@ocean/contracts";
import type { UsageRecord } from "@ocean/provider-core/server/usage";
import * as NodeSqliteClient from "@ocean/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

const LOCAL_TURN_USAGE_PROVIDERS = {
  deepseek: "deepseek",
  kiro: "kiro",
  acpRegistry: "acp",
} as const satisfies Readonly<Record<string, UsageProviderKind>>;

interface LocalTurnRow {
  readonly provider_turn_id: string;
  readonly thread_id: string;
  readonly provider: keyof typeof LOCAL_TURN_USAGE_PROVIDERS;
  readonly timestamp: string | null;
  readonly turn_model: string | null;
  readonly run_model: string | null;
  readonly reported_model: string | null;
  readonly local_command: number | null;
  readonly input_tokens: number | null;
  readonly cached_input_tokens: number | null;
  readonly cache_creation_tokens: number | null;
  readonly output_tokens: number | null;
  readonly reasoning_tokens: number | null;
  readonly snapshot_input_tokens: number | null;
  readonly snapshot_cached_input_tokens: number | null;
  readonly snapshot_output_tokens: number | null;
  readonly snapshot_reasoning_tokens: number | null;
}

const count = (value: number | null): number =>
  value !== null && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;

export const scanLocalTurnUsage = Effect.fn("UsageService.scanLocalTurnUsage")(function* (
  sql: SqlClient.SqlClient | undefined,
  sinceMs: number,
  untilMs: number,
) {
  if (sql === undefined) return new Map<UsageProviderKind, UsageRecord[]>();
  const rows = yield* sql<LocalTurnRow>`
    SELECT
      turn.provider_turn_id,
      turn.thread_id,
      attempt.provider,
      COALESCE(
        turn.completed_at,
        turn.started_at,
        json_extract(turn.payload_json, '$.tokenUsage.updatedAt')
      ) AS timestamp,
      json_extract(turn.payload_json, '$.turnTokenUsage.models[0]') AS turn_model,
      json_extract(run.payload_json, '$.modelSelection.model') AS run_model,
      json_extract(turn.payload_json, '$.model') AS reported_model,
      json_extract(turn.payload_json, '$.turnTokenUsage.localCommand') AS local_command,
      json_extract(turn.payload_json, '$.turnTokenUsage.inputTokens') AS input_tokens,
      json_extract(turn.payload_json, '$.turnTokenUsage.cachedInputTokens') AS cached_input_tokens,
      json_extract(turn.payload_json, '$.turnTokenUsage.cacheCreationTokens') AS cache_creation_tokens,
      json_extract(turn.payload_json, '$.turnTokenUsage.outputTokens') AS output_tokens,
      json_extract(turn.payload_json, '$.turnTokenUsage.reasoningTokens') AS reasoning_tokens,
      json_extract(turn.payload_json, '$.tokenUsage.inputTokens') AS snapshot_input_tokens,
      json_extract(turn.payload_json, '$.tokenUsage.cachedInputTokens') AS snapshot_cached_input_tokens,
      json_extract(turn.payload_json, '$.tokenUsage.outputTokens') AS snapshot_output_tokens,
      json_extract(turn.payload_json, '$.tokenUsage.reasoningOutputTokens') AS snapshot_reasoning_tokens
    FROM orchestration_v2_projection_provider_turns AS turn
    INNER JOIN orchestration_v2_projection_run_attempts AS attempt
      ON attempt.attempt_id = turn.run_attempt_id
      AND attempt.thread_id = turn.thread_id
      AND attempt.provider_thread_id = turn.provider_thread_id
    LEFT JOIN orchestration_v2_projection_runs AS run
      ON run.run_id = attempt.run_id
      AND run.thread_id = attempt.thread_id
    WHERE attempt.provider IN ('deepseek', 'kiro', 'acpRegistry')
      AND COALESCE(
        turn.completed_at,
        turn.started_at,
        json_extract(turn.payload_json, '$.tokenUsage.updatedAt')
      ) >= ${DateTime.formatIso(DateTime.makeUnsafe(sinceMs))}
      AND COALESCE(
        turn.completed_at,
        turn.started_at,
        json_extract(turn.payload_json, '$.tokenUsage.updatedAt')
      ) < ${DateTime.formatIso(DateTime.makeUnsafe(untilMs))}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(
      (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: "Ocean orchestration turn usage could not be read.",
          cause,
        }),
    ),
  );

  const records = new Map<UsageProviderKind, UsageRecord[]>();
  for (const row of rows) {
    if (row.local_command === 1 || row.timestamp === null) continue;
    const timestamp = DateTime.make(row.timestamp);
    if (Option.isNone(timestamp)) continue;
    const timestampMs = DateTime.toEpochMillis(timestamp.value);
    const hasTurnUsage = row.input_tokens !== null || row.output_tokens !== null;
    const input = count(hasTurnUsage ? row.input_tokens : row.snapshot_input_tokens);
    const cached = count(hasTurnUsage ? row.cached_input_tokens : row.snapshot_cached_input_tokens);
    const cacheCreation = hasTurnUsage ? count(row.cache_creation_tokens) : 0;
    const output = count(hasTurnUsage ? row.output_tokens : row.snapshot_output_tokens);
    const reasoning = count(hasTurnUsage ? row.reasoning_tokens : row.snapshot_reasoning_tokens);
    if (input + output + cacheCreation === 0) continue;
    const provider = LOCAL_TURN_USAGE_PROVIDERS[row.provider];
    const model =
      row.turn_model?.trim() || row.reported_model?.trim() || row.run_model?.trim() || "unknown";
    const record: UsageRecord = {
      provider,
      timestampMs,
      model,
      sessionId: row.thread_id,
      totals: {
        uncachedInputTokens: Math.max(0, input - cached - cacheCreation),
        cachedInputTokens: cached,
        cacheCreationTokens: cacheCreation,
        outputTokens: output,
        reasoningTokens: Math.min(output, reasoning),
      },
      reportedCostUsd: null,
      speed: "standard",
      dedupeKey: `ocean-turn:${row.provider_turn_id}`,
    };
    const providerRecords = records.get(provider) ?? [];
    providerRecords.push(record);
    records.set(provider, providerRecords);
  }
  return records;
});
