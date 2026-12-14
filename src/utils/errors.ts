/**
 * Structured error handling for the Prospeo MCP server.
 *
 * Maps Prospeo API error codes to human-readable messages,
 * categories, and severity levels so AI agents get actionable feedback.
 */

import type { ErrorCategory, ErrorSeverity, ProspeoError } from "../types.js";

// ---------------------------------------------------------------------------
// Error code → friendly message map
// ---------------------------------------------------------------------------

const ERROR_MESSAGES: Record<string, string> = {
  INSUFFICIENT_CREDITS: "Your Prospeo account has insufficient credits. Please upgrade your plan or wait for the next billing cycle.",
  INVALID_DATAPOINTS: "The data provided is invalid or insufficient to perform enrichment. Provide at least one identifying field (linkedin_url, email, person_id, or full_name + company).",
  INVALID_COMPANY_DATAPOINTS: "The data provided is invalid or insufficient to perform company enrichment. Provide at least one identifying field (company_website, company_linkedin_url, company_name, or company_id).",
  INVALID_REQUEST: "The request is malformed. Check that all required fields are present and correctly formatted.",
  INVALID_FILTERS: "One or more search filters are invalid. Check the filter names and values.",
  PLAN_REQUIRED: "One or more filters in the request require a higher Prospeo plan. Remove the gated filters or upgrade the account to run this search.",
  RATE_LIMITED: "API rate limit exceeded. Please wait before making more requests.",
  RATE_LIMIT_EXCEEDED: "API rate limit exceeded. Please wait before making more requests.",
  NO_MATCH: "No record could be matched for the provided input. Try adding more identifying fields.",
  NO_RESULTS: "No results matched the provided search filters.",
  INTERNAL_ERROR: "Prospeo encountered an internal error. Please try again.",
  INVALID_API_KEY: "Invalid API key. Check your X-KEY header or PROSPEO_API_KEY environment variable.",
  ACCOUNT_RESTRICTED: "Your account is currently restricted. Please contact support@prospeo.io.",
  INVALID_REQUEST_KEY: "request_key must be 8-128 characters: letters, digits, '_', '-', '.', ':'.",
  REQUEST_KEY_REUSED: "This request_key was already used with different inputs. Use a new key for a new request.",
  JOB_NOT_FOUND: "No waterfall job with this job_id belongs to this API key.",
  SERVICE_TEMPORARILY_UNAVAILABLE: "Prospeo is temporarily unavailable. Retry shortly with the same request_key.",
};

// ---------------------------------------------------------------------------
// Error code → category + severity
// ---------------------------------------------------------------------------

interface ErrorMeta {
  category: ErrorCategory;
  severity: ErrorSeverity;
}

const ERROR_META: Record<string, ErrorMeta> = {
  INSUFFICIENT_CREDITS: { category: "api_client_error", severity: "high" },
  INVALID_DATAPOINTS: { category: "validation", severity: "low" },
  INVALID_REQUEST: { category: "validation", severity: "low" },
  INVALID_FILTERS: { category: "validation", severity: "low" },
  PLAN_REQUIRED: { category: "api_client_error", severity: "high" },
  RATE_LIMITED: { category: "rate_limit", severity: "medium" },
  RATE_LIMIT_EXCEEDED: { category: "rate_limit", severity: "medium" },
  NO_MATCH: { category: "api_client_error", severity: "low" },
  NO_RESULTS: { category: "api_client_error", severity: "low" },
  INTERNAL_ERROR: { category: "api_server_error", severity: "high" },
  INVALID_API_KEY: { category: "configuration", severity: "critical" },
  ACCOUNT_RESTRICTED: { category: "api_client_error", severity: "critical" },
  INVALID_REQUEST_KEY: { category: "validation", severity: "low" },
  REQUEST_KEY_REUSED: { category: "validation", severity: "low" },
  JOB_NOT_FOUND: { category: "api_client_error", severity: "low" },
  SERVICE_TEMPORARILY_UNAVAILABLE: { category: "api_server_error", severity: "medium" },
};

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Build a ProspeoError from an API error_code string.
 * Falls back to sensible defaults for unknown codes.
 */
export function buildApiError(errorCode: string, filterError?: string, entity: "person" | "company" = "person"): ProspeoError {
  const meta = ERROR_META[errorCode] ?? { category: "unknown" as ErrorCategory, severity: "medium" as ErrorSeverity };
  const messageKey = errorCode === "INVALID_DATAPOINTS" && entity === "company" ? "INVALID_COMPANY_DATAPOINTS" : errorCode;
  const baseMessage = ERROR_MESSAGES[messageKey] ?? `API error: ${errorCode}`;
  const message = filterError ? `${baseMessage} Detail: ${filterError}` : baseMessage;

  return { message, code: errorCode, ...meta };
}

/**
 * Build a ProspeoError from an unexpected JS exception (network timeout, parse failure, etc.)
 */
export function buildUnexpectedError(err: unknown): ProspeoError {
  const message = err instanceof Error ? err.message : String(err);

  // Classify common network errors
  if (message.includes("fetch") || message.includes("ECONNREFUSED") || message.includes("ETIMEDOUT")) {
    return {
      message: `Network error contacting Prospeo API: ${message}`,
      code: "NETWORK_ERROR",
      category: "api_server_error",
      severity: "high",
    };
  }

  if (message.includes("timeout") || message.includes("AbortError")) {
    return {
      message: "Request to Prospeo API timed out. Please try again.",
      code: "TIMEOUT",
      category: "api_server_error",
      severity: "medium",
    };
  }

  return {
    message: `Unexpected error: ${message}`,
    code: "UNKNOWN",
    category: "unknown",
    severity: "medium",
  };
}

/**
 * Format a ToolResult error into an MCP-compatible text response.
 * Returns a plain string that AI agents can read and act on.
 */
export function formatErrorText(error: ProspeoError): string {
  return JSON.stringify({ success: false, error }, null, 2);
}
