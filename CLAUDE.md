# CLAUDE.md

Bid11Pro (repo: cricket-auction-interface) is a live cricket player-auction app.

Stack: Next.js 16 App Router (all pages are client components), React 19, Tailwind 4, Convex 1.51 backend
(`convex/*.ts`), Clerk auth, Cloudinary images, Vitest + convex-test.

## Commands

```bash
npm install          # install dependencies
npx convex dev       # run/push Convex functions to the dev deployment (keep running)
npm run dev          # Next.js dev server
npm test             # vitest run (unit + convex-test)
npm run lint         # eslint
npx tsc --noEmit     # typecheck
```

## Architecture rules

- **The server enforces every rule.** Business rules live in `convex/*.ts`. UI checks are a convenience
  only; never rely on them.
- **Hot/cold split on the auction page.**
  - `auctions:getLiveAuction` is the hot query. It re-runs on every bid and must stay small.
  - `auctions:getAuctionRoster` is the cold query. It re-runs once per player.
  - Never make the hot query read the `players`/`teams` tables broadly. Never make the cold query read the
    `auctionRooms` document.
  - Handlers live in phase modules (`convex/auctionLiveQueries.ts` hot, `convex/auctionRosterQueries.ts` cold,
    `auctionControl`, `auctionBidding`, `auctionSales`, `auctionRounds`); `convex/auctions.ts` only registers them,
    so every path stays `auctions:<name>`. Never register an auction function anywhere else
    (`convex/auctionsModule.test.ts`).
- **Tournament access is per tournament.** Tournament-scoped mutations and admin queries call
  `requireTournamentRole(ctx, tournamentId, RUN_AUCTION | OWNER_ONLY | REVIEW_REGISTRATIONS)` (`convex/auth.ts`), after loading
  the doc that names the tournament and before any other validation. Staff roles are `owner`, `auctioneer` and
  `registrar` (registration admin: reviews registrations only; use `runsAuction` in `convex/policy.ts`, never
  "has any role", for console access). Staff are invited by email (`staff:add`) and need no account: the
  invite is claimed by `auth:ensureUser` on sign-in. `users.role "admin"` is the platform
  super-admin and passes every check; `requireAdmin` is only for global functions (`setUserRole`,
  `setUserIntent`, `setUserActive`, `listUsers`, `listAuditLogs`, and `tournamentPeople`,
  the super-admin People directory). A new public mutation must
  be added to the table in `convex/organiserIsolation.test.ts`.
- **Account-level rules live in `convex/policy.ts`.** What someone may do because of how they signed up
  (`users.accountType`: organiser, team owner, viewer) is a function there (`canCreateTournament`,
  `canRequestTeam`, `canUploadTournamentLogo`, `canUploadToFolder`). Call it; never compare
  `accountType` inline. A deactivated user (`deactivatedAt`) is refused by `requireUser` / `getCurrentUser`.
- **Shared viewer queries stay identity-free.** Do not read `ctx.auth` in a query every viewer shares
  unless it is necessary. Reading identity per viewer stops Convex from sharing one cached result across
  all viewers. Put private data in separate admin-only queries instead.
- **Status changes resync counts.** Any mutation that changes a player's `auctionStatus` must call
  `syncTournamentAuctionCounts` (`convex/auctionCounts.ts`).
- **Money invariants.** Any mutation that moves money must keep, for every team:
  - `purseRemaining + purseSpent == (purse ?? basePurse) + purseAdjustment` (`purse` is a couple
    tournament's own team purse; absent adjustment = 0; see
    `teamPurseTotal` in `convex/bidRules.ts`; only `admin:adjustTeamPurse` changes the adjustment)
  - `purseSpent == sum(soldPrice of the team's players)`

  It must also call `logAdminAction` (`convex/auth.ts`).
- **Error shape.** In auction mutations, expected rule failures return `{ success: false, reason }`. Only
  not-found cases throw. Everything else throws `ConvexError("message for the user")`, never `Error`: production
  redacts a plain `Error` to "Server Error". Clients show errors with `getErrorMessage` (`lib/utils.ts`).
- **Expected state on console actions.** Bid, sell, final-unsold, revert, re-bid and owner raises take
  `expectedPlayerId` / `expectedCurrentBid` (`staleStateReason` in `convex/bidCore.ts`). Clients must always send
  what they showed; a new console action needs the same guard.
- **Whole rupees.** Every amount is a whole number of rupees (`isWholeRupees`, `convex/bidRules.ts`); Razorpay
  amounts are paise.
- **Destructive actions** (restart, delete, restore) refuse while live, need the typed tournament name, and call
  `takeSnapshot` (`convex/snapshots.ts`) first.

## Testing rules

- Every change to `convex/` needs a convex-test case in `convex/*.test.ts`. Follow the fixtures in
  `convex/auctions.test.ts` (the `setup()` seeder, `ADMIN_IDENTITY`, and the `import.meta.glob` modules
  pattern).
- Write the failing test first, run it red, then implement.

## Do not touch (unless the task says so)

- `convex/_generated/`
- `harness/`
- The animation timings in `app/(app)/auction/[roomId]/page.tsx`

## Definition of done

- `npm test`, `npm run lint` and `npx tsc --noEmit` are all green.
- No unrelated files changed.
- The PR description includes a short summary of behaviour changes.

## Baseline (2026-10-26)

Branch `chore/claude-setup`, taken from `develop` at `81b4b2d`.

```
npm test
 ✓ lib/groupDraw.test.ts (22 tests)
 ✓ convex/teams.test.ts (5 tests)
 ✓ convex/groupDraws.test.ts (6 tests)
 ✓ convex/auctions.test.ts (13 tests)
 Test Files  4 passed (4)
      Tests  46 passed (46)

npm run lint      -> exit 0, no warnings or errors
npx tsc --noEmit  -> exit 0, no errors
```

Nothing failed.

<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

`node_modules/convex/docs/index.md` lists every page.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->
