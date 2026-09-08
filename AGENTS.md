# AGENTS.md

## AI Maintenance Mode

Start with the user-facing feature, then read only its relevant implementation. Architecture, commands and deployment context live in [PROJECT_INDEX](docs/ai/PROJECT_INDEX.md); feature entrypoints and business constraints live in [FEATURE_INDEX](docs/ai/FEATURE_INDEX.md). Do not duplicate those inventories here.

Before every Codex task in this repository:

1. Read `docs/ai/PROJECT_INDEX.md` and `docs/ai/FEATURE_INDEX.md` first.
2. Identify the matching feature unit in `FEATURE_INDEX.md` before reading implementation files.
3. Read P0 files first. Prefer staying within P0 unless the task clearly requires more context.
4. When reading P1 or P2 files, state the reason briefly before doing so.
5. Do not default to whole-project search. Use targeted CodeGraph queries for structural questions and targeted `rg` only for literal text.
6. If an index conflicts with code, trust the code, complete the task, and correct the index.
7. After any business-code change, update `docs/ai/FEATURE_INDEX.md`.
8. After any change, append an entry to `docs/ai/CHANGELOG_AI.md`.
9. Do not do unrelated refactors.
10. Do not upgrade dependencies unless the user explicitly asks.
11. Run the smallest necessary verification for the touched area.
12. For a whole-business audit, traverse feature units explicitly and report coverage and unverified risks. Keep intended invariants distinct from known implementation defects; see [BUSINESS_AUDIT](docs/ai/BUSINESS_AUDIT.md).

Do not read these directories unless the user explicitly asks and gives a specific reason:

- `node_modules`
- `dist`
- `build`
- `.next`
- `coverage`
- `.git`
- large logs or generated files

## Shell And Tools

- Local shell commands should use `rtk` as described in `C:\Users\link\.codex\RTK.md`.
- Use CodeGraph for structural questions: symbols, call chains, definitions, and impact.
- If CodeGraph is unavailable, state that once and use targeted file reads and `rtk proxy rg` within the indexed feature files. Tool absence must not block ordinary maintenance.
- Use `rtk proxy` for commands without a dedicated RTK handler; read/write text as UTF-8. If RTK is unavailable, report that and use the equivalent native command.
- Use `rg` for targeted literal searches after the feature unit is identified.
- Prefer precise file reads over broad exploration.

## Git Publishing

- Default all user-requested pushes to the remote `main` branch.
- Do not create, switch to, or push a feature branch unless the user explicitly requests a branch or pull request workflow.
- On this workstation, GitHub HTTPS traffic uses the local SOCKS5 proxy at `127.0.0.1:10808`. Configure repository-local `http.proxy` and `https.proxy` as `socks5://127.0.0.1:10808`, never `http://127.0.0.1:10808`.
- Before diagnosing an HTTPS push as an authentication failure, run `git ls-remote origin HEAD` with the SOCKS5 proxy configured. `gh auth status` and Git Credential Manager may have different token state; an invalid `gh` token alone does not justify asking the user to authenticate again.
- If `git-remote-https.exe` crashes or a push stalls, correct the proxy protocol first, rerun `git ls-remote origin HEAD`, then retry `git push origin main` before changing credentials or using another publishing path.
- When a sandboxed push exits without updating the remote, retry `rtk git push origin main` with sandbox escalation; confirm success by checking `git ls-remote origin refs/heads/main` matches local `HEAD`.

## Gotchas

- Do not commit `data/`, `backups/`, SQLite files, logs, or local build output.
- `src/lib/domain.ts` and `src/lib/domain.js` must stay in sync.
- Point balance is derived from `point_ledger` sums.
- Cross-family queries must filter by `parent_id` at the SQL level.
- Deleting a parent or child should remain archival/soft-delete behavior.
- Production `APP_URL` must match the public browser URL exactly.
- Production `ADMIN_PASSWORD` must not be the default placeholder.
- New database tables or columns may need both migrations and runtime `ensure*` helpers.
- Parent AI settings use draft state; background polling must not overwrite in-progress edits.
