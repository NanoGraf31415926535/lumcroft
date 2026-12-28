# Publishers

Lumcroft has three account roles in `pagefold_users`: reader, publisher and admin. New sign-ups choose Reader or Publisher; the server never accepts an admin role from the client. Existing admins stay admins.

## Publisher page

P1 adds Author Studio at `/studio.html` on the same works, editions and author identity: books list with drafts and status, metadata and cover edit, file upload with server verification, price and sale or discount, sample choice, licence acceptance, submit for review, unpublish, export and removal request. Public pages are `/author.html?slug=...` and `/book.html?slug=...`; they show approved works only. The distribution licence (version `2026-12-28`) is shown and accepted before publishing; basic publishing is free and rights stay with the author.

The publisher page is `publisher.html` (for example `https://lumcroft.pages.dev/publisher.html`). It is linked publicly as "Publish on Lumcroft" in the site footer and in the store. Signed-out visitors and readers see the public page with the worked money example and the publishing terms; publishers see only their own books, real numbers from Postgres and their read-only monthly statement. Admins see all books, the review queue, monthly split reports and payouts. Admins can open a publisher's books from the admin page. The `/v1/publisher/*` APIs check the role on the server.

Before the first upload a publisher accepts the plain-English publisher terms. The acceptance is stored with its time and version.

## Books and review

Publishers upload an EPUB or PDF with a safe filename, a title, an author name and a price: free or paid in GBP from 0.99 to 99.99. Uploads start as drafts. New books and edits to a published book's file, title, author or price go to pending review. An admin approves or rejects with a reason. Only approved books appear in the store. Unpublishing removes a book from the store while buyers keep access to what they bought.

Each book has a Reddit feedback consent checkbox, off by default. When it is off, Lumcroft skips the Reddit lookup for that book.

## Store and payment

Free books are added to the shelf directly. Paid books show their price and a small free preview (about the first 10 percent or first chapter). The full file, chapter text and translation path are gated on the server: a reader who has not bought the book gets a locked answer.

Paid books use Stripe one-time GBP Checkout. On first checkout Lumcroft creates a Stripe product named `Lumcroft: <title>` with `bookId` and `publisherId` metadata and a one-time GBP price, then stores `stripe_product_id` and `stripe_price_id` and reuses them on retries. Payment is never faked. After Stripe confirms payment through the signed webhook, the purchase is recorded in the ledger and the book appears on the buyer's shelf.

## Stripe secrets

Add two repository secrets in GitHub (Settings, Secrets and variables, Actions):

- `STRIPE_SECRET_KEY`: the Stripe secret key.
- `STRIPE_WEBHOOK_SECRET`: the signing secret of the webhook endpoint.

The Deploy workflow pushes both to the Worker when they exist. Without them the site still deploys, paid Checkout answers 503 and `/health` reports `stripe_key` and `stripe_webhook` as `unset`.

Webhook endpoint: `https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/stripe/webhook`

Events to send: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`.

## Monthly split and payouts

Purchases are stored in the purchases ledger. An admin can mark a purchase as refunded. Each month the admin report shows, per publisher: sales, gross, Stripe fees, refunds, net, the publisher share and the Lumcroft share. The split is 50/50 of net after Stripe fees and refunds. An admin marks a month as paid with a payment reference and date; the publisher sees the same statement read-only. Lumcroft does not send automatic Stripe Connect payouts.
