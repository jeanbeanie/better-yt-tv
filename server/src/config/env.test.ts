// server/src/config/env.test.ts
import { describe, it, expect, vi, afterEach } from "vitest";

// env.ts validates process.env at import, so each case re-imports it fresh
// dynamic import is needed to exercise the module loading boundary
async function loadEnv(overrides: Partial<Record<string, string>> = {}) {
  vi.resetModules();
  const base: Record<string, string | undefined> = {
    DATABASE_URL: "postgres://user:pass@localhost:5432/test",
    TOKEN_ENCRYPTION_KEY: "0123456789abcdef",
    GOOGLE_CLIENT_ID: "test-client-id",
    GOOGLE_CLIENT_SECRET: "test-client-secret",
    OAUTH_CALLBACK_URL: "http://localhost:5179/api/auth/callback",
    // blank so the local .env can't leak a real key in, and blank must mean unset
    OPENAI_API_KEY: "",
    OPENAI_MODEL: "",
  };
  for (const [key, value] of Object.entries({ ...base, ...overrides })) {
    vi.stubEnv(key, value);
  }
  return import("./env.js");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AI env", () => {
  it("leaves the key unset and uses the default model when both are blank", async () => {
    const { env } = await loadEnv();

    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENAI_MODEL).toBe("gpt-6-luna");
  });

  it("treats whitespace only values as unset", async () => {
    const { env } = await loadEnv({ OPENAI_API_KEY: "   ", OPENAI_MODEL: " \t " });

    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENAI_MODEL).toBe("gpt-6-luna");
  });

  it("reads a key and a model override", async () => {
    const { env } = await loadEnv({
      OPENAI_API_KEY: "test-api-key",
      OPENAI_MODEL: "gpt-test-model",
    });

    expect(env.OPENAI_API_KEY).toBe("test-api-key");
    expect(env.OPENAI_MODEL).toBe("gpt-test-model");
  });
});
