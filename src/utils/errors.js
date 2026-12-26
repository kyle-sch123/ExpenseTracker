/** An error whose message is safe and useful to show to the person who caused it. */
export class UserError extends Error {
  constructor(message, { status = 400, code } = {}) {
    super(message);
    this.name = 'UserError';
    this.status = status;
    if (code) this.code = code;
  }
}
