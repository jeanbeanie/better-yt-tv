// server/src/ai/openaiResponses.test.ts
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: {
    OPENAI_API_KEY: "test-api-key" as string | undefined,
    OPENAI_MODEL: "gpt-test-model",
  },
}));

vi.mock("../config/env.js", () => ({ env: mockEnv }));

import {
  callOpenAiJson,
  aiSuggestionsEnabled,
  OpenAiError,
  OPENAI_REASONING_EFFORT,
} from "./openaiResponses.js";

const originalFetch = global.fetch;
const fetchMock = vi.fn();

const ARGS = {
  system: "SYSTEM_MARKER group the channels",
  user: "USER_MARKER CHANNELS 1|Example",
  schemaName: "suggest_lists",
  schema: {
    type: "object",
    properties: { suggestions: { type: "array" } },
    required: ["suggestions"],
    additionalProperties: false,
  },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function outputMessage(content: unknown[]) {
  return { type: "message", role: "assistant", content };
}

function namedError(name: string, message: string) {
  const err = new Error(message);
  err.name = name;
  return err;
}

async function captureError(promise: Promise<unknown>): Promise<OpenAiError> {
  try {
    await promise;
  } catch (err) {
    return err as OpenAiError;
  }
  throw new Error("expected the call to reject");
}

function sentBody() {
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  return JSON.parse(init.body as string);
}

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockEnv.OPENAI_API_KEY = "test-api-key";
  mockEnv.OPENAI_MODEL = "gpt-test-model";
});

afterAll(() => {
  global.fetch = originalFetch;
});

describe("callOpenAiJson request", () => {
  it("posts the responses body with key, model, effort and strict schema", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [outputMessage([{ type: "output_text", text: "{}" }])],
      }),
    );

    await callOpenAiJson(ARGS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer test-api-key");

    const body = sentBody();
    expect(body.model).toBe("gpt-test-model");
    expect(body.reasoning).toEqual({ effort: OPENAI_REASONING_EFFORT });
    expect(body.store).toBe(false);
    expect(body.max_output_tokens).toBe(8000);
    expect(body.input).toEqual([
      { role: "system", content: ARGS.system },
      { role: "user", content: ARGS.user },
    ]);
    expect(body.text.format).toEqual({
      type: "json_schema",
      name: "suggest_lists",
      strict: true,
      schema: ARGS.schema,
    });
  });
});

describe("callOpenAiJson success", () => {
  it("returns text and token counts", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [outputMessage([{ type: "output_text", text: '{"suggestions":[]}' }])],
        usage: { input_tokens: 120, output_tokens: 45 },
      }),
    );

    const result = await callOpenAiJson(ARGS);

    expect(result).toEqual({
      text: '{"suggestions":[]}',
      inputTokens: 120,
      outputTokens: 45,
    });
  });

  it("returns null token counts when usage is missing", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [outputMessage([{ type: "output_text", text: "{}" }])],
      }),
    );

    const result = await callOpenAiJson(ARGS);

    expect(result.inputTokens).toBeNull();
    expect(result.outputTokens).toBeNull();
  });

  it("concatenates several output_text parts", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [
          outputMessage([
            { type: "output_text", text: '{"a":' },
            { type: "output_text", text: "1}" },
          ]),
        ],
      }),
    );

    const result = await callOpenAiJson(ARGS);

    expect(result.text).toBe('{"a":1}');
  });
});

describe("aiSuggestionsEnabled", () => {
  it("is true with a key and false without one", () => {
    mockEnv.OPENAI_API_KEY = "test-api-key";
    expect(aiSuggestionsEnabled()).toBe(true);

    mockEnv.OPENAI_API_KEY = undefined;
    expect(aiSuggestionsEnabled()).toBe(false);
  });
});

describe("callOpenAiJson without a key", () => {
  it("throws before calling fetch", async () => {
    mockEnv.OPENAI_API_KEY = undefined;

    await expect(callOpenAiJson(ARGS)).rejects.toThrow("OPENAI_API_KEY is not set");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("callOpenAiJson network failures", () => {
  it("maps a TimeoutError rejection to timeout", async () => {
    fetchMock.mockRejectedValue(namedError("TimeoutError", "timed out"));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err).toBeInstanceOf(OpenAiError);
    expect(err.reason).toBe("timeout");
  });

  it("maps an AbortError rejection to timeout", async () => {
    fetchMock.mockRejectedValue(namedError("AbortError", "aborted"));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("timeout");
  });

  it("maps a network TypeError to http without a status", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("http");
    expect(err.status).toBeUndefined();
  });
});

describe("callOpenAiJson http errors", () => {
  it.each([401, 429, 500])("maps status %i to http with that status", async (status) => {
    fetchMock.mockResolvedValue(new Response("nope", { status }));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("http");
    expect(err.status).toBe(status);
    expect(err.message).toBe(`OpenAI request failed: ${status}`);
  });

  it("cuts a long body to 300 characters in detail", async () => {
    fetchMock.mockResolvedValue(new Response("x".repeat(1000), { status: 500 }));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.detail).toBe("x".repeat(300));
  });

  it("keeps the request body and key out of the message and the stringified error", async () => {
    fetchMock.mockResolvedValue(new Response("upstream error", { status: 401 }));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.message).not.toContain("test-api-key");
    expect(err.message).not.toContain("SYSTEM_MARKER");
    expect(err.message).not.toContain("USER_MARKER");
    const serialized = JSON.stringify(err);
    expect(serialized).not.toContain("test-api-key");
    expect(serialized).not.toContain("SYSTEM_MARKER");
  });
});

describe("callOpenAiJson response status", () => {
  it("maps status incomplete with max_output_tokens to incomplete", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("incomplete");
    expect(err.detail).toBe("max_output_tokens");
  });

  it("maps status incomplete with content_filter to incomplete", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
        output: [outputMessage([{ type: "output_text", text: '{"partial":' }])],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("incomplete");
    expect(err.detail).toBe("content_filter");
  });

  it("maps status failed to http", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "failed",
        error: { message: "model overloaded" },
        output: [],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("http");
    expect(err.detail).toBe("model overloaded");
  });
});

describe("callOpenAiJson refusal and empty output", () => {
  it("maps a refusal part to refusal", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [outputMessage([{ type: "refusal", refusal: "I can't help with that" }])],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("refusal");
    expect(err.detail).toBe("I can't help with that");
  });

  it("maps a refusal part to refusal even when an output_text part is present", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [
          outputMessage([
            { type: "output_text", text: '{"suggestions":[]}' },
            { type: "refusal", refusal: "no" },
          ]),
        ],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("refusal");
  });

  it("maps no message output to empty", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ status: "completed", output: [{ type: "reasoning", summary: [] }] }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("empty");
  });

  it("maps empty text to empty", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [outputMessage([{ type: "output_text", text: "" }])],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("empty");
  });

  it("maps whitespace only text to empty", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: "completed",
        output: [outputMessage([{ type: "output_text", text: "   \n  " }])],
      }),
    );

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("empty");
  });

  it("maps a non JSON 200 body to empty", async () => {
    fetchMock.mockResolvedValue(new Response("<html>gateway</html>", { status: 200 }));

    const err = await captureError(callOpenAiJson(ARGS));

    expect(err.reason).toBe("empty");
  });
});
