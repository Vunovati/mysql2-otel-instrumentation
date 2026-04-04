# Contributing

Thanks for your interest in contributing to `mysql2-otel-instrumentation`.

## Setup

```bash
pnpm install
pnpm build
```

The `prepare` lifecycle hook regenerates `src/version.ts` from `package.json` on install, so the instrumentation scope name/version always tracks what's actually published.

## Scripts

| Command                 | What it does                                                              |
| ----------------------- | ------------------------------------------------------------------------- |
| `pnpm lint`             | ESLint on `src` and `test`                                                |
| `pnpm lint:fix`         | ESLint with `--fix`                                                       |
| `pnpm format`           | Prettier write                                                            |
| `pnpm format:check`     | Prettier check                                                            |
| `pnpm type-check`       | `tsc --noEmit` across `src` + `test` (strict)                             |
| `pnpm test:unit`        | Unit tests via `node:test` + tsx (~300ms)                                 |
| `pnpm test:coverage`    | Unit tests with 100% line/branch/function thresholds, lcov at `coverage/` |
| `pnpm test:integration` | Integration tests via testcontainers + MySQL 8 (requires Docker, ~25s)    |
| `pnpm build`            | Bundle ESM + CJS + types to `dist/` via tsdown                            |

## Testing

Unit tests hit every line, branch, and function. If you add code, you must add tests — coverage thresholds are enforced in CI and will fail the build below 100%.

Integration tests spin up MySQL 8 via [testcontainers](https://testcontainers.com/), so Docker must be available locally. They exercise the real diagnostic channels end-to-end through an in-process OTLP harness (no external backend required).

## Code style

- **TypeScript strict mode** — no `any`, no non-null assertions (`!`). Use type guards.
- **ESLint** — `@typescript-eslint/no-explicit-any` is enforced as `error`.
- **Prettier** — enforced in CI.
- **No unnecessary abstractions or speculative features.** This library is deliberately small.

## Releasing

Releases are tag-triggered:

```bash
pnpm version patch    # or minor / major — bumps package.json + creates git tag
git push --follow-tags
```

The release workflow (`.github/workflows/release.yml`) runs the full CI pipeline on the tagged commit, then publishes to npm via OIDC trusted publishing with provenance attestations. No `NPM_TOKEN` is used.

The workflow verifies that the git tag matches `package.json` version before publishing.

## Reporting bugs

Use [GitHub Issues](https://github.com/Vunovati/mysql2-otel-instrumentation/issues).

For security vulnerabilities, see [SECURITY.md](./SECURITY.md) — do NOT open a public issue.
