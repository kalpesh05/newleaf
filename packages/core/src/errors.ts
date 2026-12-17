export type NewLeafErrorCode =
  | "E_CONFIG_INVALID"
  | "E_DIRTY_TREE"
  | "E_NO_LOCKFILE"
  | "E_PACK_NOT_FOUND"
  | "E_PACK_INVALID"
  | "E_COMMAND_FAILED"
  | "E_COMMAND_TIMEOUT"
  | "E_PEER_CONFLICT"
  | "E_NOT_IMPLEMENTED";

export interface NewLeafErrorOptions {
  code: NewLeafErrorCode;
  message: string;
  likelyCause?: string;
  nextStep?: string;
  cause?: unknown;
}

export class NewLeafError extends Error {
  public readonly code: NewLeafErrorCode;
  public readonly likelyCause: string | undefined;
  public readonly nextStep: string | undefined;

  constructor(options: NewLeafErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "NewLeafError";
    this.code = options.code;
    this.likelyCause = options.likelyCause;
    this.nextStep = options.nextStep;
  }

  public format(): string {
    const parts = [`[${this.code}] ${this.message}`];
    if (this.likelyCause) {
      parts.push(`Likely cause: ${this.likelyCause}`);
    }
    if (this.nextStep) {
      parts.push(`Try next: ${this.nextStep}`);
    }
    return parts.join("\n");
  }
}
