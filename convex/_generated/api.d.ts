/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as auctionBidding from "../auctionBidding.js";
import type * as auctionControl from "../auctionControl.js";
import type * as auctionCounts from "../auctionCounts.js";
import type * as auctionLifecycle from "../auctionLifecycle.js";
import type * as auctionLiveQueries from "../auctionLiveQueries.js";
import type * as auctionRosterQueries from "../auctionRosterQueries.js";
import type * as auctionRounds from "../auctionRounds.js";
import type * as auctionSales from "../auctionSales.js";
import type * as auctions from "../auctions.js";
import type * as auth from "../auth.js";
import type * as batch from "../batch.js";
import type * as bidCore from "../bidCore.js";
import type * as bidRules from "../bidRules.js";
import type * as cloudinarySignature from "../cloudinarySignature.js";
import type * as coupleEntries from "../coupleEntries.js";
import type * as coupleRows from "../coupleRows.js";
import type * as crons from "../crons.js";
import type * as emails from "../emails.js";
import type * as fileCleanup from "../fileCleanup.js";
import type * as functionDefs from "../functionDefs.js";
import type * as groupDraws from "../groupDraws.js";
import type * as http from "../http.js";
import type * as idempotency from "../idempotency.js";
import type * as linkNames from "../linkNames.js";
import type * as members from "../members.js";
import type * as money from "../money.js";
import type * as notifications from "../notifications.js";
import type * as ops from "../ops.js";
import type * as payments from "../payments.js";
import type * as planTiers from "../planTiers.js";
import type * as plans from "../plans.js";
import type * as players from "../players.js";
import type * as policy from "../policy.js";
import type * as presentation from "../presentation.js";
import type * as projections from "../projections.js";
import type * as rateLimit from "../rateLimit.js";
import type * as razorpaySignature from "../razorpaySignature.js";
import type * as registrationForm from "../registrationForm.js";
import type * as registrationForms from "../registrationForms.js";
import type * as registrationPayment from "../registrationPayment.js";
import type * as registrations from "../registrations.js";
import type * as results from "../results.js";
import type * as rounds from "../rounds.js";
import type * as ruleValidators from "../ruleValidators.js";
import type * as shardedRateLimit from "../shardedRateLimit.js";
import type * as snapshotRows from "../snapshotRows.js";
import type * as snapshots from "../snapshots.js";
import type * as squadRules from "../squadRules.js";
import type * as staff from "../staff.js";
import type * as staffRoles from "../staffRoles.js";
import type * as teamRequests from "../teamRequests.js";
import type * as teams from "../teams.js";
import type * as tournamentLinks from "../tournamentLinks.js";
import type * as tournaments from "../tournaments.js";
import type * as uploads from "../uploads.js";
import type * as validation from "../validation.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  auctionBidding: typeof auctionBidding;
  auctionControl: typeof auctionControl;
  auctionCounts: typeof auctionCounts;
  auctionLifecycle: typeof auctionLifecycle;
  auctionLiveQueries: typeof auctionLiveQueries;
  auctionRosterQueries: typeof auctionRosterQueries;
  auctionRounds: typeof auctionRounds;
  auctionSales: typeof auctionSales;
  auctions: typeof auctions;
  auth: typeof auth;
  batch: typeof batch;
  bidCore: typeof bidCore;
  bidRules: typeof bidRules;
  cloudinarySignature: typeof cloudinarySignature;
  coupleEntries: typeof coupleEntries;
  coupleRows: typeof coupleRows;
  crons: typeof crons;
  emails: typeof emails;
  fileCleanup: typeof fileCleanup;
  functionDefs: typeof functionDefs;
  groupDraws: typeof groupDraws;
  http: typeof http;
  idempotency: typeof idempotency;
  linkNames: typeof linkNames;
  members: typeof members;
  money: typeof money;
  notifications: typeof notifications;
  ops: typeof ops;
  payments: typeof payments;
  planTiers: typeof planTiers;
  plans: typeof plans;
  players: typeof players;
  policy: typeof policy;
  presentation: typeof presentation;
  projections: typeof projections;
  rateLimit: typeof rateLimit;
  razorpaySignature: typeof razorpaySignature;
  registrationForm: typeof registrationForm;
  registrationForms: typeof registrationForms;
  registrationPayment: typeof registrationPayment;
  registrations: typeof registrations;
  results: typeof results;
  rounds: typeof rounds;
  ruleValidators: typeof ruleValidators;
  shardedRateLimit: typeof shardedRateLimit;
  snapshotRows: typeof snapshotRows;
  snapshots: typeof snapshots;
  squadRules: typeof squadRules;
  staff: typeof staff;
  staffRoles: typeof staffRoles;
  teamRequests: typeof teamRequests;
  teams: typeof teams;
  tournamentLinks: typeof tournamentLinks;
  tournaments: typeof tournaments;
  uploads: typeof uploads;
  validation: typeof validation;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
