import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';

vi.mock('../src/config/database.js', () => ({ prisma: { order: {} } }));
vi.mock('../src/services/checkout.service.js', () => ({ checkout: vi.fn() }));
vi.mock('../src/services/order.service.js', async (importOriginal) => ({
  ...(await importOriginal()), // keeps the real serializeOrder
  listOrders: vi.fn(), getOrder: vi.fn(), getOrderStatus: vi.fn()
}));

import app from '../src/app.js';
import { checkout } from '../src/services/checkout.service.js';
import { listOrders, getOrder, getOrderStatus } from '../src/services/order.service.js';

const D = (v) => new Prisma.Decimal(v);
const UUID = '3f2b8c1e-5d4a-4b7e-9a1c-0d2e4f6a8b10';
const token = jwt.sign({ sub: 'u1', role: 'customer' }, process.env.JWT_SECRET);
const auth = { Authorization: `Bearer ${token}` };
const order = {
  id: UUID, status: 'PAID', subtotal: D(21), total: D(21), currency: 'USD', items: [],
  paymentId: null, createdAt: new Date(0), updatedAt: new Date(0)
};
const body = { addressId: UUID, mockPaymentOutcome: 'SUCCESS' };
const post = (b = body, headers = { 'Idempotency-Key': 'k1' }) =>
  request(app).post('/orders/checkout').set(auth).set(headers).send(b);

beforeEach(() => vi.resetAllMocks());

describe('infra routes', () => {
  it('GET /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'ecom-order' });
  });

  it('GET /metrics exposes prometheus text', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('http_requests_total');
  });

  it('unknown route -> 404 NOT_FOUND', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('echoes a provided X-Request-Id and generates one otherwise', async () => {
    expect((await request(app).get('/health').set('x-request-id', 'abc')).headers['x-request-id']).toBe('abc');
    expect((await request(app).get('/health')).headers['x-request-id']).toBeTruthy();
  });
});

describe('auth', () => {
  it('401 without a token', async () => {
    const res = await request(app).get('/orders');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('401 with an invalid token', async () => {
    expect((await request(app).get('/orders').set('Authorization', 'Bearer garbage')).status).toBe(401);
  });

  it('401 when the token has no subject', async () => {
    const noSub = jwt.sign({ role: 'customer' }, process.env.JWT_SECRET);
    expect((await request(app).get('/orders').set('Authorization', `Bearer ${noSub}`)).status).toBe(401);
  });
});

describe('POST /orders/checkout', () => {
  it('201 for a new order and passes user, token, body and key to the service', async () => {
    checkout.mockResolvedValue({ order, payment: { id: 'pay1', status: 'SUCCEEDED' }, replayed: false });
    const res = await post();
    expect(res.status).toBe(201);
    expect(res.body.data.order.total).toBe('21.00');
    expect(res.body.data.payment.id).toBe('pay1');
    expect(checkout).toHaveBeenCalledWith({ userId: 'u1', token, ...body, idempotencyKey: 'k1' });
  });

  it('200 for a replayed request', async () => {
    checkout.mockResolvedValue({ order, payment: null, replayed: true });
    expect((await post()).status).toBe(200);
  });

  it('400 VALIDATION_ERROR for a bad body, with field details', async () => {
    const res = await post({ addressId: 'not-a-uuid', mockPaymentOutcome: 'MAYBE' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d) => d.field).sort()).toEqual(['addressId', 'mockPaymentOutcome']);
    expect(checkout).not.toHaveBeenCalled();
  });

  it('400 when Idempotency-Key is missing or longer than 128 chars', async () => {
    for (const headers of [{}, { 'Idempotency-Key': 'x'.repeat(129) }]) {
      const res = await post(body, headers);
      expect(res.status).toBe(400);
      expect(res.body.error.details[0].field).toBe('Idempotency-Key');
    }
  });

  it('maps service errors (409 INSUFFICIENT_STOCK) to the error envelope', async () => {
    checkout.mockRejectedValue(Object.assign(new Error('Insufficient stock for product p1.'), { statusCode: 409, code: 'INSUFFICIENT_STOCK' }));
    const res = await post();
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('hides internal error details on 500', async () => {
    checkout.mockRejectedValue(new Error('secret db detail'));
    const res = await post();
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('secret db detail');
  });
});

describe('GET /orders', () => {
  it('applies defaults and returns the service result', async () => {
    listOrders.mockResolvedValue({ data: [], meta: { page: 1, limit: 12, total: 0, totalPages: 0 } });
    const res = await request(app).get('/orders').set(auth);
    expect(res.status).toBe(200);
    expect(listOrders).toHaveBeenCalledWith('u1', { page: 1, limit: 12 });
  });

  it('coerces query params and passes the status filter', async () => {
    listOrders.mockResolvedValue({ data: [], meta: {} });
    await request(app).get('/orders?page=2&limit=5&status=PAID').set(auth);
    expect(listOrders).toHaveBeenCalledWith('u1', { page: 2, limit: 5, status: 'PAID' });
  });

  it.each(['limit=51', 'page=0', 'status=BOGUS'])('400 for invalid query (%s)', async (q) => {
    const res = await request(app).get(`/orders?${q}`).set(auth);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /orders/:orderId and /status', () => {
  it('200 returns the order', async () => {
    getOrder.mockResolvedValue({ id: UUID });
    const res = await request(app).get(`/orders/${UUID}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ id: UUID });
    expect(getOrder).toHaveBeenCalledWith('u1', UUID);
  });

  it('200 returns the status', async () => {
    getOrderStatus.mockResolvedValue({ orderId: UUID, status: 'PAID' });
    const res = await request(app).get(`/orders/${UUID}/status`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('PAID');
  });

  it('400 for a non-uuid id on both routes', async () => {
    expect((await request(app).get('/orders/123').set(auth)).status).toBe(400);
    expect((await request(app).get('/orders/123/status').set(auth)).status).toBe(400);
  });

  it('404 ORDER_NOT_FOUND is passed through', async () => {
    getOrder.mockRejectedValue(Object.assign(new Error('Order was not found.'), { statusCode: 404, code: 'ORDER_NOT_FOUND' }));
    const res = await request(app).get(`/orders/${UUID}`).set(auth);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
  });
});
