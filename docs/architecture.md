# Frontend architecture

Next.js App Router, React, TypeScript strict, pnpm. Plain CSS modules, no UI library. The backend contract is `../documents/immigration/spec.md`.

## Layers

```
src/
  app/        routes only: page.tsx, layout.tsx, route handlers. URLs live here.
  features/   one folder per product feature: its screens, components, hooks, lib, styles.
  shared/     code every feature uses: API client, copy, tracking, theme, generic UI.
  styles/     tokens.css
tests/
  unit/<feature>/   Vitest + Testing Library, one folder per feature (tests/unit/shared for shared/)
  e2e/              Playwright against a mock backend
```

Imports point down only: `app` -> `features` -> `shared`.

| Rule | Enforced by |
|---|---|
| `shared/**` imports nothing from `features/**` or `app/**` | ESLint `no-restricted-imports` in `eslint.config.mjs` |
| `features/**` imports nothing from `app/**` (routes import features, never the reverse) | same |
| Features may import other features, straight at the file: `@/features/<x>/<path>` | not restricted, see Known debt |
| No `index.ts` barrels, no re-export shims | convention (below) |

Use the `@/` alias for anything that crosses a folder. Inside one feature, `./` is fine.

## What is where

| Folder | Holds |
|---|---|
| `shared/api/` | `api.ts` (the typed client for the whole backend), `types.ts` (workspace/block data types the API returns) |
| `shared/copy/` | `copy.ts`, the UI strings (vi and en) used across the app (the tutor workspace has its own in `tutor/workspace/WorkspaceCopy.tsx` and `workspaceLocale.ts`) |
| `shared/lib/` | `track` (events), `theme`, `sideCache`, `photo`, `opening`, `sse` |
| `shared/hooks/` | `useDesktop`, `useTheme`, `useLeaveSession` |
| `shared/ui/` | `Shell`, `Skeleton`, `ThemeToggle`, `LocaleBoundary`, `FeedbackButton`, `ProfileGate`, `FeatureEmailPrompt`, `TeX`, `md` (+ their CSS modules) |
| `features/tutor/` | the chat and the workspace: `components/{chat,rail,sidebar,work}`, `workspace/` (renderer, `blocks/`, `types.ts` with `BlockCtx`, `fixtures/`), `hooks/useWorkspace.ts`, `lib/{parse,frame,workspace-kit}` |
| `features/exams/` | Luyện đề and sheets: `ExamsPage`, `ExamPage`, `SheetPage`, `ExamSheet`, `Exam.module.css`, `components/`, `lib/exam.ts` |
| `features/packs/` | study packs: `PackPage`, `components/`, `hooks/usePack`, `lib/pack` |
| `features/projects/` | subject projects: `ProjectPage`, `components/`, `hooks/useProject*`, `lib/projectMap` |
| `features/review/` | review cards: `components/ReviewBody`, `hooks/useReview*`, `lib/review` |
| `features/progress/` | progress and the knowledge tree: `ProgressPage`, `ProgressView`, `components/`, `hooks/{useTree,useProgress}`, `lib/{tree,treeLayout,progress,stageResults}` |
| `features/pet/` | the pet: `components/`, `hooks/usePet`, `lib/pet` |
| `features/share/` | shared-link screens: `SharedPage`, `SharedExamPage`, `page.module.css`, `components/ShareButton`, `lib/share` |
| `features/admin/` | admin sections, charts, `lib/admin` (the `/admin` route keeps `page.tsx` and `layout.tsx` in `app/`) |

Layout inside a feature: screens at the root (`XPage.tsx`), then `components/`, `hooks/`, `lib/`. A CSS module sits next to the component that uses it.

## Where does new code go?

**A new route (page).** Add `app/<route>/page.tsx` that only renders a feature screen:

```tsx
import { ExamsPage } from "@/features/exams/ExamsPage";
export default function Page() { return <ExamsPage />; }
```

Dynamic segments (`[id]`) and `layout.tsx` stay in `app/`. The `*Page` screens are `"use client"` components, so the server `page.tsx` only renders them.

**A new feature.** Create `src/features/<name>/` with the screen at the root and `components/`, `hooks/`, `lib/` as needed. Put its tests in `tests/unit/<name>/`. Import `@/shared/...` freely. Import another feature only if you must, by file, and add the edge to Known debt below. Never import from `app/`.

**Something two features need.** If it is generic (no feature knowledge), put it in `shared/`. If it is feature knowledge that another feature needs, that is the hub problem in Known debt: import it from its owner for now.

**A role screen (teacher, parent) later.** Only guest and admin exist today. When a role gets accounts, add a route group `app/(teacher)/...` whose pages render feature screens, and a `features/teacher/` for what is new. Reuse existing features through their files, and keep access checks on the backend (`core/access.py` there), not in screens.

