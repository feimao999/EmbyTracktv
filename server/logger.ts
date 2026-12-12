function ts(): string {
  return new Date().toISOString();
}

export const logger = {
  info(scope: string, message: string, meta?: Record<string, unknown>): void {
    const extra = meta ? ` ${JSON.stringify(meta)}` : '';
    console.log(`[${ts()}] [INFO] [${scope}] ${message}${extra}`);
  },
  warn(scope: string, message: string, meta?: Record<string, unknown>): void {
    const extra = meta ? ` ${JSON.stringify(meta)}` : '';
    console.warn(`[${ts()}] [WARN] [${scope}] ${message}${extra}`);
  },
  error(scope: string, message: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errText =
      err instanceof Error ? `${err.message}${err.stack ? `\n${err.stack}` : ''}` : err ? String(err) : '';
    const extra = meta ? ` ${JSON.stringify(meta)}` : '';
    console.error(`[${ts()}] [ERROR] [${scope}] ${message}${extra}${errText ? ` | ${errText}` : ''}`);
  },
};
