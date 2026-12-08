# Sports Parlay Lab completion checklist

- [x] Base the change on the Railway deployment branch, which includes the Q1 refresh fix in `679d169`.
- [x] Add all-upcoming, one-game, two-game and multiple-game selection to the Sports Board. Enforce the same selection when saving.
- [x] Keep NFL matchups in a verified season and week. Offer Monday, Thursday and Sunday filters.
- [x] Offer Eastern game dates for NBA and MLB and verified UFC card dates for MMA. Exclude started, completed, canceled and postponed events.
- [x] Retain platform restrictions, 4–8 pick sizes where supported, and batch player and matchup uniqueness. Preserve the separate NFL first-quarter workflow.
- [x] Explain stale snapshots, missing player names, unmatched NBA rosters and unavailable markets using cached evidence. Keep archive lines ineligible.
- [x] Cover paper generation, saving, grading and history for all 12 sport and platform combinations with isolated fixtures. Exercise persistence and demo separation in the browser suite.
- [x] Validate manifest and icon sizes. Cover service-worker navigation and its offline message without caching odds or authenticated responses.
- [x] Verify the [full GitHub Actions run](https://github.com/rkeegan92-aznpmpn/sports-parlay-lab/actions/runs/48159343841), including browser fixtures. Local verification also passed 333 app tests, the root smoke test, type checking, the production build and all browser workflows.
- [x] Verify Railway deployment `fdeae72b58b0f356cf686608edb2d3f54983d9d5`. HTTPS served the standalone manifest, all three expected icon sizes and the worker. An Android-size browser verified worker control, the offline message and recovery. Read-only checks across all 12 sport and book combinations withheld stale or missing odds, retained all 13 listed paper tickets and preserved the $870 available bankroll. Zero paid odds API credits were used.
- [ ] Confirm installation and standalone launch on a physical Android device.

Run `npm test`, `npm run typecheck`, `npm run build`, and `npm run test:e2e`. Browser tests require Python Playwright and Chromium. Use isolated fixtures or read-only cache endpoints. Confirmed provider refreshes are outside this verification.
