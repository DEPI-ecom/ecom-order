# ecom-order

Marketly Order microservice. Implements customer checkout orchestration, order snapshots, order history/details/status, `/health`, and `/metrics`.

## Requirements

- Node.js 22+
- PostgreSQL database `orders_db`
- Running Cart, User, Catalog, and Payment services matching the internal endpoints in `API_doc.md`

## Install and configure

```bash
cp .env.example .env
npm install
npx prisma generate
npx prisma migrate deploy
npm run dev
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp` if needed. Edit `.env` before starting. `JWT_SECRET` must match the secret used by the User service to sign customer JWTs. Set service URLs to reachable host ports for local development, or Docker service DNS names inside Compose.

The database must already exist. Example using psql:

```sql
CREATE DATABASE orders_db;
```

## Endpoints

All `/orders` endpoints require `Authorization: Bearer <accessToken>`.

- `POST /orders/checkout` requires `Idempotency-Key` and JSON `{ "addressId": "<uuid>", "mockPaymentOutcome": "SUCCESS" }` (or `FAILURE`).
- `GET /orders?page=1&limit=12&status=PAID`
- `GET /orders/:orderId`
- `GET /orders/:orderId/status`
- `GET /health`
- `GET /metrics` (keep internal; do not expose publicly)

The gateway should proxy public `/api/orders/*` to this service's `/orders/*`.

## Internal dependencies expected

- Cart: `GET /internal/cart`, `DELETE /internal/cart`
- User: `GET /internal/users/:userId/addresses/:addressId`
- Catalog: `POST /internal/stock/validate`, `POST /internal/stock/confirm`
- Payment: `POST /internal/payments/mock`

The customer JWT is forwarded to Cart, User, and Catalog. Payment is called service-to-service without a customer token.

## Quick checks

```bash
curl http://localhost:3005/health
curl http://localhost:3005/metrics
```

Checkout example:

```bash
curl -X POST http://localhost:3005/orders/checkout \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN" \
  -H "Idempotency-Key: checkout-001" \
  -H "Content-Type: application/json" \
  -d '{"addressId":"00000000-0000-4000-8000-000000000001","mockPaymentOutcome":"SUCCESS"}'
```

## Important prototype limitations

- Checkout uses synchronous HTTP calls, not a distributed transaction. A crash after creating the order can leave `PENDING_PAYMENT` for manual/retry handling.
- Stock confirmation happens after mock payment succeeds. If confirmation fails, the service does not mark the order `PAID`; however, the mock payment may already be recorded as successful. A production system needs a compensation/reconciliation workflow.
- The catalog `/internal/stock/confirm` request body is not fully specified in the supplied API contract. This implementation sends `{ "orderId", "items": [{ "productId", "quantity" }] }`; align the Catalog service to this shape.
- Retry-payment on an existing failed order is not implemented. The API plan allows retaining the cart and retrying checkout, but the idempotency key must be new for a new checkout attempt.
- Currency defaults to `USD` because that is what the API examples use. Confirm one project-wide currency before demoing.
