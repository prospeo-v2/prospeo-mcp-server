import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { defaultRequestKey, enrichWaterfall, getWaterfallStatus } from "../enrich-waterfall.js";
import { EnrichWaterfallSchema, GetWaterfallStatusSchema } from "../../schemas.js";
import { createMCPServer } from "../../create-server.js";
import type { ProspeoAPIClient } from "../../utils/api-client.js";

function mockClient(returnValue: unknown): ProspeoAPIClient & { post: ReturnType<typeof vi.fn> } {
  return { post: vi.fn().mockResolvedValue(returnValue) } as unknown as ProspeoAPIClient & { post: ReturnType<typeof vi.fn> };
}

const config = { apiBaseUrl: "https://api.example.test", apiV2Prefix: "/api/v2", timeoutMs: 100, logLevel: "ERROR" };
afterEach(() => vi.unstubAllGlobals());

describe("enrich_waterfall", () => {
  it("starts a job with only the supplied identifiers and returns its id and key", async () => {
    const client = mockClient({ error: false, job_id: "job-1", status: "QUEUED" });

    const result = JSON.parse((await enrichWaterfall(client, { type: "EMAIL", full_name: "Jane Doe", company_website: "acme.com" })).text);

    const [path, body] = client.post.mock.calls[0];
    expect(path).toBe("/enrich-waterfall");
    expect(body).toEqual({ type: "EMAIL", data: { full_name: "Jane Doe", company_website: "acme.com" }, request_key: defaultRequestKey("EMAIL", { full_name: "Jane Doe", company_website: "acme.com" }) });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ job_id: "job-1", status: "QUEUED", request_key: body.request_key });
  });

  it("derives one stable key per request that the backend accepts", () => {
    const a = defaultRequestKey("EMAIL", { full_name: "Jane Doe", company_website: "acme.com" });
    const b = defaultRequestKey("EMAIL", { company_website: "acme.com", full_name: "Jane Doe" });
    expect(a).toBe(b);
    expect(a).not.toBe(defaultRequestKey("MOBILE", { full_name: "Jane Doe", company_website: "acme.com" }));
    expect(a).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
  });

  it("passes a caller's key through unchanged", async () => {
    const client = mockClient({ error: false, job_id: "job-2", status: "QUEUED" });
    await enrichWaterfall(client, { type: "MOBILE", linkedin_url: "https://www.linkedin.com/in/jane", request_key: "caller-key-0001" });
    expect(client.post.mock.calls[0][1].request_key).toBe("caller-key-0001");
  });

  it.each(["REQUEST_KEY_REUSED", "INVALID_DATAPOINTS", "INSUFFICIENT_CREDITS", "RATE_LIMITED"])("reports %s from the public envelope", async code => {
    const parsed = JSON.parse((await enrichWaterfall(mockClient({ error: true, error_code: code }), { type: "EMAIL", email: "j@acme.com" })).text);
    expect(parsed.success).toBe(false);
    expect(parsed.error.code).toBe(code);
  });

  it("never resubmits after a network error and tells the caller which key to reuse", async () => {
    const client = { post: vi.fn().mockRejectedValue(new Error("fetch failed")) } as unknown as ProspeoAPIClient & { post: ReturnType<typeof vi.fn> };
    const parsed = JSON.parse((await enrichWaterfall(client, { type: "EMAIL", email: "j@acme.com", request_key: "caller-key-0002" })).text);
    expect(client.post).toHaveBeenCalledOnce();
    expect(parsed.success).toBe(false);
    expect(parsed.error.message).toContain("caller-key-0002");
  });

  it("rejects unknown arguments and bad types before any request", () => {
    expect(EnrichWaterfallSchema.safeParse({ type: "EMAIL", email: "j@acme.com", enrich_mobile: true }).success).toBe(false);
    expect(EnrichWaterfallSchema.safeParse({ type: "PHONE", email: "j@acme.com" }).success).toBe(false);
    expect(EnrichWaterfallSchema.safeParse({ type: "EMAIL", email: "j@acme.com", request_key: "bad key" }).success).toBe(false);
    expect(GetWaterfallStatusSchema.safeParse({ job_id: "x", extra: 1 }).success).toBe(false);
  });
});

