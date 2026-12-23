import { z } from "zod";
import type { NewLeafConfig } from "../config.js";
import { NewLeafError } from "../errors.js";

export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmProposeInput {
  system: string;
  messages: LlmMessage[];
  maxOutputTokens: number;
}

export interface LlmProposeOutput {
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
}

export interface LlmProvider {
  name: string;
  propose(input: LlmProposeInput): Promise<LlmProposeOutput>;
}

const AnthropicResponseSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
    })
    .optional(),
});

const OpenAIResponseSchema = z.object({
  choices: z.array(
    z.object({
      message: z.object({ content: z.string().nullable().optional() }),
    }),
  ),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
    })
    .optional(),
});

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2,
): Promise<Response> {
  let lastRes: Response | undefined;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const res = await fetch(url, init);
    if (res.ok || (res.status !== 429 && res.status !== 503 && res.status !== 529)) {
      return res;
    }
    lastRes = res;
    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  return lastRes as Response;
}

export class AnthropicProvider implements LlmProvider {
  public readonly name = "anthropic";
  private readonly model: string;
  private readonly apiKeyEnv: string;

  constructor(options: { model: string; apiKeyEnv?: string }) {
    this.model = options.model;
    this.apiKeyEnv = options.apiKeyEnv ?? "ANTHROPIC_API_KEY";
  }

  public async propose(input: LlmProposeInput): Promise<LlmProposeOutput> {
    const apiKey = process.env[this.apiKeyEnv];
    if (!apiKey) {
      throw new NewLeafError({
        code: "E_CONFIG_INVALID",
        message: `Missing API key in environment variable ${this.apiKeyEnv}`,
        likelyCause: "LLM repair is enabled without setting the provider API key.",
        nextStep: `Export ${this.apiKeyEnv} or disable repair in newleaf.config.json.`,
      });
    }

    const res = await fetchWithRetry("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: input.maxOutputTokens,
        system: input.system,
        messages: input.messages,
      }),
    });

    if (!res.ok) {
      const errBody = (await res.text().catch(() => "")).slice(0, 300);
      throw new NewLeafError({
        code: "E_COMMAND_FAILED",
        message: `Anthropic API returned HTTP ${String(res.status)}${errBody ? `: ${errBody}` : ""}`,
        likelyCause: "Invalid API key, model name, or rate limit.",
        nextStep: "Check your Anthropic credentials and model configuration.",
      });
    }

    const parsed = AnthropicResponseSchema.parse(await res.json());
    const text = parsed.content.map((c) => c.text ?? "").join("");
    return {
      text,
      usage: {
        inputTokens: parsed.usage?.input_tokens ?? 0,
        outputTokens: parsed.usage?.output_tokens ?? 0,
      },
    };
  }
}

export class OpenAICompatibleProvider implements LlmProvider {
  public readonly name: string;
  private readonly model: string;
  private readonly apiKeyEnv: string;
  private readonly baseUrl: string;

  constructor(options: { name?: string; model: string; apiKeyEnv?: string; baseUrl?: string }) {
    this.name = options.name ?? "openai";
    this.model = options.model;
    this.apiKeyEnv = options.apiKeyEnv ?? "OPENAI_API_KEY";
    this.baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
  }

  public async propose(input: LlmProposeInput): Promise<LlmProposeOutput> {
    const apiKey = process.env[this.apiKeyEnv] ?? "";
    if (!apiKey && this.baseUrl.includes("api.openai.com")) {
      throw new NewLeafError({
        code: "E_CONFIG_INVALID",
        message: `Missing API key in environment variable ${this.apiKeyEnv}`,
        likelyCause: "LLM repair is enabled without setting the provider API key.",
        nextStep: `Export ${this.apiKeyEnv} or configure a local baseUrl.`,
      });
    }

    const res = await fetchWithRetry(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: input.maxOutputTokens,
        messages: [{ role: "system", content: input.system }, ...input.messages],
      }),
    });

    if (!res.ok) {
      const errBody = (await res.text().catch(() => "")).slice(0, 300);
      throw new NewLeafError({
        code: "E_COMMAND_FAILED",
        message: `OpenAI-compatible API returned HTTP ${String(res.status)}${errBody ? `: ${errBody}` : ""}`,
        likelyCause: "Invalid endpoint, credentials, or model.",
        nextStep: "Check your LLM provider settings in newleaf.config.json.",
      });
    }

    const parsed = OpenAIResponseSchema.parse(await res.json());
    const text = parsed.choices[0]?.message.content ?? "";
    return {
      text,
      usage: {
        inputTokens: parsed.usage?.prompt_tokens ?? 0,
        outputTokens: parsed.usage?.completion_tokens ?? 0,
      },
    };
  }
}

export class FakeLlmProvider implements LlmProvider {
  public readonly name = "fake";
  private readonly responses: string[];
  private callIndex = 0;

  constructor(responses: string[]) {
    this.responses = responses;
  }

