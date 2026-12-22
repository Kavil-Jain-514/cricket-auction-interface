// convex/functionDefs.ts - A Convex function's definition, typed, without
// registering it (AUDIT 2026-12 F-14).
//
// convex/auctions.ts registers handlers defined in its phase modules
// (auctionBidding.ts and the rest): `export const placeBid =
// mutation(bidding.placeBid)`. Defining them with mutation() there would
// register each twice, under a second path. These helpers only give the
// handler the same contextual types mutation() and query() would.
import type { ObjectType, PropertyValidators } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";

export function mutationDef<Args extends PropertyValidators, Output>(definition: {
  args: Args;
  handler: (ctx: MutationCtx, args: ObjectType<Args>) => Output;
}) {
  return definition;
}

export function queryDef<Args extends PropertyValidators, Output>(definition: {
  args: Args;
  handler: (ctx: QueryCtx, args: ObjectType<Args>) => Output;
}) {
  return definition;
}
