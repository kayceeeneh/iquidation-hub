# Liquidation Hub

A local warehouse marketplace with guest reservations, staff inventory, and staff-managed pickup and delivery. This is a new checkout of the project. The earlier application directory and preview database were unavailable in the workspace when this build started. The demo uses original photography from the previous Liquidation Hub asset library.

## Run the demo

Use Node.js 24.16 or later. The app uses Node's HTTP server and SQLite and requires no dependency installation.

```powershell
npm start
```

Open [the shop](http://127.0.0.1:43182/shop) or [the staff workspace](http://127.0.0.1:43182/admin). The loopback demo owner username is `owner` and password is `liquidation-demo-staff`. The seeded catalog contains 30 distinct demo products. Data persists under `data/demo.sqlite`. Start with a separate `DATA_DIR` to create a fresh demo. Restarting is idempotent and preserves changes. Original product photography supplies 640- and 320-pixel WebP variants.

## Milestones

| Milestone | Delivered and remaining |
| --- | --- |
| M0 audit | Checked the former workspace and preview. Rebuilt from the approved master prompt and recovered original product photography. Confirmed the documented Loyverse inventory API and register warning limits. |
| M1 storefront | Homepage, mobile navigation, categories, search, filters, clearance, last-unit availability, product details, policy and contact pages, basket, and private order tracking. Public website CMS, customer accounts, wishlist, verified reviews, and richer search/SEO are pending. |
| M2 catalog | Staff search, add/edit/publish controls, WebP upload, SKU management, warehouse receipts, and 30 seeded demo products with matching photography. A full product gallery manager and automatic Loyverse catalog import are pending. |
| M3 reservations | Guest forms, atomic stock checks, idempotent submissions, a 48-hour expiry worker, extension/cancellation, and receipt-based payment recording. Email and opt-in SMS are implemented. Live provider delivery is a staging gate. |
| M4 operations | Individual staff logins and permissions, pickup, approved delivery charges and tracking, stock audit history, wholesale approval and revocation, tier pricing by quantity, private quotes, and order conversion on the shared reservation ledger. |
| M5 testing | Automated coverage includes the simulated register sale before hold confirmation, staff access, and notification retries. The Edge walkthrough covers guest checkout through pickup and delivery, individual staff onboarding and permission changes, and wholesale quote acceptance. Run `npm run check`, `npm test`, and `node scripts/browser-check.mjs` using an installed Playwright package or `PLAYWRIGHT_MODULE`. |
| M6 release | Local demo. Production cutover requires business content, tax and privacy review, staff onboarding, operational backups, HTTPS and a provider test-store sign-off. |

## Loyverse verification

Set `DEMO_MODE=0` and configure a staging database directory. Pass the staging `LOYVERSE_TOKEN` and `LOYVERSE_STORE_ID` through the environment. Staff assign the Loyverse variant ID to the corresponding local SKU, then run **Sync stock now**. The adapter reads the selected store's inventory in pages, updates mapped SKUs, and logs balance changes. It polls every five minutes while configured. Missing or stale mapped balances are unavailable to customers until reconciled. [Loyverse API reference](https://developer.loyverse.com/docs/)

Loyverse can complete sales after a stock warning, and offline POS does not display these warnings. Shared stock enters the website as a request pending staff confirmation. Confirmation refreshes the configured store’s Loyverse balance and stops if sync fails or the unit is gone. Physically set aside the requested units before confirming the 48-hour hold. The app reads back a matching Loyverse sale receipt before payment and completion of a mapped order. It checks the store, receipt number, sale status, timing, variant quantities, and total on fully mapped orders. Staff sync and attest to the reconciled receipt before handoff. The app leaves the physical decrement to Loyverse, and a fresh read is required before making that SKU available again. [Loyverse negative stock alerts](https://help.loyverse.com/help/negative-stock-alerts)

Verify the workflow with two staff members on a real test register. Test the last available unit, check the staging area and walk-in shelf, repeat with disconnected POS, then confirm that pickup and order completion reconcile to one sale. Fixture-based sync tests exercise the API contract and order behavior. A live test store and register access are needed to verify actual POS behavior.

## Notifications and deployment

Demo mode suppresses all external messaging. In an isolated live-mode staging environment, configure HTTPS `PUBLIC_ORIGIN`. For email, use a verified `EMAIL_FROM`, a server-only `RESEND_API_KEY`, and an optional `STAFF_ALERT_EMAIL`. For SMS, configure `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, and the registered, STOP-enabled `TWILIO_MESSAGING_SERVICE_SID`. Test with staff-controlled inboxes and phones. Email and SMS have separate queue states. Provider acceptance is distinct from handset or mailbox delivery. Timed-out or otherwise ambiguous SMS attempts go to manual review to avoid duplicate texts. [Resend idempotent email API](https://resend.com/docs/dashboard/emails/idempotency-keys) · [Twilio Messages API](https://www.twilio.com/docs/messaging/api/message-resource)

### Staff and wholesale setup

Open **Manage users & permissions** in the staff workspace with the owner account. Create staff accounts with a display name, unique username, role, and temporary password of at least 14 characters. Staff sign in through the same workspace and choose a new password before opening company data.

| Role | Default access |
| --- | --- |
| Owner | All operations and staff account management |
| Manager | Catalog, inventory, orders, shipping quotes, wholesale, and activity |
| Inventory | Stock receipts, variant mapping, and Loyverse sync |
| Fulfillment | Reservations, pickup, shipping, and delivery quotes |
| Sales | Wholesale buyers, pricing, and quotes |

The owner can override operational access per staff account, edit the staff profile, reset its password, disable or re-enable it, and end all of its sessions. Changes to permissions or usernames revoke existing sessions. Account activity shows who made each change. Staff can see their own permissions and change their password under **My account**.

Set `STAFF_OWNER_USERNAME` and a unique `STAFF_BOOTSTRAP_PASSWORD` before the first staff bootstrap in an isolated live database. The bootstrap only creates the initial owner. Remove the bootstrap secret from runtime configuration after setup. The demo owner credentials in the run section are for the loopback demo.

From **Wholesale**, approve an inquiry, choose its tier and order minimum, and share its private buyer portal link with the verified business contact. Store separate unit-price breaks by product, tier, and quantity. Issue a quote from those prices and choose its validity period. The buyer accepts the quote in their portal. The server rechecks stock and converts one quote into one reservation request. The accepted quote keeps its quoted unit prices. Retail checkout still validates retail pricing against the catalog.

### Live Loyverse verification

1. Use a dedicated test account and store with sample merchandise. A personal access token has account-wide API access. Create a short-lived test token and put it in the local secret configuration as `LOYVERSE_TOKEN`. Do not paste it into chat. Provide the `LOYVERSE_STORE_ID` and one tracked single-quantity variant ID for `LOYVERSE_TEST_VARIANT_ID`. [Loyverse API tokens](https://help.loyverse.com/help/loyverse-api)
2. Run `npm run loyverse:check` against the test store to confirm store identity and read the fixture's stock. Map the test variant in Liquidation Hub and sync it. Create a second tracked SKU with two or more units for partial-quantity and return scenarios.
3. Use an employee login on a POS register paired to that test store, or have a store operator perform the test register steps. Confirm visibility of test receipts and inventory changes in Back Office. Maintain access to the controlled staging space where reserved goods are removed from the walk-in shelf before confirmation.
4. Run both orderings of the final-unit test. Ring up the last unit before staff confirms the web request and verify that staff cannot confirm it from stale data or without physically setting it aside. Then set the remaining unit aside, confirm the web hold, and verify that it is unavailable from walk-in stock. Repeat while the register is offline, after it reconnects, and after cancellation or expiration. Record the matching receipt and reconcile to one sale. A register can bypass inventory warnings, so web requests remain staff-confirmed. [Loyverse offline POS](https://help.loyverse.com/help/offline-work-of-pos)

#### Register test cases

Use a test register named **Liquidation Hub QA Register** and two tracked test SKUs. Use `LH-TEST-ONE` with one physically labeled unit and `LH-TEST-BULK` with three units. Match the Liquidation Hub price and tax to the test register for receipt reconciliation. Map the variants before publishing the products in staging. Use test contacts and a test cash transaction for register sales.

| Case | Actions | Expected result |
| --- | --- | --- |
| Initial stock sync | Read the test store and inventory with the preflight command, map both variants, then select **Sync stock now**. | Staff and shop availability reflect one and three units before any request. |
| Online, register sells first | Submit a web request for the last unit. With the register online, sell the unit at POS and hand it to the test buyer. Check that the receipt and zero balance appear in Back Office. Refresh the warehouse view and check the pending order. | The web request cannot become a confirmed hold. Both channels reconcile to one register sale and no remaining unit. |
| Online, web hold first | Reset stock to one. Request the unit online, set it aside in a labeled pickup bin, and confirm the hold. Attempt to claim it as a walk-in customer. At web pickup, ring the staged unit once and reconcile its receipt. | The hold lasts 48 hours. Walk-in staff refuse the sale of the staged unit, the shop has zero available, and the pickup receipt completes the order. |
| Offline, register sells first | Reset stock to one. Take only the register offline, complete a test cash sale, and hand the unit to the test buyer. Request it online while the register receipt is still unsynced. Reconnect the register, wait for the receipt to sync, and sync Liquidation Hub. | Staff cannot physically stage the sold unit, so the web request stays unconfirmed while Back Office may still show one. Both channels show zero after reconnection. |
| Offline, web hold first | Reset stock to one. Set the unit aside and confirm the online hold. Take only the register offline and have the cashier check walk-in availability. At web pickup, ring the staged item once offline and try reconciling its receipt before and after reconnection. | The cashier refuses a walk-in sale of the staged unit. Liquidation Hub rejects reconciliation while the receipt is unsynced and accepts it after reconnection. Final inventory is zero and there is one sale. |
| Partial sale and release | Sell one of the three bulk units at POS and sync. Stage and confirm a one-unit web hold, then cancel it and move the unit back to the walk-in shelf. | The synced balance is two. Online availability goes from two to one during the hold and back to two when the unit is released. |

Record the test store and register names, the SKU, start and end stock, order and receipt references, when the receipt appeared in Back Office, and the outcome for each case. The offline cases depend on the cashier and warehouse operator checking the physical stock and pickup bin. Keep the computer running Liquidation Hub online while testing an offline register.

Before cutover, confirm the store's address, hours, support contacts, sales-tax handling, and exchange wording. Keep the old website available until you can reconcile the new catalog and validate redirects. Close the local process before moving or retiring its demo database. Collect a backup with SQLite's backup tooling before any live migration or operational cutover.

Separate a launch estimate into storefront/content, staff catalog, reservation and expiry, Loyverse setup and register verification, notification setup, and staging. Treat ongoing hosting, payment, SMS, and Loyverse subscription charges as vendor estimates pending the business's chosen plans. Treat online payments and automated shipping rates as future work.


### Remaining release effort

The following are planning ranges for the remaining work on this local build. They assume one store, one test register, available credentials, and an approved staff stock-allocation procedure. They exclude vendor fees and business review time.

| Workstream | Engineering effort |
| --- | ---: |
| Live catalog, website content, accessibility and domain cutover | 16–30 hours |
| Staff onboarding, audit review and staging access checks | 4–8 hours |
| Loyverse mapping, offline register tests, and reconciliation procedures | 20–40 hours |
| Email staging and optional SMS integration | 8–20 hours |
| Wholesale price configuration and staging verification | 4–8 hours |
| Operational backups, monitoring and release verification | 12–24 hours |

A fixed dollar estimate requires the implementation rate and the chosen Loyverse, messaging, and hosting plans. Online payment and automated shipping are separate follow-on work.