**A style.** Put the CSS module next to the component. If a second feature needs it, move it to `shared/ui/` rather than importing it across features (`Exam.module.css`, `ReviewBody.module.css` and `share/page.module.css` are imported across features today, see Known debt).

## Conventions

- Moves use `git mv`; imports are updated in place. No re-export shims and no `index.ts` barrels: a barrel makes every import evaluate the whole feature, which with the import cycles below can leave a module `undefined` at init in only some route bundles, and it pulls whole features into client bundles.
- Data shapes that mirror the backend (`Block`, `WorkspaceDoc`, `Workspace`, `CheckResponse`, ...) live in `shared/api/types.ts`. UI-only types (`BlockCtx`, `BlockProps`) stay in `features/tutor/workspace/types.ts`.
- Paths that tools cannot rewrite: relative asset imports that leave `src/` (`Sidebar.tsx` imports `../../../../../assets/logo-mark.png`), CSS `composes: ... from "<relative path>"` (`tutor/components/work/BuildingSkeleton.module.css`), and path strings in tests (`readFileSync("src/...")` in `tokens`, `radius-tokens`, `shared/md`). After moving a file, search for its name in `*.css` and in `tests/`, then run `pnpm build`: type checking and unit tests do not see CSS `composes` or asset paths.

## Checks

```
pnpm typecheck && pnpm lint && pnpm test && pnpm build
pnpm test:e2e
```

`pnpm build` has caught things `tsc` and the unit tests missed, so run it on every structural change. If `next build` exits on the Next upgrade nudge, run it again; never run the `next upgrade` command it prints.

e2e notes:

- Run the mock backend with `MOCK=true ALLOWED_ORIGINS=http://localhost:3000` and raise every `*_PER_IP_HOUR` limit (guest creation is capped at 30/IP/hour by default), on a database migrated to head.
- Build the frontend with `NEXT_PUBLIC_FIXTURES=1` and `BACKEND_URL` set: both are baked in at build time.
- About half of the specs fail on main: most are `workspace-visual` snapshot comparisons against darwin snapshots. Compare the failing set with a main baseline instead of chasing it, and do not commit the snapshots Playwright writes for specs that have none.
- `tests/unit/vendor.test.ts` reads the simulator prompt from the sibling backend checkout (`../backend/app/prompts/simulator/system.md`). It skips when `../backend` is absent (CI) and fails when the checkout exists but the file does not.

## Known debt

**Cross-feature imports.** Features import each other today, edge for edge as before the move. The ESLint rules above do not forbid it, because forbidding it would mean changing code, not moving it. The edges (A -> B means A imports B):

```
exams    -> packs (SubjectChooser), progress (progress), review (ReviewBody.module.css),
            share (page.module.css, share), tutor (Sidebar, useSidebar, useCopy)
packs    -> progress (progress)
pet      -> tutor (ChatView, OfferChips, OptChips, RestateChips, useWorkspace)
progress -> tutor (Sidebar, useSidebar, useCopy, PhaseSwitch)
projects -> exams (ExamRowLink, Exam.module.css), packs (NodePanel, PackList, PackSheet, PackUpload, pack),
            progress (KnowledgeTree, progress, tree), review (review), tutor (Sidebar, useSidebar, Composer)
review   -> exams (ExamCard, exam), pet (PetAnchor), tutor (useCopy, BlockCtx, renderBlock)
tutor    -> packs (PackUpload), pet (Pet, PetAnchor), progress (ProgressCard, progress, stageResults),
            projects (useProjects), review (ReviewBody, useReviewCounts), share (ShareButton)
admin, share: import no other feature
```

Cycles: `exams <-> review`, `pet <-> tutor`, `progress <-> tutor`, `projects <-> tutor`, `review <-> tutor`. `exams`, `packs`, `pet`, `progress`, `projects`, `review` and `tutor` form one strongly connected group. `admin` and `share` are leaves.

The cause is a hub: `tutor` owns pieces that every screen uses (`Sidebar` and `useSidebar`, `useCopy`, `renderBlock` and `BlockCtx`, `Composer` and the chips), and `Sidebar` itself imports `projects`. The follow-up that would remove the cycles is to extract that hub (the sidebar, the workspace copy hook and the block renderer with its types) out of `tutor`, and to invert `Sidebar -> projects` so the page passes the project list in. That changes code, so it is not part of the restructure. Until then do not add barrels, and do not add new edges without a reason.

**Styles imported across features:** `Exam.module.css` (by `projects`), `ReviewBody.module.css` (by `exams`), `share/page.module.css` (by `exams`' `SheetPage`).

**Big files.** `features/tutor/hooks/useWorkspace.ts` is about 1500 lines. `app/page.tsx` (the chat home, about 400 lines) is a route that holds a screen: it should become `features/tutor/TutorHome.tsx` with a thin `page.tsx`. Both only moved in the restructure; splitting them changes code.
