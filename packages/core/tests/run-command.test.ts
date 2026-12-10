import { describe, expect, it } from "vitest";
import { NewLeafError, createLogger, runCommand, type LogEntry } from "../src/index.js";

describe("runCommand", () => {
  it("logs command start and completion and returns stdout", async () => {
    const entries: LogEntry[] = [];
    const logger = createLogger({
      level: "debug",
      sink: (entry) => {
        entries.push(entry);
      },
    });

    const result = await runCommand(process.execPath, ["-e", "process.stdout.write('hello')"], {
      cwd: process.cwd(),
      logger,
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("hello");
    expect(result.timedOut).toBe(false);
    expect(entries.length).toBe(2);
    expect(entries[0]?.message).toContain("Running command:");
    expect(entries[1]?.message).toContain("Command finished:");
  });

  it("redacts secrets in logger output", () => {
    const entries: LogEntry[] = [];
    const logger = createLogger({
      level: "info",
      sink: (entry) => {
        entries.push(entry);
      },
    });

    logger.info("Using token=sk-1234567890abcdef123456");
    expect(entries[0]?.message).not.toContain("sk-1234567890abcdef123456");
    expect(entries[0]?.message).toContain("[REDACTED]");
  });

  it("throws E_COMMAND_TIMEOUT when command exceeds timeoutMs", async () => {
    await expect(
      runCommand(process.execPath, ["-e", "setTimeout(() => {}, 2000)"], {
        cwd: process.cwd(),
        timeoutMs: 100,
      }),
    ).rejects.toMatchObject({
      name: "NewLeafError",
      code: "E_COMMAND_TIMEOUT",
    });
  });

  it("throws E_COMMAND_FAILED when throwOnNonZero is true", async () => {
    try {
      await runCommand(process.execPath, ["-e", "process.exit(2)"], {
        cwd: process.cwd(),
        throwOnNonZero: true,
      });
      expect.unreachable("Expected runCommand to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(NewLeafError);
      expect((error as NewLeafError).code).toBe("E_COMMAND_FAILED");
    }
  });
});
