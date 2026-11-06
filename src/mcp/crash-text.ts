/** Playwright starts each of its messages with the API call that failed. */
const PLAYWRIGHT_MESSAGE = /^(?:page|frame|locator|browser|browserType|browserContext|elementHandle|jsHandle|route|request|response|keyboard|mouse)\.[a-zA-Z]+: /;

/** A raw TypeError or RangeError comes from a reader that met a shape it does not expect, and the worker sends only its text across the thread. */
export function withCrashFix(error: Error): string {
  if (error.message.includes('Fix:')) return error.message;
  if (PLAYWRIGHT_MESSAGE.test(error.message)) {
    return `${error.message.split('\n')[0].replace(/\.$/, '')}. Fix: call capture again with the same input. If capture ends in this same error, report the message as a Blueprint bug.`;
  }
  if (!(error instanceof TypeError || error instanceof RangeError)) return error.message;
  return `${error.message}. Fix: call the validate tool, correct each error that it reports, and call this tool again. If validate ends in this same error, report the message as a Blueprint bug.`;
}
