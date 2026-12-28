# Event tickets

A white-label ticketing and event management platform. Run your own events on it, or resell it:
each company gets its own events, team, branding, web address, email sender and Stripe payouts,
and the platform can take a fee on every order.

Events, staggered pricing, a fair queue for busy on-sales, Stripe checkout, QR tickets by email,
a SaaS-style admin dashboard and an offline-capable door scanner for the door team.

Built with Astro on Webflow Cloud (Cloudflare Workers) with a SQLite (D1) database, the same
setup as the Jam Packed site. Designed to be mounted at `peyton.media/tickets`.

## What it does

**For buyers**
- Event listing (`/`) and an event page per event (`/e/<address>`) with ticket picker and live total
- Release tiers that switch automatically: by quantity sold or by date. Orders that cross a
  boundary are split across prices (4 tickets with 2 early birds left = 2 at each price)
- Tickets are held while the buyer pays (default 12 minutes). Holds count against capacity, so
  nothing oversells. When several people race for the last tickets, whoever placed their order
  first gets them and the others are told straight away
- Optional virtual queue for busy on-sales: a set number of shoppers at once, everyone else sees
  their live place in line. People who join before the on-sale time get a random place
- Stripe Checkout for payment (cards, Apple Pay, Google Pay), optional booking fee per ticket
- Promo codes (percentage or amount off, limits and dates)
- Confirmation email with a QR code per ticket, plus an order page and per-ticket page
- "Resend my tickets" page, waiting list when sold out
- If a payment lands after the hold ran out and the tickets have gone, it's refunded automatically

**Companies and white label**
- Every event, order, team member and payout belongs to a company. Company staff only ever see
  their own company. Platform admins (the owner login, or anyone given that role) see them all
  and switch between them from the sidebar
- Platform admin page (`/admin/companies`): add companies with their first admin login, set a
  platform fee (percentage and/or per ticket), notes on their plan, white label (hide the
  "Ticketing by" credit), suspend or restore, and see sales and fees earned across everyone
- Branding per company (`/admin/company`): dark or light mode, one brand colour, a headline font and a body font
  (any Google Font name, loaded automatically), with a live preview. The buyer design system derives everything
  else from those. Plus name shown to buyers, logo, footer,
  support email, terms, privacy and refund policy, currency, their own ticket site address and
  their own email sender. Applied to event pages, checkout, order pages, tickets and emails
- Payouts per company with Stripe Connect (`/admin/payments`): a "Connect Stripe" button takes
  them through Stripe's own onboarding. Money goes straight to them; the platform fee is taken
  automatically. The main company (id 1) uses the platform's own Stripe account
- Public event list per company at `/c/<company>`, or at the root of their own domain

**Ticket options** (per ticket type)
- Price releases (one simple price, or early bird and tiers), capacity, min and max per order
- People per ticket (group or table tickets), names on every ticket
- Its own on-sale and off-sale times, hidden types, access codes (`/e/<event>?code=MEMBERS`)
- Per event: currency, fixed and percentage booking fees, phone number required/optional/off,
  extra checkout questions (text, dropdown or tick box), event terms with a required tick box,
  private (unlisted) events, "only X left" on or off

**For admins** (`/admin`)
- Dashboard with sales over time, period comparison, upcoming events and latest orders
- All orders across events with filters and CSV export
- Create, edit, copy, publish, unpublish and archive events
- Ticket types (GA, VIP, etc), each with its own releases, capacity and per-order limit
- Sales overview: issued, sold, guest list, money taken, live holds, sales by day, by release, promo use
- Orders: search, edit buyer details, resend tickets, refund through Stripe, cancel, void or
  check in single tickets
- Guest list: add one or paste many, emailed or not, optional capacity override
- Waiting list with a "tickets are back" email
- CSV exports and a printable door list (sorted by surname, tick boxes)
- Team accounts (admin or door role) and a setup page showing which integrations are connected

