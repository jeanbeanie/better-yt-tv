// server/src/ai/openaiResponses.ts
import { env } from "../config/env.js";

const RESPONSES_URL = "https://api.openai.com/v1/responses";

// cost ceiling, reasoning tokens count against it
const MAX_OUTPUT_TOKENS = 8000;

// low keeps a big grouping prompt fast and cheap
export const OPENAI_REASONING_EFFORT = "low";
// a 1300 channel prompt is slow, lower this after timing real runs
export const OPENAI_TIMEOUT_MS = 120_000;

export type OpenAiFailureReason = "timeout" | "http" | "refusal" | "incomplete" | "empty";

export class OpenAiError extends Error {
  reason: OpenAiFailureReason;
  // http status when there was one
  status?: number;
  // body or error text, for console.error by the caller only
  detail?: string;

  constructor(
    message: string,
    reason: OpenAiFailureReason,
    extra: { status?: number; detail?: string } = {},
  ) {
    super(message);
    this.name = "OpenAiError";
    this.reason = reason;
    this.status = extra.status;
    this.detail = extra.detail;
  }
}

export type OpenAiJsonResult = {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
};

type ResponsesPayload = {
  status?: string;
  error?: { message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string; refusal?: string }>;
  }>;
  usage?: { input_tokens?: unknown; output_tokens?: unknown } | null;
};

export function aiSuggestionsEnabled(): boolean {
  return Boolean(env.OPENAI_API_KEY);
}

export async function callOpenAiJson(args: {
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
}): Promise<OpenAiJsonResult> {
  const key = env.OPENAI_API_KEY;
  if (!key) {
    // callers check aiSuggestionsEnabled first, so this is a programming error
    throw new Error("OPENAI_API_KEY is not set");
  }

  // store: false, the response is not kept on OpenAI's side as app state
  const body = JSON.stringify({
    model: env.OPENAI_MODEL,
    input: [
      { role: "system", content: args.system },
      { role: "user", content: args.user },
    ],
    reasoning: { effort: OPENAI_REASONING_EFFORT },
    store: false,
    max_output_tokens: MAX_OUTPUT_TOKENS,
    text: {
      format: {
        type: "json_schema",
        name: args.schemaName,
        strict: true,
        schema: args.schema,
      },
    },
  });

  let response: Response;
  try {
    response = await fetch(RESPONSES_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body,
      signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
    });
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new OpenAiError("OpenAI request timed out", "timeout");
    }
    throw new OpenAiError("OpenAI request failed", "http");
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new OpenAiError(`OpenAI request failed: ${response.status}`, "http", {
      status: response.status,
      detail: text.slice(0, 300),
    });
  }

  let payload: ResponsesPayload;
  try {
    payload = (await response.json()) as ResponsesPayload;
  } catch {
    throw new OpenAiError("OpenAI response was not JSON", "empty");
  }

  if (payload.status === "failed" || payload.status === "cancelled") {
    throw new OpenAiError(`OpenAI response status: ${payload.status}`, "http", {
      detail: payload.error?.message?.slice(0, 300),
    });
  }

  if (payload.status === "incomplete") {
    throw new OpenAiError("OpenAI response incomplete", "incomplete", {
      detail: payload.incomplete_details?.reason,
    });
  }

  let text = "";
  for (const item of payload.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part.type === "refusal") {
        throw new OpenAiError("OpenAI refused the request", "refusal", {
          detail: part.refusal?.slice(0, 300),
        });
      }
      if (part.type === "output_text") text += part.text ?? "";
    }
  }

  if (text.trim() === "") {
    throw new OpenAiError("OpenAI returned no text", "empty");
  }

  const usage = payload.usage;
  return {
    text,
    inputTokens: typeof usage?.input_tokens === "number" ? usage.input_tokens : null,
    outputTokens: typeof usage?.output_tokens === "number" ? usage.output_tokens : null,
  };
}
