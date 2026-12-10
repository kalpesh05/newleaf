export type LogLevel = "silent" | "error" | "warn" | "info" | "debug";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

const SECRET_PATTERNS: RegExp[] = [
  /(?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*["']?([^\s"']+)["']?/gi,
  /\b(sk-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{20,}|npm_[a-zA-Z0-9]{20,})\b/g,
];

export function redactSecrets(input: string): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (match, group: string | undefined) => {
      if (group && match !== group) {
        return match.replace(group, "[REDACTED]");
      }
      return "[REDACTED]";
    });
  }
  return output;
}

export interface LogEntry {
  level: Exclude<LogLevel, "silent">;
  message: string;
  timestamp: string;
  meta?: Record<string, unknown>;
}

export interface Logger {
  level: LogLevel;
  error(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}

export interface CreateLoggerOptions {
  level?: LogLevel;
  sink?: (entry: LogEntry) => void;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level: LogLevel = options.level ?? "info";
  const sink =
    options.sink ??
    ((entry: LogEntry) => {
      const line = entry.meta
        ? `[${entry.timestamp}] ${entry.level.toUpperCase()} ${entry.message} ${JSON.stringify(entry.meta)}`
        : `[${entry.timestamp}] ${entry.level.toUpperCase()} ${entry.message}`;
      if (entry.level === "error" || entry.level === "warn") {
        process.stderr.write(`${line}\n`);
      } else {
        process.stdout.write(`${line}\n`);
      }
    });

  const emit = (
    entryLevel: Exclude<LogLevel, "silent">,
    message: string,
    meta?: Record<string, unknown>,
  ) => {
    if (LEVEL_PRIORITY[entryLevel] > LEVEL_PRIORITY[level]) {
      return;
    }
    const safeMessage = redactSecrets(message);
    const safeMeta = meta
      ? (JSON.parse(redactSecrets(JSON.stringify(meta))) as Record<string, unknown>)
      : undefined;
    const entry: LogEntry = {
      level: entryLevel,
      message: safeMessage,
      timestamp: new Date().toISOString(),
      ...(safeMeta !== undefined ? { meta: safeMeta } : {}),
    };
    sink(entry);
  };

  return {
    level,
    error: (msg, meta) => {
      emit("error", msg, meta);
    },
    warn: (msg, meta) => {
      emit("warn", msg, meta);
    },
    info: (msg, meta) => {
      emit("info", msg, meta);
    },
    debug: (msg, meta) => {
      emit("debug", msg, meta);
    },
  };
}