describe("get_waterfall_status", () => {
  it("returns retry guidance while pending", async () => {
    const parsed = JSON.parse((await getWaterfallStatus(mockClient({ error: false, job_id: "j", status: "RUNNING", type: "EMAIL", retry_after_seconds: 7 }), { job_id: "j" })).text);
    expect(parsed.data).toEqual({ job_id: "j", status: "RUNNING", type: "EMAIL", retry_after_seconds: 7 });
  });

  it("returns the found value and the credits charged", async () => {
    const body = { error: false, job_id: "j", status: "COMPLETED", type: "EMAIL", found: true, value: "jane@acme.com", credits_charged: 2 };
    const parsed = JSON.parse((await getWaterfallStatus(mockClient(body), { job_id: "j" })).text);
    expect(parsed.data).toEqual({ job_id: "j", status: "COMPLETED", type: "EMAIL", found: true, value: "jane@acme.com", credits_charged: 2 });
  });

  it("keeps an unknown charge distinct from zero and reports a failure reason", async () => {
    const body = { error: false, job_id: "j", status: "FAILED", type: "MOBILE", found: false, value: null, credits_charged: null, failure_reason: "INSUFFICIENT_CREDITS" };
    const parsed = JSON.parse((await getWaterfallStatus(mockClient(body), { job_id: "j" })).text);
    expect(parsed.data.credits_charged).toBeNull();
    expect(parsed.data.failure_reason).toBe("INSUFFICIENT_CREDITS");
  });

  it("reports a job another key cannot read", async () => {
    const parsed = JSON.parse((await getWaterfallStatus(mockClient({ error: true, error_code: "JOB_NOT_FOUND" }), { job_id: "j" })).text);
    expect(parsed.error.code).toBe("JOB_NOT_FOUND");
  });
});

import { compilePublicTools } from "../../public-tools.js";

const v3PublicTools = compilePublicTools({
  schemaVersion: 1,
  tools: [
    {
      name: "invoice_list",
      description: "Read invoices.",
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
      endpoint: { method: "POST", path: "/api/v2/tools/invoice-list" },
    },
  ],
});

describe("waterfall tool registration", () => {
  it("hides both waterfall tools when the V3 public catalog is unavailable (V2 backend)", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const server = createMCPServer("user-key", config);
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    try {
      const names = (await client.listTools()).tools.map(tool => tool.name);
      expect(names).not.toContain("enrich_waterfall");
      expect(names).not.toContain("get_waterfall_status");

      const blockedStart = await client.callTool({ name: "enrich_waterfall", arguments: { type: "EMAIL", email: "j@acme.com" } });
      expect(blockedStart.isError).toBe(true);
      expect(JSON.parse((blockedStart.content as Array<{ text: string }>)[0].text).error.code).toBe("UNKNOWN_TOOL");

      const blockedStatus = await client.callTool({ name: "get_waterfall_status", arguments: { job_id: "6747b2f0c9e1a4d3f2b18e55" } });
      expect(blockedStatus.isError).toBe(true);
      expect(JSON.parse((blockedStatus.content as Array<{ text: string }>)[0].text).error.code).toBe("UNKNOWN_TOOL");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("lists both tools when the V3 public catalog is loaded, marks only the start as a paid effect, and calls the root routes with the caller's key", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: false, job_id: "job-9", status: "QUEUED" })));
    vi.stubGlobal("fetch", fetch);
    const server = createMCPServer("user-key", config, v3PublicTools);
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    try {
      const tools = (await client.listTools()).tools;
      const start = tools.find(tool => tool.name === "enrich_waterfall");
      const status = tools.find(tool => tool.name === "get_waterfall_status");
      expect(start?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
      expect(status?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
      expect(start?.inputSchema.additionalProperties).toBe(false);

      await client.callTool({ name: "enrich_waterfall", arguments: { type: "EMAIL", email: "j@acme.com" } });
      expect(fetch.mock.calls[0][0]).toBe("https://api.example.test/enrich-waterfall");
      expect(fetch.mock.calls[0][1].headers["X-KEY"]).toBe("user-key");

      const invalid = await client.callTool({ name: "get_waterfall_status", arguments: {} });
      expect(invalid.isError).toBe(true);
      expect(JSON.parse((invalid.content as Array<{ text: string }>)[0].text).error.code).toBe("VALIDATION_ERROR");
      expect(fetch).toHaveBeenCalledOnce();

      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: true, error_code: "JOB_NOT_FOUND" })));
      const missing = await client.callTool({ name: "get_waterfall_status", arguments: { job_id: "6747b2f0c9e1a4d3f2b18e55" } });
      expect(missing.isError).toBe(true);
      expect(JSON.parse((missing.content as Array<{ text: string }>)[0].text).error.code).toBe("JOB_NOT_FOUND");

      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: true, error_code: "NO_MATCH" })));
      const notFound = await client.callTool({ name: "enrich_person", arguments: { email: "nobody@example.com" } });
      expect(notFound.isError).not.toBe(true);
      expect(JSON.parse((notFound.content as Array<{ text: string }>)[0].text).error.code).toBe("NO_MATCH");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
