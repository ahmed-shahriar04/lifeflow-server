# LifeFlow API

The Express API serves LifeFlow's blood donation requests, donor search, staff dashboards, contact form, avatars, test funding, and blood donation chatbot. Better Auth runs in the Next.js frontend. Express independently verifies JWTs and checks the current session, account status, and permissions in MongoDB.

Production API and frontend URLs are pending confirmation after deployment.

- [Server repository](https://github.com/ahmed-shahriar04/lifeflow-server)
- [Next.js client repository](https://github.com/ahmed-shahriar04/lifeflow-client)

## Local setup

Use Node.js 24 and npm. Copy `.env.example` to `.env`, supply your database configuration, then run:

```text
npm ci
npm run dev
```

`npm start` uses the same local listener with graceful shutdown. Run `npm test` for the backend suite. Database integration tests require `LIFEFLOW_TEST_MONGODB_URI` pointing at an isolated loopback MongoDB replica set. The API uses Express, the MongoDB driver, Zod, JOSE, Helmet, CORS, express-rate-limit, Sharp, and the Stripe SDK. The chatbot uses Gemini REST.

- `GET /api/health` reports HTTP liveness.
- `GET /api/health/ready` reports database readiness with HTTP 200 or 503.
- `GET /api/locations/districts` lists districts.
- `GET /api/locations/upazilas?districtId=...` lists upazilas for a district.

## Environment variables

| Variable | Local example or purpose |
| --- | --- |
| `CLIENT_URL` | `http://localhost:3000`. Only trusted frontend origins, comma-separated if needed. |
| `BETTER_AUTH_URL` | `http://localhost:3000`. Canonical frontend origin used for JWT issuer, JWKS, and payment redirects. |
| `MONGODB_URI`, `MONGODB_DB_NAME` | Authorized MongoDB connection and database name. The default database is `lifeflow`. |
| `IMGBB_API_KEY` | Required for avatar uploads. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Test-mode key and endpoint-specific signing secret. Leave unset until test funding is configured. |
| `STRIPE_MIN_AMOUNT_MINOR`, `STRIPE_MAX_AMOUNT_MINOR` | Optional USD cent bounds, defaulting to 100 and 100000. Currency is fixed to USD in code. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional. The chatbot returns a temporary-unavailability response without both. |
| `PORT`, `NODE_ENV` | Local listener defaults to port 5000 and development. Vercel manages runtime and listener settings. |

## Vercel and MongoDB Atlas

Import the server repository with the Express preset, the repository root, and Node.js 24.x. Leave the build command and output directory at their defaults. Vercel loads the default Express export in `app.js`. It uses the same routes as local startup and lazily initializes a single MongoDB connection pool and its indexes per warm instance. MongoDB must allow the runtime to create the required named indexes. The Atlas cluster must support transactions for administrator lockout protection.

Set `CLIENT_URL` and `BETTER_AUTH_URL` to the final HTTPS frontend origin. Keep Vercel system environment variables enabled. Choose a function region near Atlas. Give each project a database-scoped account and allowlist its verified egress addresses in Atlas. Use a separately scoped database and origins for previews.

The default Vercel body limit accommodates the app's 2 MiB avatar uploads, 3 MiB profile JSON, and 256 KiB webhook limit. Cold starts may add database and index-check latency. Rate limits and concurrency counters are per instance, and each warm server instance maintains its own pool. For hosted Stripe, configure `POST /api/webhooks/stripe` on the final API origin using that endpoint's signing secret and the four Checkout events supported by the app. Funding totals exclude pending payments and represent gross verified payments before refunds. Live provider verification is pending.

## Location data

District and upazila data comes from [Bangladesh GeoCode by Nuhil Mehdy and contributors](https://github.com/nuhil/bangladesh-geocode/tree/c4b950b5cd2a65d42d75b12f7fad459e12777df6). This snapshot keeps the original IDs, district relationships, and English names. It incorporates Bangladesh Bureau of Statistics data through the [Bangladesh COD-AB dataset](https://data.humdata.org/dataset/cod-ab-bgd) under [CC BY-IGO](https://creativecommons.org/licenses/by-igo/). The source repository's MIT notice is in [src/data/LICENSE](src/data/LICENSE).
