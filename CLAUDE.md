@AGENTS.md

# Conventions

Details and the full folder map: `docs/architecture.md`. Read it before moving or adding files.

- Layers: `src/app` (routes only) -> `src/features/<name>` -> `src/shared`. Imports point down. ESLint fails `shared/` importing `features/` or `app/`, and `features/` importing `app/`.
- A `page.tsx` only renders a feature screen (`@/features/<x>/<XPage>`). Do not put screen code in `app/`.
- Inside a feature: screens at the root, then `components/`, `hooks/`, `lib/`. CSS modules sit next to their component. Tests go in `tests/unit/<feature>/`.
- Use the `@/` alias across folders. No `index.ts` barrels and no re-export shims: change the importers instead.
- Cross-feature imports exist today (cycles included, see Known debt in the architecture doc). Import by file, do not add new ones without a reason, and never add a barrel to hide them.
- Anything the backend returns (`Block`, `WorkspaceDoc`, ...) is typed in `shared/api/types.ts`; the API client is `shared/api/api.ts`.
- After moving or renaming a file, run `pnpm typecheck && pnpm lint && pnpm test && pnpm build`. `pnpm build` is not optional: CSS `composes` paths and asset imports are invisible to `tsc` and the unit tests. If `next build` exits on the Next upgrade nudge, rerun it and never run the `next upgrade` it prints.
- e2e: compare the failing set against a main baseline (about half fail on main). Do not commit the snapshot files Playwright writes for specs that have none. Setup notes are in the architecture doc.
- Refactors move code; they do not change behavior, copy, URLs or dependencies.
