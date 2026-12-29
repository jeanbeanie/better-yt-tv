// server/src/config/env.ts
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// server/src/config/env.ts -> repo root is ../../../
dotenv.config({ path: path.resolve(__dirname, "../../../.env"), quiet: true });

// empty string counts as unset so a blank line in .env turns optional features off
const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

// validate required vars
const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5179),

  DATABASE_URL: z.string().min(1),

  TOKEN_ENCRYPTION_KEY: z.string().min(16),

  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  OAUTH_CALLBACK_URL: z.string().url(),

  YOUTUBE_CACHE_TTL_MINUTES: z.coerce.number().int().positive().default(240),
  YOUTUBE_LIVE_CACHE_TTL_MINUTES: z.coerce.number().int().positive().default(3),

  CLIENT_ORIGIN: z.string().url().default("http://localhost:5173"),

  // AI list suggestions, feature is off without a key
  OPENAI_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  OPENAI_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).default("gpt-6-luna")),
});

const parsedEnv = EnvSchema.parse(process.env);
const isSecureContext = new URL(parsedEnv.OAUTH_CALLBACK_URL).protocol === "https:";

// export typed env obj
export const env = {
  ...parsedEnv,
  isSecureContext,
  // SameSite=None is required for cookies to survive cross-site fetch() calls
  // (e.g. client and API on different subdomains) but browsers reject
  // SameSite=None without Secure, so this only flips once isSecureContext does
  cookieSameSite: isSecureContext ? ("none" as const) : ("lax" as const),
};
