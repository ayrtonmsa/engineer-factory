// Keep malformed final answers distinct from CLI transport, login and hook failures.
export class InvalidReviewJson extends Error {
  constructor(raw) {
    super('The final answer must contain exactly one valid JSON value.')
    this.raw = raw
  }
}
export function parseFinalAnswer(raw) {
  try { return JSON.parse(raw) }
  catch { throw new InvalidReviewJson(raw) }
}
