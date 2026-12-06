// Railway can use a dashboard start command instead of the checked-in one.
// Keep hosted odds collection closed even if that command omits the flag.
export function oddsCacheOnly(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  return env.PARLAY_CACHE_ONLY === '1' || Boolean(env.RAILWAY_ENVIRONMENT_ID?.trim());
}