**For the door team** (`/door`)
- Log in with a team account, or with the event's door PIN and their name
- Camera QR scanning on any phone (native detector where available, jsQR otherwise), plus manual
  code entry and name search
- Green, red and amber full-width results with sound and vibration, "already used at 21:04 by Sam"
- Works offline: the whole ticket list lives on the phone, scans are decided instantly and queue
  up to sync when signal returns. The page itself loads with no signal (service worker)
- Several phones at once: online phones check with the server first so a ticket can't get in
  twice; if two offline phones let the same ticket in, the second gets a "Sync problems" alert
- Live count of people in, scan log and arrivals chart in the admin

## Setting it up on Webflow Cloud

1. In Webflow, open the site, go to **Webflow Cloud**, and create a new app from this GitHub repo
   (branch `main`), mounted at `/tickets`. Webflow creates the database and runs the migrations
   in `migrations/` on each deploy.
2. Add environment variables for the `main` environment (see `.dev.vars.example`). The minimum
   to try it: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `PUBLIC_URL`, `PAYMENTS_MODE=demo`.
   `PLATFORM_NAME` sets the "Ticketing by" credit and the admin logo text.
3. Open `https://peyton.media/tickets/admin`, log in, create an event, set up tickets, publish.
4. **Stripe** (when ready): create a Stripe account, copy the secret key (start with the
   `sk_test_` one) into `STRIPE_SECRET_KEY`, remove `PAYMENTS_MODE`, then add a webhook
   (Developers, Webhooks) pointing at `https://peyton.media/tickets/api/stripe/webhook` with the
   events `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.expired` and `charge.refunded`. Put its signing secret in
   `STRIPE_WEBHOOK_SECRET`. Switch to the live keys when you're happy.
5. **Email**: create a Resend account, verify `peyton.media` (it gives you DNS records to add),
   and set `RESEND_API_KEY` and `EMAIL_FROM` (e.g. `Jam Packed <tickets@peyton.media>`).
   Without it, buyers still see their tickets on screen, but nothing is emailed.
6. **Other companies** taking payments: turn on Connect in your Stripe dashboard, add a second
   webhook endpoint (same URL, "events on connected accounts", plus `account.updated`) and put
   its secret in `STRIPE_CONNECT_WEBHOOK_SECRET`. Each company then clicks Connect Stripe.
7. **A company's own domain**: point it at the app (for example a Webflow or Cloudflare custom
   domain) and enter it as their ticket site address on the Branding page.
8. **Jam Packed**: `seeds/jam-packed.sql` creates it as a draft with one Standard ticket at £3,
   100 tickets. Publish it in the admin when you're ready.
9. Linking from an event site: point the "Get tickets" button at
   `https://peyton.media/tickets/e/<address>`.

The Setup page in the admin shows which of these are connected.

## Running it locally

```sh
npm install
cp .dev.vars.example .dev.vars   # then edit
npm run db:local                 # create the local database
npm run serve:local              # build and serve on http://localhost:8788
```

`npm run dev` also works for quick page edits.

## How the important bits work

- `src/lib/inventory.ts`: capacity, release tiers and what's on sale. Live holds and sold tickets
  both count. `fitsCaps` checks the event, type and tier limits.
- `src/lib/orders.ts`: placing a hold (insert, then check that only earlier orders plus ours fit;
  if not, ours is withdrawn), marking paid (idempotent, auto refund if the hold lapsed and the
  tickets went), guest list, refunds, ticket emails.
- `src/lib/queue.ts`: the virtual queue. No background jobs are needed: the queue moves whenever
  someone in it checks their place, and expired holds are tidied up as requests come in.
- `src/scripts/door.ts` and `public/door/sw.js`: the offline door scanner.
- `src/pages/api/stripe/webhook.ts`: Stripe events, signature checked.

Times are stored in UTC and shown in UK time. Money is stored in pence.
