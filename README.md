# LifeFlow API

The Express and MongoDB API handles blood requests, donor search, staff operations, contact messages, ImgBB uploads, Stripe funding, and the LifeFlow AI chatbot. Better Auth runs in the Next.js client project. Express checks the JWT, current session, active account, and route permissions.

- [Live LifeFlow website](https://lifeflowbd.vercel.app/)
- [Live API](https://lifeflow-server-eta.vercel.app/)
- [API health](https://lifeflow-server-eta.vercel.app/api/health)
- [Public requests](https://lifeflow-server-eta.vercel.app/api/donation-requests) · [Public donor search API](https://lifeflow-server-eta.vercel.app/api/donors/search)
- [Database readiness](https://lifeflow-server-eta.vercel.app/api/health/ready)
- [Server repository](https://github.com/ahmed-shahriar04/lifeflow-server)
- [Client repository](https://github.com/ahmed-shahriar04/lifeflow-client)

## API overview

| Endpoint | Access and purpose |
| --- | --- |
| `GET /api/health`, `GET /api/health/ready` | Public liveness and database readiness. Readiness returns HTTP 200 or 503. |
| `GET /api/locations/districts`, `GET /api/locations/upazilas?districtId=...` | Public district and upazila options. |
| `GET /api/donors/search` | Public paginated search of opted-in donor profiles with no contact details. |
| `GET /api/donation-requests` | Public pending-request summaries. Signed-in actions enforce ownership and staff permissions. |
| `GET /api/donation-requests/mine`, `GET /api/donation-requests/assigned` | Authenticated donors can browse requests they created and requests assigned to them, with status filtering and pagination. |
| `POST /api/donation-requests/:id/confirm` | Authenticated donor acceptance checks ownership, pending status, standard ABO/Rh red-cell compatibility, and evaluation account access before assigning the donor. |
| `GET /api/users`, `GET /api/volunteer-applications` | Admin account management and application review. |
| `GET /api/dashboard/statistics` | Staff request analytics and verified funding totals. |
| `GET /api/fundings`, `POST /api/fundings/checkout` | Authenticated verified history and Stripe Checkout. Only staff can explicitly select test or live history with `?mode=test` or `?mode=live`. |
| `POST /api/webhooks/stripe` | Verifies Stripe signatures against the raw request body before reconciling payment records. |
| `POST /api/contact`, `POST /api/ai/chat` | Contact form submission and Gemini-powered educational chat. |

For project evaluation, `?view=evaluation` on donor search and the public request directory selects labeled fictional records. These records stay separate from public operational results. The frontend offers a test preview. Evaluation donors can accept compatible fictional requests as evaluation assignments, and ordinary donor accounts keep their preview local.

## Local setup

Use Node.js 24 and npm. Copy `.env.example` to `.env`, provide your database configuration, then run:

```sh
npm ci
npm run dev
```

Run the [client](https://github.com/ahmed-shahriar04/lifeflow-client) in a separate terminal. The API listens on port 5000 by default. `npm start` runs the Express listener with graceful shutdown.

Run `npm test` for backend tests. To include MongoDB integration tests, set `LIFEFLOW_TEST_MONGODB_URI` to an isolated loopback MongoDB instance. Staff and volunteer transaction tests require a replica set. The stack includes Express, MongoDB, Zod, JOSE, Helmet, CORS, express-rate-limit, dotenv, Sharp, the Stripe SDK, and Gemini REST.

| Variable | Purpose |
| --- | --- |
| `CLIENT_URL` | Allowed client origin. Use `http://localhost:3000` locally and `https://lifeflowbd.vercel.app` in production. Separate multiple trusted origins with commas. |
| `BETTER_AUTH_URL` | Canonical frontend origin used for JWT issuer, JWKS, and Stripe return URLs. Use the same frontend origin as Better Auth. |
| `MONGODB_URI`, `MONGODB_DB_NAME` | Server-side connection and database name. Use the same Atlas database as the frontend, normally `lifeflow`. |
| `IMGBB_API_KEY` | ImgBB avatar upload credential. |
| `STRIPE_MODE` | Defaults to `test`. `live` requires a live key, a live webhook signing secret, and an HTTPS frontend origin. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Mode-matching Stripe API key and endpoint-specific webhook signing secret. |
| `STRIPE_MIN_AMOUNT_MINOR`, `STRIPE_MAX_AMOUNT_MINOR` | Optional USD cent bounds, defaulting to 100 and 100000. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini provider settings. The API returns a temporary-unavailability response if Gemini is unconfigured or unreachable. |
| `PORT`, `NODE_ENV` | Local listener defaults to port 5000 and development. Vercel manages its own listener. |

## Vercel and Atlas

Use the Express preset, repository root, and Node.js 24.x. Vercel loads the default Express export in `app.js`. It initializes MongoDB and required indexes on demand and reuses the connection pool within a warm runtime. Use the production HTTPS origins above, scope credentials to their environment, and ensure both Vercel projects can connect to the Atlas cluster. Rate-limit counters and connection pools are per running instance. See the [Vercel environment variable guide](https://vercel.com/docs/environment-variables) and [Atlas IP access list documentation](https://www.mongodb.com/docs/atlas/security/ip-access-list/).

For hosted Stripe, point the mode-matching webhook at `https://lifeflow-server-eta.vercel.app/api/webhooks/stripe` and subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Funding history and totals separate test and live contributions and include verified payments before refunds. Pending payments do not count. The current production checkout uses test mode. Live checkout and refund reconciliation are outside the verified deployment scope. [Stripe webhook documentation](https://docs.stripe.com/webhooks)

## Location data

District and upazila data comes from [Bangladesh GeoCode by Nuhil Mehdy and contributors](https://github.com/nuhil/bangladesh-geocode/tree/c4b950b5cd2a65d42d75b12f7fad459e12777df6). This snapshot keeps the source IDs, district relationships, and English names. It incorporates Bangladesh Bureau of Statistics data through the [Bangladesh COD-AB dataset](https://data.humdata.org/dataset/cod-ab-bgd) under [CC BY-IGO](https://creativecommons.org/licenses/by-igo/). The source repository's MIT notice is in [src/data/LICENSE](src/data/LICENSE).
