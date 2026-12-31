export type GrokErrorCode =
  /** The key is missing, malformed or refused. */
  | "auth"
  /** The call was not sent: it could take spending past the limit. */
  | "budget"
  /** The options cannot work, for example a model with no known price. */
  | "config"
  | "timeout"
  | "aborted"
  /** The reply hit `maxOutputTokens` before it was complete. */
  | "truncated"
  /** The reply did not match the schema, even after being asked again. */
  | "invalid_output"
  /** xAI returned an error, or the connection failed. */
  | "failed";

export class GrokError extends Error {
  readonly code: GrokErrorCode;

  constructor(code: GrokErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GrokError";
    this.code = code;
  }
}
