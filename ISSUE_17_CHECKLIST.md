# Sports Parlay Lab completion checklist

- [x] Base the change on the Railway deployment branch, which includes the Q1 refresh fix in `679d169`.
- [x] Add all-upcoming, one-game, two-game and multiple-game selection to the Sports Board. Enforce the same selection when saving.
- [x] Keep NFL matchups in a verified season and week. Offer Monday, Thursday and Sunday filters.
- [x] Offer Eastern game dates for NBA and MLB and verified UFC card dates for MMA. Exclude started, completed, canceled and postponed events.
- [x] Retain platform restrictions, 4–8 pick sizes where supported, and batch player and matchup uniqueness. Preserve the separate NFL first-quarter workflow.
- [x] Explain stale snapshots, missing player names, unmatched NBA rosters and unavailable markets using cached evidence. Keep archive lines ineligible.
- [x] Cover paper generation, saving, grading and history for all 12 sport and platform combinations with isolated fixtures. Exercise persistence and demo separation in the browser suite.
- [x] Validate manifest and icon sizes. Cover service-worker navigation and its offline message without caching odds or authenticated responses.
- [ ] Verify the full GitHub Actions run for this change, including browser fixtures.
- [ ] Verify the deployed commit and HTTPS manifest, icons and worker on Railway.
- [ ] Confirm installation and standalone launch on a physical Android device.

Run `npm test`, `npm run typecheck`, `npm run build`, and `npm run test:e2e`. Browser tests require Python Playwright and Chromium. Use isolated fixtures or read-only cache endpoints. Confirmed provider refreshes are outside this verification.
