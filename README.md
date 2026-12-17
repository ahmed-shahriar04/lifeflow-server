# LifeFlow API

Express and MongoDB foundation for the LifeFlow blood donation application.

## Local development

Run `npm ci` and `npm run dev` from this directory. Development can start without MongoDB. To enable the database, copy `.env.example` to `.env` and set `MONGODB_URI` to an authorized MongoDB connection string. `MONGODB_DB_NAME` defaults to `lifeflow`. Set `CLIENT_URL` to a comma-separated list of HTTP(S) client origins when the client runs outside the default local origin. `PORT` defaults to `5000`. In production, use `NODE_ENV=production` and `npm start`. When MongoDB is configured, startup requires a working connection and permission to initialize application indexes.

Run `npm test` for the backend foundation tests. The tests use an isolated loopback listener for the unreachable-database case and disregard local MongoDB credentials.

- `GET /api/health` reports HTTP liveness.
- `GET /api/health/ready` returns 200 for a ready database or 503 when unavailable.
- `GET /api/locations/districts` lists districts.
- `GET /api/locations/upazilas?districtId=...` lists upazilas for a district.

## Collection plan

- Better Auth will manage its own user, session, account, and verification collections in Phase 03, plus JWKS if the JWT plugin requires it. Confirm collection names, field mappings, and user ID types when wiring the adapter. The user record will carry name, email, image, blood group, district and upazila IDs, role, status, and creation/update timestamps. Registration defaults to donor and active. Public registration cannot set role or status, and ordinary profile updates cannot change email, role, or status.
- `donationRequests` will hold requester and donor IDs, recipient name, district and upazila IDs, hospital, address, blood group, local donation date and time, request message, status, and creation/update timestamps. The initial status is pending and the donor ID starts null. Store and validate `YYYY-MM-DD` and `HH:mm` as local values in `Asia/Dhaka`. Use explicit zone conversion when an instant is needed and persist creation/update timestamps as BSON dates. Resolve requester and donor display details through authorized user lookups.
- `fundings` will hold user ID, integer minor-unit amount, currency, payment provider, reference, status, and creation/paid timestamps. The funding phase will choose the provider, currency, and provider-specific fields.

Startup creates named indexes for chronological donation and funding listings, donations by requester or status, and unique nonempty funding references within each provider. Search and user-specific funding indexes can follow the corresponding queries.

## Location data

District and upazila data comes from [Bangladesh GeoCode by Nuhil Mehdy and contributors](https://github.com/nuhil/bangladesh-geocode/tree/c4b950b5cd2a65d42d75b12f7fad459e12777df6). This snapshot keeps the original IDs, district relationships, and English names. The repository incorporates names from the Bangladesh Bureau of Statistics through the [Bangladesh COD-AB dataset](https://data.humdata.org/dataset/cod-ab-bgd), attributed under [CC BY-IGO](https://creativecommons.org/licenses/by/3.0/igo/). The source repository's MIT notice is included in [src/data/LICENSE](src/data/LICENSE).
