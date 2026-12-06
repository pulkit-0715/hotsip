# Cafe pre-order

Customers scan a QR code, pick items, pay online, choose a pickup time. The cafe owner gets the order
on their phone with a beep, taps Preparing → Ready → Picked up. One codebase serves many cafes.

**Stack (all free tiers):** Node + Express, Postgres (Neon), plain HTML/JS front end, Cashfree for payments,
hosted on Render. No build step.

## How it works

| Who | Link | Notes |
|---|---|---|
| Customer | `/c/<slug>` | The QR code points here. Order status page is `/o/<id>`. |
| Owner | `/c/<slug>/admin` | PIN login. Installable on the phone home screen. Orders, menu, settings. |
| Poster | `/c/<slug>/qr` | Printable QR poster for the counter and tables. |

Money safety: prices always come from the database, never the browser. Payments are confirmed by checking
a direct check with Cashfree on the server. A Cashfree webhook is the backup if a customer closes the tab right after paying.
Cashfree secrets are encrypted in the database.

## Run it on your laptop

```bash
npm install
# needs a Postgres database. Easiest: make a free Neon project and copy its connection string
export DATABASE_URL="postgres://...neon.tech/neondb?sslmode=require"   # PowerShell: $env:DATABASE_URL="..."
export SESSION_SECRET="anything-long"                                     # PowerShell: $env:SESSION_SECRET="..."
npm run seed          # demo "Cafe NBL" (slug cafe-nbl), PIN 123456, placeholder menu
npm start             # http://localhost:3000/c/cafe-nbl   and   /c/cafe-nbl/admin
npm test              # 40+ automated checks (needs the server running)
```

With no Cashfree keys saved, the cafe is in **demo mode**: the Pay button just marks the order paid.
That is the mode for testing and for sales demos.

## Deploy for free

1. **Neon**: create a project, copy the connection string.
2. **GitHub**: push this folder to a repo.
3. **Render**: New → Web Service → pick the repo. Build command `npm install`, start command `npm start`.
   Environment variables: `DATABASE_URL`, `SESSION_SECRET` (long random string), `BASE_URL` (your Render URL, no trailing slash), `NODE_ENV=production`.
4. **UptimeRobot** (free): add an HTTP monitor on `https://<your-app>.onrender.com/healthz` every 5 minutes.
   This stops Render's free tier from sleeping. `/healthz` does not touch the database, so Neon can still sleep and save its free hours.