  public propose(_input: LlmProposeInput): Promise<LlmProposeOutput> {
    const text = this.responses[this.callIndex] ?? "";
    this.callIndex += 1;
    return Promise.resolve({
      text,
      usage: { inputTokens: 100, outputTokens: 50 },
    });
  }
}

const GeminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(z.object({ text: z.string().optional() })).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().optional(),
      candidatesTokenCount: z.number().optional(),
    })
    .optional(),
});

export class GeminiProvider implements LlmProvider {
  public readonly name = "gemini";
  private readonly model: string;
  private readonly apiKeyEnv: string;
  private readonly baseUrl?: string;

  constructor(options: { model: string; apiKeyEnv?: string; baseUrl?: string }) {
    this.model = options.model;
    this.apiKeyEnv = options.apiKeyEnv ?? "GEMINI_API_KEY";
    if (options.baseUrl !== undefined) this.baseUrl = options.baseUrl;
  }

  public async propose(input: LlmProposeInput): Promise<LlmProposeOutput> {
    const apiKey = process.env[this.apiKeyEnv] ?? "";
    if (!apiKey) {
      throw new NewLeafError({
        code: "E_CONFIG_INVALID",
        message: `Missing API key in environment variable ${this.apiKeyEnv}`,
        likelyCause: "Gemini provider is enabled without setting GEMINI_API_KEY or GOOGLE_API_KEY.",
        nextStep: `Export ${this.apiKeyEnv} or configure another provider in newleaf.config.json.`,
      });
    }

    const defaultEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const endpoint = this.baseUrl
      ? `${this.baseUrl.replace(/\/$/, "")}/models/${this.model}:generateContent`
      : defaultEndpoint;

    const res = await fetchWithRetry(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.system }] },
        contents: input.messages.map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        })),
        generationConfig: {
          maxOutputTokens: input.maxOutputTokens,
        },
      }),
    });

    if (!res.ok) {
      const errBody = (await res.text().catch(() => "")).slice(0, 300);
      throw new NewLeafError({
        code: "E_COMMAND_FAILED",
        message: `Gemini API returned HTTP ${String(res.status)}${errBody ? `: ${errBody}` : ""}`,
        likelyCause: "Invalid API key, model name, or quota limit.",
        nextStep:
          "Use a Google AI Studio key (AIza...) or Vertex AI Express key (AQ...), or check GEMINI_API_KEY.",
      });
    }

    const parsed = GeminiResponseSchema.parse(await res.json());
    const parts = parsed.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => p.text ?? "").join("");
    return {
      text,
      usage: {
        inputTokens: parsed.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: parsed.usageMetadata?.candidatesTokenCount ?? 0,
      },
    };
  }
}

const PROVIDER_DEFAULT_BASE_URLS = {
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
} as const;

export function createLlmProvider(config: NewLeafConfig): LlmProvider {
  if (config.llm) {
    if (config.llm.provider === "anthropic") {
      return new AnthropicProvider({
        model: config.llm.model,
        apiKeyEnv: config.llm.apiKeyEnv,
      });
    }
    if (config.llm.provider === "gemini") {
      return new GeminiProvider({
        model: config.llm.model,
        apiKeyEnv: config.llm.apiKeyEnv,
        ...(config.llm.baseUrl !== undefined ? { baseUrl: config.llm.baseUrl } : {}),
      });
    }
    const defaultBaseUrl = (PROVIDER_DEFAULT_BASE_URLS as Record<string, string>)[
      config.llm.provider
    ];
    const baseUrl = config.llm.baseUrl ?? defaultBaseUrl;
    return new OpenAICompatibleProvider({
      name: config.llm.provider,
      model: config.llm.model,
      apiKeyEnv: config.llm.apiKeyEnv,
      ...(baseUrl !== undefined ? { baseUrl } : {}),
    });
  }

  if (process.env.ANTHROPIC_API_KEY) {
    return new AnthropicProvider({
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514",
      apiKeyEnv: "ANTHROPIC_API_KEY",
    });
  }

  if (process.env.OPENAI_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "openai",
      model: process.env.OPENAI_MODEL || "gpt-4o",
      apiKeyEnv: "OPENAI_API_KEY",
    });
  }

  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
    return new GeminiProvider({
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      apiKeyEnv: process.env.GEMINI_API_KEY ? "GEMINI_API_KEY" : "GOOGLE_API_KEY",
    });
  }

  if (process.env.OPENROUTER_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "openrouter",
      model: process.env.OPENROUTER_MODEL || "anthropic/claude-sonnet-4",
      apiKeyEnv: "OPENROUTER_API_KEY",
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.openrouter,
    });
  }

  if (process.env.GROQ_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "groq",
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
      apiKeyEnv: "GROQ_API_KEY",
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.groq,
    });
  }

  throw new NewLeafError({
    code: "E_CONFIG_INVALID",
    message: "No LLM provider configured for module porting.",
    likelyCause:
      "Neither newleaf.config.json (llm section) nor ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY / OPENROUTER_API_KEY / GROQ_API_KEY is set.",
    nextStep:
      "Set ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, or GROQ_API_KEY, or add an llm section in newleaf.config.json.",
  });
}
