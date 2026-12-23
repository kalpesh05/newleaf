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

    const res = await fetch("https://api.anthropic.com/v1/messages", {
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
      throw new NewLeafError({
        code: "E_COMMAND_FAILED",
        message: `Anthropic API returned HTTP ${String(res.status)}`,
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

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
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
      throw new NewLeafError({
        code: "E_COMMAND_FAILED",
        message: `OpenAI-compatible API returned HTTP ${String(res.status)}`,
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

const PROVIDER_DEFAULT_BASE_URLS = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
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
      model: "claude-sonnet-4-20250514",
      apiKeyEnv: "ANTHROPIC_API_KEY",
    });
  }

  if (process.env.OPENAI_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "openai",
      model: "gpt-4o",
      apiKeyEnv: "OPENAI_API_KEY",
    });
  }

  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "gemini",
      model: "gemini-2.5-flash",
      apiKeyEnv: process.env.GEMINI_API_KEY ? "GEMINI_API_KEY" : "GOOGLE_API_KEY",
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.gemini,
    });
  }

  if (process.env.OPENROUTER_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "openrouter",
      model: "anthropic/claude-sonnet-4",
      apiKeyEnv: "OPENROUTER_API_KEY",
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.openrouter,
    });
  }

  if (process.env.GROQ_API_KEY) {
    return new OpenAICompatibleProvider({
      name: "groq",
      model: "llama-3.3-70b-versatile",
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
