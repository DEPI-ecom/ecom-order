import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';

vi.mock('../src/config/database.js', () => ({
  prisma: { order: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() } }
}));

import { prisma } from '../src/config/database.js';
import { listOrders, getOrder, getOrderStatus, serializeOrder } from '../src/services/order.service.js';

const D = (v) => new Prisma.Decimal(v);
const fullOrder = (extra = {}) => ({
  id: 'o1', status: 'PAID', subtotal: D(21), total: D(21), currency: 'USD',
  items: [{ productId: 'p1', productName: 'Mug', unitPrice: D(10.5), quantity: 2, lineTotal: D(21) }],
  shippingRecipientName: 'Sam', shippingPhone: '1', shippingStreet: 's', shippingCity: 'c',
  shippingState: null, shippingPostalCode: null,
  paymentId: 'pay1', paymentStatus: 'SUCCEEDED', mockReference: 'ref1', paymentFailureReason: null,
  createdAt: new Date(0), updatedAt: new Date(0),
  ...extra
});

beforeEach(() => vi.resetAllMocks());

describe('listOrders', () => {
  it('paginates, scopes to user, formats totals and computes meta', async () => {
    prisma.order.count.mockResolvedValue(25);
    prisma.order.findMany.mockResolvedValue([{ id: 'o1', status: 'PAID', total: D(5), currency: 'USD', createdAt: new Date(0) }]);

    const res = await listOrders('u1', { page: 2, limit: 10, status: 'PAID' });

    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', status: 'PAID' }, skip: 10, take: 10, orderBy: { createdAt: 'desc' } })
    );
    expect(res.data[0].total).toBe('5.00');
    expect(res.meta).toEqual({ page: 2, limit: 10, total: 25, totalPages: 3 });
  });

  it('omits status filter when not provided', async () => {
    prisma.order.count.mockResolvedValue(0);
    prisma.order.findMany.mockResolvedValue([]);
    await listOrders('u1', { page: 1, limit: 12 });
    expect(prisma.order.count).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });
});

describe('getOrder', () => {
  it('returns a serialized order scoped to the user', async () => {
    prisma.order.findFirst.mockResolvedValue(fullOrder());
    const res = await getOrder('u1', 'o1');
    expect(prisma.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'o1', userId: 'u1' } }));
    expect(res.id).toBe('o1');
  });

  it('404 ORDER_NOT_FOUND when missing (or owned by someone else)', async () => {
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(getOrder('u1', 'o1')).rejects.toMatchObject({ statusCode: 404, code: 'ORDER_NOT_FOUND' });
  });
});

describe('getOrderStatus', () => {
  it('returns id, status and updatedAt', async () => {
    const updatedAt = new Date(0);
    prisma.order.findFirst.mockResolvedValue({ id: 'o1', status: 'PAID', updatedAt });
    expect(await getOrderStatus('u1', 'o1')).toEqual({ orderId: 'o1', status: 'PAID', updatedAt });
  });

  it('404 ORDER_NOT_FOUND when missing', async () => {
    prisma.order.findFirst.mockResolvedValue(null);
    await expect(getOrderStatus('u1', 'o1')).rejects.toMatchObject({ statusCode: 404, code: 'ORDER_NOT_FOUND' });
  });
});

describe('serializeOrder', () => {
  it('formats money as 2-decimal strings and nests shipping + payment', () => {
    const out = serializeOrder(fullOrder());
    expect(out.subtotal).toBe('21.00');
    expect(out.items[0]).toMatchObject({ unitPrice: '10.50', lineTotal: '21.00', quantity: 2 });
    expect(out.shippingAddress).toMatchObject({ recipientName: 'Sam', city: 'c', state: null });
    expect(out.payment).toEqual({ id: 'pay1', status: 'SUCCEEDED', mockReference: 'ref1' });
  });

  it('payment is null when none, and includes failureReason when present', () => {
    expect(serializeOrder(fullOrder({ paymentId: null })).payment).toBeNull();
    expect(serializeOrder(fullOrder({ paymentStatus: 'FAILED', paymentFailureReason: 'Declined' })).payment.failureReason)
      .toBe('Declined');
  });
});
