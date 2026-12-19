export class AccountingError extends Error {
  constructor(readonly status: 400 | 409 | 422 | 429 | 502 | 503, readonly code: string, message: string) {
    super(message);
    this.name = "AccountingError";
  }
}