5. **Create the cafe from your laptop** (Render's free plan has no shell). Point at the same Neon database:
   ```bash
   BASE_URL=https://<your-app>.onrender.com npm run create-cafe -- cafe-nbl "Cafe NBL"
   ```
   It prints the customer link, QR poster link, owner link and a random PIN.

Keep `SESSION_SECRET` safe and never change it later. Saved Cashfree secrets are encrypted with it.

## Cashfree (payments)

1. Make a Cashfree account (cashfree.com). Sandbox (test) keys need no KYC. Copy the **App ID** and **Secret Key**.
2. Owner dashboard → Settings → Online payments → paste App ID + Secret Key. The badge shows TEST MODE for sandbox keys (App ID starting `TEST`, secret containing `_test_`). Pay with Cashfree's test options.
3. Optional but recommended: in Cashfree's dashboard add a webhook with the URL shown in Settings, event **Payment Success**. It is the backup if a customer closes the tab right after paying.
4. For real money the **cafe owner** completes Cashfree KYC with their own bank account, then pastes the live (production) keys.
5. Refunds (cancelled orders) are done from the Cashfree dashboard.

We never trust the browser or the webhook body alone: after either, the server asks Cashfree for the order and only marks it paid if Cashfree says PAID for the exact amount.
(`CASHFREE_TEST_BASE` is only for the automated tests, which use a pretend Cashfree server. Never set it on Render.)

## Handing it over to the owner

**Before you meet them**
- Deploy, create the cafe, and enter their real menu and prices (photo of their menu, about 10 minutes). Keep demo mode on.
- Print the QR poster (`/c/<slug>/qr`).

**In the meeting (2 minutes)**
1. Ask them to scan your QR with their own phone and place a demo order for a chai.
2. On their phone, open the owner link, log in with the PIN, tap **Sound on**. The order they just placed beeps and shows up. That moment is the pitch.

**Setting it up on their devices (nothing to install)**
- **Phone:** open the owner link in Chrome → ⋮ menu → *Add to Home screen* (iPhone: Safari → Share → *Add to Home Screen*). It then opens like an app.
- **Best setup:** an old phone or tablet at the counter, on a charger, with Sound on. The screen stays awake while the app is open.
- **Desktop/laptop:** open the owner link in Chrome, keep the tab open, tap Sound on. (Chrome menu → *Install* makes it a separate window.)
- Show them: mark items *In stock* or sold out, change prices, the *Accepting online orders* switch, and the PIN change.
- Backup alert: set `TELEGRAM_BOT_TOKEN` on Render and give the owner's Telegram chat id in Settings.

**Suggested deal for a first cafe:** free for 2-4 weeks, then a small monthly fee. Agree one success measure up front, for example
"how many people used it per day" and "did the queue get shorter".

**If they say no:** nothing is lost. The same install serves any cafe: `npm run create-cafe` and you have the next link. Keep the Cafe NBL demo as your sales demo.

## Demo today from your laptop (no deploy needed)

Phone and laptop do not need to be on the same Wi-Fi. A free temporary public link makes your laptop reachable from anywhere.

1. **Change the owner PIN first** (owner dashboard → Settings → Change PIN). The link below is public, and the default PIN is `123456`.
2. Keep the app running (`npm start`).
3. In a second terminal tab: `brew install cloudflared` (once), then `cloudflared tunnel --url http://localhost:3000`.
4. It prints a link like `https://something.trycloudflare.com`. Use that link in place of `http://localhost:3000`:
   - QR poster: `<link>/c/cafe-nbl/qr` (open it on the laptop and scan the screen with the phone)
   - Owner screen: `<link>/c/cafe-nbl/admin` (open in Chrome on the laptop, tap Sound on)
5. The link stops working when you close that terminal or the laptop sleeps, and it is different every time. For a permanent link, deploy to Render (above).

## Item photos

Owner dashboard → Menu → tap the camera square next to an item and pick a photo. It is shrunk to a small square on the phone before uploading. Items without a photo show an emoji. Photos are stored in the database.

## Known limits (good to know before you sell it)

- Order updates use a live connection plus a 15-second refresh, which is fine for one cafe per server. Many hundreds of cafes would need a small change.
- No automatic refunds, no coupons, no table numbers, no printing. Easy to add later.
- Customers' phone numbers are stored with orders. Tell the owner, and don't share them.


## Real Cafe NBL menu, logo and 2% online payment fee

Load the real menu and logo (replaces the menu of the cafe `cafe-nbl`; keeps its PIN, name, keys and past orders):

    export DATABASE_URL='your neon connection string'
    npm run setup-nbl

The menu lives in `scripts/data/nbl-menu.js` and the logo in `scripts/data/nbl-logo.png`.
The owner can also change prices, items and the logo from the dashboard.

Every order adds an **online payment fee** (default 2%, changeable in Settings, 0 to switch it off). The server works it out;
the customer sees it on its own line; the owner's "Today" figure and order cards show the items total without it.
Check your Cashfree plan's charges and set the % so it covers them.

## Cashfree website verification

Cashfree asks for About us, Contact us, Pricing, Terms, Privacy and Cancellation/Refund pages. They already exist, as plain HTML:

    /c/cafe-nbl/about  /contact  /pricing  /terms  /privacy  /refund  /shipping

(short links `/terms`, `/contact` ... also work for the main cafe, set by the `HOME_CAFE` env var, default `cafe-nbl`).
Before submitting: Dashboard > Settings > fill in the cafe phone, email and full address (the Contact page shows them).

## "Website by" credit and technical support contact

Set these on the server (Render > Environment). Only you can change them; the owner cannot:

    BUILT_BY_NAME     your name (or business name)
    BUILT_BY_CONTACT  your phone, email or web link

They appear in the footer of every customer page ("Website by ... want one for your cafe? ..."), on the Contact page under
"Website technical support", and in the owner's Settings under "Technical support". Leave BUILT_BY_NAME empty to hide all of it.

## Platform (multi-cafe) features

- **Platform name**: `src/platform.js` (default "Sipline"; set `PLATFORM_NAME` on Render to change it). Team members are listed in the same file.
- **Your admin page**: `/platform`. Set `PLATFORM_ADMIN_PASSWORD` on Render (long, unique). Shows every cafe (orders/sales today and ever, last order, last owner login, mode), lets you add a cafe (one-time temporary PIN; the owner must pick their own PIN at first login), reset a PIN, and pause/resume a cafe.
- **Owners** log in at `/c/<slug>/admin`: Orders (Start preparing → Ready → Picked up), Menu (stock toggle), Offers & FAQ (discount codes, FAQ), Settings (open/close, Instagram, optional customer cancel, CSV download).
- **Data for ML**: `/platform` → "Data downloads" gives anonymised CSVs (orders, order_items, menu, cafes). No names, phones or notes. Download them regularly; Render's disk is temporary but the data itself lives in Neon.
- Optional env: `PLATFORM_INSTAGRAM` (handle without @), `BUILT_BY_NAME`, `BUILT_BY_CONTACT`.


## Running locally (Hotsip)
1. `npm install`
2. Keep the `.env` file in the project folder (it is git-ignored; never commit it).
3. `npm run setup-nbl` (creates Cafe NBL, ID `cafe-nbl`, password `123456`; safe to repeat)
4. `npm start`, then open http://localhost:3000

Logins: admin `pulkit` / `123456789`; Cafe NBL `cafe-nbl` / `123456`.
Pages: `/` home, `/order` find a cafe, `/login`, `/join`, `/contact`, `/about`.
Sign-up requests appear in the admin dashboard (`/platform`), where you can approve them and copy the new cafe's ID and password.

## Admin and owner features
- Admin dashboard (`/platform`): approve sign-ups, open any cafe's owner dashboard without its password, see each cafe's ID and its temporary password (until the owner sets their own), reset passwords, stop/start service, delete a cafe.
- Owner dashboard: orders refresh by themselves every 10 seconds (plus live updates), in-stock switch per item, the cafe's own QR code to print (Settings), timed automatic offers and discount codes (Offers & FAQ), and a delete-cafe option protected by the owner's password.

## Forgotten passwords
Owners use "Forgot your password?" on the log in page (cafe ID + registered phone number). If email is set up (SMTP_* in `.env`) and the cafe has an email address, a one-time link is emailed automatically. Otherwise the request appears in the admin dashboard, where you approve it and send the link once. The owner chooses their own password, so nobody has to tell it to them.

## Demo mode, admins, billing and insights
- **Demo cafes are hidden:** a cafe with no payment keys does not appear in the find-a-cafe list, shows "Opening soon" to customers and cannot take orders. Its owner and every admin still see it. Adding payment keys makes it public. For local testing, `ALLOW_DEMO_PUBLIC=1` in `.env` turns the hiding off (never set it on Render).
- **More admins:** the main admin (PLATFORM_ADMIN_ID / PLATFORM_ADMIN_PASSWORD) adds admins under More → Admins. Each logs in on `/login` with their own ID and password and can change it. The main admin can switch one off or remove one instantly.
- **Trial and payments:** new cafes get a 7-day trial. On each cafe card use Set trial end and Mark paid (months). Nothing is switched off automatically.
- **Insights add-on:** owners see an Insights tab with a Request access button. Use Unlock Insights on the cafe card after you have confirmed their payment.
- **Install prompt:** customers are offered Add to Home Screen once, and can dismiss it.
- `npm test` needs the test server started with `ALLOW_DEMO_PUBLIC=1`; `npm run test:demo` needs it started without.
# hotsip
# hotsip
# hotsip
