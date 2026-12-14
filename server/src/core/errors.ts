export enum ErrorCode {
  TENANT_NOT_FOUND = 'TENANT_NOT_FOUND',
  TENANT_CONFIG_INVALID = 'TENANT_CONFIG_INVALID',
  RAG_FAILED = 'RAG_FAILED',
  LLM_FAILED = 'LLM_FAILED',
  TOOL_CONTRACT_INVALID = 'TOOL_CONTRACT_INVALID',
  RATE_LIMIT_EXCEEDED = 'RATE_LIMIT_EXCEEDED',
  INTERNAL_SERVER_ERROR = 'INTERNAL_SERVER_ERROR',
  BAD_REQUEST = 'BAD_REQUEST',
  UNAUTHORIZED = 'UNAUTHORIZED',
  FORBIDDEN = 'FORBIDDEN',
  CONFLICT = 'CONFLICT',
}

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusHttp: number,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AppError'
  }
}
