<div align="center">

<img src="assets/lifeflow-api-banner.gif" alt="LifeFlow API — animated client, server and database connection" width="100%" />

# LifeFlow API

**Every Drop, A New Hope.**

The backend powering LifeFlow's blood donation platform in Bangladesh.

[![Express](https://img.shields.io/badge/Express-API-203229?logo=express)](https://expressjs.com/)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-00684A?logo=mongodb&logoColor=white)](https://www.mongodb.com/atlas)
[![Stripe](https://img.shields.io/badge/Stripe-Test_Mode-635BFF?logo=stripe&logoColor=white)](https://stripe.com/)
[![Vercel](https://img.shields.io/badge/Vercel-Deployment-000000?logo=vercel)](https://vercel.com/)

[**Live Website**](https://lifeflowbd.vercel.app/) · [**Live API**](https://lifeflow-server-eta.vercel.app/) · [**API Health**](https://lifeflow-server-eta.vercel.app/api/health) · [**Client Repository**](https://github.com/ahmed-shahriar04/lifeflow-client)

</div>

---

## About

LifeFlow API is an Express and MongoDB service that connects the frontend to blood donation requests, donor discovery, staff operations, volunteer applications, contact messages, ImgBB uploads, Stripe funding and the LifeFlow AI assistant. Better Auth runs in the Next.js client project; Express verifies JWTs, current sessions, active accounts and route permissions.

## Quick links

| Resource | Link |
| --- | --- |
| Frontend | [LifeFlow](https://lifeflowbd.vercel.app/) |
| Backend | [API origin](https://lifeflow-server-eta.vercel.app/) |
| Health | [Liveness](https://lifeflow-server-eta.vercel.app/api/health) · [Database readiness](https://lifeflow-server-eta.vercel.app/api/health/ready) |
| Public data | [Blood requests](https://lifeflow-server-eta.vercel.app/api/donation-requests) · [Donor search API](https://lifeflow-server-eta.vercel.app/api/donors/search) |
| Source code | [Server](https://github.com/ahmed-shahriar04/lifeflow-server) · [Client](https://github.com/ahmed-shahriar04/lifeflow-client) |

## Key features

| Module | Capability |
| --- | --- |
| Blood requests | Pending directory, ownership-aware management, donor assignment and status tracking |
| Donor discovery | Opt-in profiles, blood group and location filters, pagination and limited public fields |
| Staff operations | User management, volunteer application review, request analytics and funding totals |
| Authentication | Better Auth integration, JWT verification, current session and account checks |
| Payments | Stripe Checkout, signed webhooks and verified funding history separated by mode |
| AI assistant | Gemini-powered educational blood donation chat |
| Supporting services | Contact submissions, ImgBB uploads, location data and readiness checks |

## Architecture

```mermaid
flowchart LR
    U[Browser] --> N[Next.js frontend]
    N --> A[Better Auth]
    N -->|JWT / API requests| E[Express API]
    E -->|JWKS verification| A
    A --> M[(MongoDB Atlas)]
    E --> M
    E --> I[ImgBB]
    E --> G[Gemini REST]
    E --> S[Stripe Checkout]
    S -->|Signed webhook| E
```

### Role-based access

| Role | Workspace permissions |
| --- | --- |
| Donor | Own requests, eligible donor acceptance, assigned donation history and volunteer applications |
| Volunteer | View and filter all requests, authorized status updates and staff analytics |
| Admin | User management, application review, request management and staff analytics |

Roles are checked against the current account on the server. Assessment credentials should be shared privately, never committed to this repository.

## API reference

| Method and endpoint | Access and purpose |
| --- | --- |
| `GET /api/health` | Public liveness |
| `GET /api/health/ready` | Public database readiness; HTTP 200 or 503 |
| `GET /api/locations/districts` | Public district options |
| `GET /api/locations/upazilas?districtId=...` | Public upazila options |
| `GET /api/donors/search` | Public paginated search of opted-in profiles without contact details |
| `GET /api/donation-requests` | Public pending-request summaries; signed-in actions enforce ownership and staff permissions |
| `GET /api/donation-requests/mine` | Authenticated donor's own requests with filtering and pagination |
| `GET /api/donation-requests/assigned` | Authenticated donor's assigned requests with filtering and pagination |
| `POST /api/donation-requests/:id/confirm` | Donor acceptance checks ownership, pending status, standard ABO/Rh red-cell compatibility and evaluation access |
| `GET /api/users` | Admin account management |
| `GET /api/volunteer-applications` | Admin application review |
| `GET /api/dashboard/statistics` | Staff request analytics and verified funding totals |
| `GET /api/fundings` | Authenticated verified history; staff may explicitly select `?mode=test` or `?mode=live` |
| `POST /api/fundings/checkout` | Authenticated Stripe Checkout |
| `POST /api/webhooks/stripe` | Raw-body signature verification and payment reconciliation |
| `POST /api/contact` | Contact form submission |
| `POST /api/ai/chat` | Gemini-powered educational chat |

### Donation lifecycle

```mermaid
flowchart LR
    P[Pending] -->|Eligible donor accepts| I[In Progress]
    I -->|Authorized completion| D[Done]
    I -->|Authorized cancellation| C[Canceled]
```

ABO/Rh red-cell matching is not a clinical eligibility determination. A donation centre must confirm suitability.

### Evaluation data

Use `?view=evaluation` on donor search and the public request directory to select labeled fictional records, separate from operational results. Evaluation donors can accept compatible fictional requests as evaluation assignments. Ordinary donor accounts keep their test preview local. Sample records are not genuine medical emergencies.

## Technology stack

| Layer | Packages and services |
| --- | --- |
| Runtime | Node.js 24, npm |
| API | `express`, `cors`, `helmet`, `express-rate-limit`, `dotenv` |
| Database | `mongodb` (native driver), MongoDB Atlas |
| Validation and authentication | `zod`, `jose`, Better Auth (frontend project) |
| Image processing | `sharp`, ImgBB |
| Payments | `stripe` SDK |
| AI | Gemini REST API |
| Hosting | Vercel |

## Local development

**Prerequisites:** Node.js 24, npm and a configured MongoDB database.

```sh
git clone https://github.com/ahmed-shahriar04/lifeflow-server.git
cd lifeflow-server
npm ci
```

Copy `.env.example` to `.env` and fill in the required values. Then run:

```sh
npm run dev
```

The API listens on `http://localhost:5000` by default. Start the [client](https://github.com/ahmed-shahriar04/lifeflow-client) separately. `npm start` runs the Express listener with graceful shutdown.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `CLIENT_URL` | Allowed client origin: `http://localhost:3000` locally or `https://lifeflowbd.vercel.app` in production. Separate trusted origins with commas. |
| `BETTER_AUTH_URL` | Canonical frontend origin for JWT issuer, JWKS and Stripe return URLs. |
| `MONGODB_URI`, `MONGODB_DB_NAME` | Server-side connection and database name; use the same database as the frontend, normally `lifeflow`. |
| `IMGBB_API_KEY` | Avatar upload credential. |
| `STRIPE_MODE` | Defaults to `test`. `live` requires a live key, live webhook secret and HTTPS frontend origin. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Mode-matching API key and endpoint-specific signing secret. |
| `STRIPE_MIN_AMOUNT_MINOR`, `STRIPE_MAX_AMOUNT_MINOR` | Optional USD cent bounds; defaults 100 and 100000. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini provider settings; unconfigured or unreachable Gemini returns temporary unavailability. |
| `PORT`, `NODE_ENV` | Local defaults: 5000 and development. Vercel manages its listener. |

Keep actual credentials in environment variables, not source control. Use placeholder values only in `.env.example`.

## Testing

```sh
npm test
```

For MongoDB integration tests, set `LIFEFLOW_TEST_MONGODB_URI` to an isolated loopback MongoDB instance. Staff and volunteer transaction tests require a replica set. Do not point integration tests at production.

## Deployment — Vercel & Atlas

Use the Express preset, repository root and Node.js 24.x. Vercel loads the default Express export in `app.js`. MongoDB and required indexes initialize on demand; warm runtimes reuse their connection pool.

Configure the production HTTPS origins above, scope credentials to their environment and ensure both Vercel projects can connect to Atlas. Rate-limit counters and connection pools are per running instance.

References: [Vercel environment variables](https://vercel.com/docs/environment-variables) · [Atlas IP access lists](https://www.mongodb.com/docs/atlas/security/ip-access-list/).

### Stripe webhook configuration

Endpoint: `https://lifeflow-server-eta.vercel.app/api/webhooks/stripe`

Subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`

Use a mode-matching endpoint signing secret. Funding history and totals separate test and live contributions and include verified payments before refunds. Pending payments do not count.

**Deployment scope:** Current production checkout uses Stripe test mode. Live checkout and refund reconciliation are outside the verified deployment scope. See [Stripe webhook documentation](https://docs.stripe.com/webhooks).

## Security and privacy

- JWT, current session, active account and route permission checks.
- Ownership-aware request actions and limited public donor fields.
- Environment-based credentials and trusted-origin configuration.
- Raw-body Stripe webhook signature verification.
- Clearly separated evaluation records and payment modes.

LifeFlow AI provides educational information, not personal medical advice.

## Location data and attribution

District and upazila data comes from [Bangladesh GeoCode by Nuhil Mehdy and contributors](https://github.com/nuhil/bangladesh-geocode/tree/c4b950b5cd2a65d42d75b12f7fad459e12777df6). The pinned snapshot preserves source IDs, district relationships and English names. It incorporates Bangladesh Bureau of Statistics data through the [Bangladesh COD-AB dataset](https://data.humdata.org/dataset/cod-ab-bgd) under [CC BY-IGO](https://creativecommons.org/licenses/by-igo/). The source repository's MIT notice is in [src/data/LICENSE](src/data/LICENSE).

---

<div align="center">

**LifeFlow — Every Drop, A New Hope.**

[GitHub](https://github.com/ahmed-shahriar04) · [Frontend](https://lifeflowbd.vercel.app/) · [Backend](https://github.com/ahmed-shahriar04/lifeflow-server)

</div>
