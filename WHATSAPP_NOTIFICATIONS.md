# WhatsApp Notifications

Players get three WhatsApp messages, sent through **Vartalaap** (account
`MarketingZilla`), which sends approved WhatsApp templates on Meta's platform:

| When | Vartalaap campaign | Who |
| ---- | ------------------ | --- |
| They register (a fee-paying entry: once the fee is covered) | `registration_received` | registrants who ticked the WhatsApp box |
| The organiser approves their registration | `registration_approved` | same |
| They are sold in the live auction (`finalizePlayerSale`) | `player_sold` | players with a phone who didn't decline |

## How it works

1. The sale (`finalizePlayerSale`), the registration (`registrations:submit`,
   or the payment that covers its fee) or the approval (`registrations:approve`
   / `bulkApprove`) adds one row to the `notifications` outbox in its own
   transaction. Nothing is sent inside them, so WhatsApp can never slow down or
   fail a sale or a registration.
2. `convex/notifications.ts` → `processQueue` sends queued rows, at most 10 a
   second, as one `POST https://api.vartalaap.io/api/v2/broadcast/api/send` each:

   ```json
   {
     "apiKey": "<VARTALAAP_API_KEY>",
     "campaignName": "registration_received",
     "destination": "+919876543210",
     "userName": "MarketingZilla",
     "templateParams": ["Ravi Kumar", "Summer Cup"],
     "source": "API Broadcast : 75da8c27-7570-4c8a-979b-444a60be2201",
     "media": [], "buttons": [], "carouselCards": [], "location": [], "limitedTimeOffer": []
   }
   ```

   A 2xx answer marks the row `sent` (with Vartalaap's message id when it gives
   one). A non-2xx answer, or a 200 with `"success": false`, is an error and is
   retried. The `source` for each campaign is in `VARTALAAP_SOURCE`.

- **Never twice.** One row per event and person (`dedupeKey`): one "sold" per
  player and team, one "received" and one "approved" per registration. Restarts,
  retries and double clicks reuse the row.
- **Retries.** A failed send is retried after 30s, 60s, 2m and 4m; after 5
  attempts the row is marked `failed` with the last error. Rows a crashed run left
  in `sending` are picked up again after 5 minutes. A 5-minute cron sweeps the
  queue too.
- **Never affects the sale.** If WhatsApp fails (bad number, Vartalaap down, not
  configured), the auction is unaffected.
- **Skipped:** players with no phone number, players who declined WhatsApp on the
  registration form (`consentWhatsApp: false`), and every send when
  `VARTALAAP_API_KEY` is missing (`not_configured`) or
  `WHATSAPP_NOTIFICATIONS_ENABLED=false`.
- Phone numbers are masked in logs (`+91•••••3210`); the API key is never logged
  or stored in an error.
- **Opt-outs.** STOP replies go to Vartalaap, not to us: turn on its opt-out
  handling. Numbers that replied STOP under the earlier Meta setup are kept in
  `whatsappOptOuts` and are still never messaged.
- **Delivery.** Vartalaap sends no delivery receipts to the app, so a row ends
  at `sent`. Check delivery in the Vartalaap dashboard.
- **Organisers** see each registration's messages (sent / failed / not sent) on
  the Registrations page, with **Resend** on failed ones. Resend re-queues the
  same row, so it can't send twice.
- Queue depth and the last failure: `/admin/live` (`notifications:queueStats`).
- **Local development:** `npx convex env set WHATSAPP_PROVIDER log` logs each
  message (masked) instead of sending it.

## The campaigns in Vartalaap

Each message is a Vartalaap API campaign on an approved **Utility** template.
The app fills the variables by position, so `{{1}}`, `{{2}}`… must stay in this
order (`templateFor` in `convex/notifications.ts`).

| Campaign | `{{1}}` | `{{2}}` | `{{3}}` | `{{4}}` | `{{5}}` | `{{6}}` |
| -------- | ------- | ------- | ------- | ------- | ------- | ------- |
| `registration_received` | Tournament name | Player name | | | | |
| `registration_approved` | Tournament name | Player name | Auction time (`Sun 10 Jan 2027, 7:00 PM IST`, or `To be announced`) | Live auction link | | |
| `player_sold` | Player name | Team name | Owner name | Captain name (or "—") | Sold price without ₹ (`1,50,000`) | Live auction link |
| `auction_reminder` | Tournament name | Player name | Start time (`7:00 PM IST`) | Live auction link | | |

The live auction link is `APP_URL/auction/<link name>` (the tournament id when
it has no link name). It opens the auction once a room exists, and a waiting
page before that. The auction time is set by the owner in Tournament settings →
"Auction date & time (India time)" (`tournaments:setAuctionTime`); it is taken
when the message is queued.

### Template texts

Enter these in Vartalaap as Utility templates, with the footer in the
template's **Footer** field. Keep the promotion out ("Planning your own
tournament?"): it would make Meta class the template as Marketing, which costs
more, is rate-limited per person, and goes beyond what players agreed to.

`registration_received`

```
🏏 *Bid11Pro | {{1}}*

Hi {{2}}, thanks for registering!
The organiser will review your entry. We'll message you here once you're approved.

Auction on Bid11Pro: bid11pro.kaviljain.com
```

