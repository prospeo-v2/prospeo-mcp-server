/**
 * Tools: enrich_waterfall and get_waterfall_status
 *
 * enrich_waterfall calls POST /enrich-waterfall and returns the job immediately; the search runs in the
 * background. get_waterfall_status calls POST /enrich-waterfall-status and never starts or charges anything.
 */

import { createHash } from "node:crypto";

import { logger } from "../utils/logger.js";
import { buildApiError, buildUnexpectedError, formatErrorText } from "../utils/errors.js";
import type { ProspeoAPIClient } from "../utils/api-client.js";
import { WATERFALL_IDENTIFIER_FIELDS, type EnrichWaterfallInput, type GetWaterfallStatusInput } from "../schemas.js";
import type { EnrichWaterfallAPIResponse, ToolResult, WaterfallStatusAPIResponse } from "../types.js";

type TextContent = { type: "text"; text: string };

function identifiers(input: EnrichWaterfallInput): Record<string, string> {
  const data: Record<string, string> = {};
  for (const field of WATERFALL_IDENTIFIER_FIELDS) {
    const value = input[field];
    if (typeof value === "string" && value.trim()) data[field] = value.trim();
  }
  return data;
}

/** The same type and identifiers always produce the same key, so an agent's retry never starts a second paid job. */
export function defaultRequestKey(type: string, data: Record<string, string>): string {
  const canonical = JSON.stringify([type, Object.keys(data).sort().map(key => [key, data[key]])]);
  return `mcp-${createHash("sha256").update(canonical).digest("hex").slice(0, 40)}`;
}

function text(result: unknown): TextContent {
  return { type: "text", text: JSON.stringify(result, null, 2) };
}

/** Start one person's EMAIL or MOBILE waterfall job. */
export async function enrichWaterfall(client: ProspeoAPIClient, input: EnrichWaterfallInput): Promise<TextContent> {
  const data = identifiers(input);
  const requestKey = input.request_key ?? defaultRequestKey(input.type, data);
  logger.info("Tool: enrich_waterfall called", { type: input.type, fields: Object.keys(data).sort() });

  let response: EnrichWaterfallAPIResponse;
  try {
    response = await client.post<EnrichWaterfallAPIResponse>("/enrich-waterfall", { type: input.type, data, request_key: requestKey });
  } catch (err) {
    const error = buildUnexpectedError(err);
    logger.error("enrich_waterfall: network error", { code: error.code });
    return {
      type: "text",
      text: formatErrorText({
        ...error,
        message: `${error.message} The job may already have started: call enrich_waterfall again with request_key "${requestKey}" and the same inputs — it returns the existing job and never charges twice.`,
      }),
    };
  }

  if (response.error || !response.job_id) {
    const error = buildApiError(response.error_code ?? "UNKNOWN");
    logger.warn("enrich_waterfall: API returned error", { error_code: response.error_code });
    return { type: "text", text: formatErrorText(error) };
  }

  const result: ToolResult = {
    success: true,
    data: {
      job_id: response.job_id,
      status: response.status,
      request_key: requestKey,
      next_step: "Call get_waterfall_status with this job_id until status is COMPLETED or FAILED.",
    },
  };
  return text(result);
}

/** Read a waterfall job; pending jobs carry retry_after_seconds. */
export async function getWaterfallStatus(client: ProspeoAPIClient, input: GetWaterfallStatusInput): Promise<TextContent> {
  let response: WaterfallStatusAPIResponse;
  try {
    response = await client.post<WaterfallStatusAPIResponse>("/enrich-waterfall-status", { job_id: input.job_id });
  } catch (err) {
    const error = buildUnexpectedError(err);
    logger.error("get_waterfall_status: network error", { code: error.code });
    return { type: "text", text: formatErrorText(error) };
  }

  if (response.error || !response.status) {
    const error = buildApiError(response.error_code ?? "UNKNOWN");
    logger.warn("get_waterfall_status: API returned error", { error_code: response.error_code });
    return { type: "text", text: formatErrorText(error) };
  }

  const pending = response.status === "QUEUED" || response.status === "RUNNING";
  const data: Record<string, unknown> = { job_id: response.job_id, status: response.status, type: response.type };
  if (pending) {
    data.retry_after_seconds = response.retry_after_seconds ?? 5;
  } else {
    data.found = response.found ?? false;
    data.value = response.value ?? null;
    data.credits_charged = response.credits_charged ?? null;
    if (response.status === "FAILED") data.failure_reason = response.failure_reason ?? "INTERNAL_ERROR";
  }
  const result: ToolResult = { success: true, data };
  return text(result);
}
