# P2 revenue, ledger and payout notes

P2 adds the live revenue ledger, Author Studio earnings, closed statements,
manual payouts and a separate simulated money environment. Migrations are
`0034_simulated_payments.sql` and `0035_statements_payouts.sql`; sale posting
and refunds live in `0015_notifications.sql`; live filters live in `0013`,
`0028` and `0031`.

## What a sale records

Every paid Stripe checkout writes one locked ledger row, keyed by the payment
intent, session or purchase id so repeated webhooks are no-ops. The row stores
the book, author, buyer, gross price, currency, processing fee, discount
reflected in the price paid, refunds, net distributable revenue, author share,
Lumcroft share, status, provider reference and timestamps. The split is 50/50
of net after processing fees and refunds, fixed at sale time. The author gets
`floor(net / 2)`; Lumcroft gets the remaining penny when net is odd.

## Refunds and disputes

Refunds, dispute holds, won disputes and payouts add new ledger transactions;
ledger rows and closed statements can never be updated or deleted. For a
refund the author reversal is cumulative:
`floor(sale_author_share * refunded_total / gross) - already_reversed`, and
the platform reversal is the rest of the refund. Partial refunds stay `paid`
until the full amount is refunded. A dispute holds the unrefunded amount; a
lost dispute keeps the hold; a won dispute releases it in full.

An admin refund with Stripe configured calls the real Stripe refund first and
changes nothing when Stripe refuses or fails. With Stripe unset the purchase
is marked `refund_simulated` and the reversal is written in the simulated
environment only, with a clear warning in the response.

## Simulation

`PAYMENTS_MODE=simulated` turns on `/v1/sim/checkout`,
`/v1/sim/checkout/:id/complete`, `/v1/sim/checkout/:id/refund` and
`/v1/sim/summary`. Unset or any other value returns 404. Simulated rows use
`environment = 'simulated'`, display "Simulated — no real money" on every
surface, never call Stripe, never grant live access and never count in live
earnings. The Studio Sales section shows a separate labelled simulation card
only in simulated mode.

## Blocked on external approval

- Real automatic payouts are not built: they wait for Stripe Connect platform
  approval and author identity checks (KYC). Until then an admin can only
  record a manual live payout against the payable balance, capped at live
  author share minus prior live payouts.
- Live Stripe refunds need `STRIPE_SECRET_KEY` set in the Worker. Without it
  admin refunds are clearly marked simulations.
- Other external blockers: VAT/seller-of-record and tax advice, 14-day
  withdrawal consent at checkout, DMCA agent, malware scanning and R2, legal
  review of terms, and live database verification with `DATABASE_URL`.