`registration_approved`

```
✅ *Bid11Pro | {{1}}*

Good news, {{2}}! You're approved and in the player pool.

📅 Auction: {{3}}
📺 Watch live: {{4}}

We'll message you here when a team picks you.
```

`player_sold`

```
🎉 *SOLD! Congratulations {{1}}*

🏏 Team: {{2}}
👤 Owner: {{3}}
🧢 Captain: {{4}}
💰 Sold price: ₹{{5}}

See all squads and share yours: {{6}}
```

`auction_reminder`

```
⏰ *Bid11Pro | {{1}}*

Hi {{2}}, the auction is today!

📅 Starts: {{3}}
📺 Watch live: {{4}}

We'll message you here when a team picks you.
```

Footer for all four: `Marketing partner: MarketingZilla`.

### Auction-day reminder

`auction_reminder` goes 3 hours before the auction time set in Tournament
settings (straight away when the time is set less than 3 hours ahead; never
for a time already past). It goes to every player still in the pool (`pending`
or `unsold`) who has a phone number and didn't decline WhatsApp, the same rule
as `player_sold`, including players the organiser added. Changing the time
schedules it for the new time; a player gets one reminder per auction time.
Owners can switch it off with the "Auction-day WhatsApp reminder" box next to
the auction time (`tournaments:setAuctionReminder`). It has no built-in
campaign source: until `VARTALAAP_SOURCE_REMINDER` is set, each reminder fails
with "VARTALAAP_SOURCE_REMINDER is not set" and can be resent from the
Registrations page once it is.

Each template is its own Vartalaap campaign with its own `source`
("API Broadcast : …"). Set a new campaign's source in
`VARTALAAP_SOURCE_REGISTERED`, `VARTALAAP_SOURCE_APPROVED`,
`VARTALAAP_SOURCE_SOLD` or `VARTALAAP_SOURCE_REMINDER`; without them the app
uses the sources in `VARTALAAP_SOURCE` (there is none for the reminder). To send under a different campaign name, set
`WHATSAPP_TEMPLATE_REGISTERED`, `WHATSAPP_TEMPLATE_APPROVED` or
`WHATSAPP_TEMPLATE_REMINDER` or `WHATSAPP_TEMPLATE_NAME` (player_sold).

**Switch over in one go.** The parameters must match the approved template
exactly, so set the new campaign names and sources on a deployment at the
moment this code reaches it: the old templates take different parameters and
Vartalaap would refuse the send.

## Convex environment variables

Set these in the Convex dashboard (Settings → Environment Variables) for each
deployment, dev first. They are read when a message is sent, so no redeploy is
needed.

| Variable | Required | Value |
| -------- | -------- | ----- |
| `VARTALAAP_API_KEY` | yes | The Vartalaap API key. Never commit it. |
| `VARTALAAP_USER_NAME` | no | Vartalaap account name; default `MarketingZilla` |
| `WHATSAPP_DEFAULT_COUNTRY_CODE` | no | Default `91`, for bare 10-digit numbers |
| `WHATSAPP_NOTIFICATIONS_ENABLED` | no | `false` stops every send |
| `WHATSAPP_PROVIDER` | no | `log` (development): log instead of sending |
| `VARTALAAP_SOURCE_REMINDER` | for the reminder | The `auction_reminder` campaign's `source` |
| `VARTALAAP_SOURCE_REGISTERED` / `_APPROVED` / `_SOLD` | no | The campaign's `source` (above) |
| `WHATSAPP_TEMPLATE_*` | no | Campaign name overrides (above) |
| `APP_URL` | no | Site used in links; default `https://bid11pro.kaviljain.com` |

The Meta settings are no longer read and can be removed: `WHATSAPP_PHONE_NUMBER_ID`,
`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`,
`WHATSAPP_TEMPLATE_LANG` and `WHATSAPP_GRAPH_VERSION`. The Meta webhook
(`/whatsapp/webhook`) has been removed; take its callback URL out of the Meta app.

## Phone number formatting

Player numbers are normalized to E.164 (`toE164`) and sent with a leading `+`:

- `+91 98765 43210`, `9876543210`, `0091-9876543210` → all send to `+919876543210`
- Bare 10-digit numbers get `WHATSAPP_DEFAULT_COUNTRY_CODE` (default `91`) prepended.
- Numbers shorter than 7 digits are treated as invalid and skipped.

## Testing on the dev deployment

1. Set `VARTALAAP_API_KEY` on the dev deployment, and make sure
   `WHATSAPP_PROVIDER` is not `log`.
2. Register yourself, with the WhatsApp box ticked, on a free test tournament:
   you should get `registration_received`. Approve the entry for
   `registration_approved`; sell the player in a live auction for `player_sold`.
3. On the Registrations page the message shows `sent`; a `failed` one shows
   Vartalaap's error. Check the Convex logs for `[whatsapp]` lines and the
   Vartalaap dashboard for delivery.

## Notes

- Only the live-auction sale path (`finalizePlayerSale`) sends "sold". Admin
  reassignments in `convex/admin.ts` do **not**.
- Players added by the organiser (not through the form) get no registration
  messages; they never opted in.
