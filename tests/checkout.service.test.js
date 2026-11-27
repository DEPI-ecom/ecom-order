import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

vi.mock('../src/config/database.js', () => ({
    prisma: { order: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() } }
}));
vi.mock('../src/clients/cart.client.js', () => ({ getCustomerCart: vi.fn(), clearCustomerCart: vi.fn() }));
vi.mock('../src/clients/user.client.js', () => ({ getShippingAddress: vi.fn() }));
vi.mock('../src/clients/catalog.client.js', () => ({ validateStock: vi.fn(), confirmStock: vi.fn() }));
vi.mock('../src/clients/payment.client.js', () => ({ createMockPayment: vi.fn() }));

import { prisma } from '../src/config/database.js';
import { getCustomerCart, clearCustomerCart } from '../src/clients/cart.client.js';
import { getShippingAddress } from '../src/clients/user.client.js';
import { validateStock, confirmStock } from '../src/clients/catalog.client.js';
import { createMockPayment } from '../src/clients/payment.client.js';
import { checkout } from '../src/services/checkout.service.js';

const input = { userId: 'u1', token: 'tok', addressId: 'a1', mockPaymentOutcome: 'SUCCESS', idempotencyKey: 'k1' };
const hash = (addressId, outcome) =>
    createHash('sha256').update(JSON.stringify([addressId, outcome])).digest('hex');
const baseOrder = { id: 'o1', userId: 'u1', status: 'PENDING_PAYMENT', items: [] };
const okPayment = { id: 'pay1', status: 'SUCCEEDED', mockReference: 'ref1' };

beforeEach(() => {
    vi.resetAllMocks();
    prisma.order.findUnique.mockResolvedValue(null);
    prisma.order.create.mockResolvedValue(baseOrder);
    prisma.order.update.mockImplementation(async ({ data }) => ({ ...baseOrder, ...data }));
    getCustomerCart.mockResolvedValue({ items: [{ productId: 'p1', quantity: 2 }] });
    getShippingAddress.mockResolvedValue({ recipientName: 'Sam', phone: '123', street: '1 Main', city: 'Cairo' });
    validateStock.mockResolvedValue({
        valid: true,
        items: [{ productId: 'p1', name: 'Mug', unitPrice: '10.50', availableQuantity: 5 }]
    });
    createMockPayment.mockResolvedValue(okPayment);
});

describe('checkout - happy path', () => {
    it('creates, pays, confirms stock, marks PAID and clears the cart', async () => {
        const result = await checkout(input);

        const created = prisma.order.create.mock.calls[0][0].data;
        expect(created.subtotal.toFixed(2)).toBe('21.00');
        expect(created.status).toBe('PENDING_PAYMENT');
        expect(created.currency).toBe('USD');
        expect(created.shippingCity).toBe('Cairo');
        expect(created.shippingState).toBeNull();
        expect(created.items.create[0]).toMatchObject({ productId: 'p1', quantity: 2, productName: 'Mug' });

        expect(createMockPayment).toHaveBeenCalledWith(
            expect.objectContaining({ orderId: 'o1', amount: '21.00', currency: 'USD', outcome: 'SUCCESS' })
        );
        expect(confirmStock).toHaveBeenCalledWith('o1', [{ productId: 'p1', quantity: 2 }], 'tok');
        expect(clearCustomerCart).toHaveBeenCalledWith('tok');
        expect(result.replayed).toBe(false);
        expect(result.order.status).toBe('PAID');
        expect(result.payment).toBe(okPayment);
    });

    it('accepts cart items shaped as { product: { id } }', async () => {
        getCustomerCart.mockResolvedValue({ items: [{ product: { id: 'p1' }, quantity: 1 }] });
        await checkout(input);
        expect(validateStock).toHaveBeenCalledWith([{ productId: 'p1', quantity: 1 }], 'tok');
    });

    it('accepts an address wrapped as { address: {...} }', async () => {
        getShippingAddress.mockResolvedValue({
            address: { recipientName: 'Sam', phone: '1', street: 's', city: 'c', state: 'G', postalCode: '123' }
        });
        await checkout(input);
        expect(prisma.order.create.mock.calls[0][0].data).toMatchObject({ shippingState: 'G', shippingPostalCode: '123' });
    });
});

describe('checkout - validation failures (nothing is persisted)', () => {
    const expectFail = async (statusCode, code) => {
        await expect(checkout(input)).rejects.toMatchObject({ statusCode, code });
        expect(prisma.order.create).not.toHaveBeenCalled();
        expect(createMockPayment).not.toHaveBeenCalled();
    };

    it('empty cart -> 409 EMPTY_CART', async () => {
        getCustomerCart.mockResolvedValue({ items: [] });
        await expectFail(409, 'EMPTY_CART');
    });

    it('invalid cart item -> 400 INVALID_CART', async () => {
        getCustomerCart.mockResolvedValue({ items: [{ productId: 'p1', quantity: 0 }] });
        await expectFail(400, 'INVALID_CART');
    });

    it('catalog says invalid -> 409 INSUFFICIENT_STOCK', async () => {
        validateStock.mockResolvedValue({ valid: false });
        await expectFail(409, 'INSUFFICIENT_STOCK');
    });

    it('not enough available quantity -> 409 INSUFFICIENT_STOCK', async () => {
        validateStock.mockResolvedValue({
            valid: true, items: [{ productId: 'p1', unitPrice: '1', availableQuantity: 1 }]
        });
        await expectFail(409, 'INSUFFICIENT_STOCK');
    });

    it('negative price -> 503 INVALID_DEPENDENCY_RESPONSE', async () => {
        validateStock.mockResolvedValue({
            valid: true, items: [{ productId: 'p1', unitPrice: '-1', availableQuantity: 9 }]
        });
        await expectFail(503, 'INVALID_DEPENDENCY_RESPONSE');
    });

    it('incomplete address -> 503 INVALID_DEPENDENCY_RESPONSE', async () => {
        getShippingAddress.mockResolvedValue({ recipientName: 'Sam' });
        await expectFail(503, 'INVALID_DEPENDENCY_RESPONSE');
    });

    it('cart service error propagates', async () => {
        getCustomerCart.mockRejectedValue(
            Object.assign(new Error('down'), { statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' })
        );
        await expectFail(503, 'DEPENDENCY_UNAVAILABLE');
    });
});

describe('checkout - payment outcomes', () => {
    it('failed payment -> PAYMENT_FAILED, no stock confirm, cart kept', async () => {
        createMockPayment.mockResolvedValue({
            id: 'pay1', status: 'FAILED', mockReference: 'ref1', failureReason: 'Declined'
        });
        const result = await checkout({ ...input, mockPaymentOutcome: 'FAILURE' });

        expect(result.order.status).toBe('PAYMENT_FAILED');
        expect(result.order.paymentFailureReason).toBe('Declined');
        expect(result.replayed).toBe(false);
        expect(confirmStock).not.toHaveBeenCalled();
        expect(clearCustomerCart).not.toHaveBeenCalled();
    });

    it('failed payment without a reason uses the default message', async () => {
        createMockPayment.mockResolvedValue({ id: 'pay1', status: 'FAILED', mockReference: 'r' });
        const result = await checkout(input);
        expect(result.order.paymentFailureReason).toBe('Simulated payment failure');
    });

    it('unexpected payment status -> 503 and no stock confirm', async () => {
        createMockPayment.mockResolvedValue({ id: 'pay1', status: 'PENDING' });
        await expect(checkout(input)).rejects.toMatchObject({ statusCode: 503, code: 'INVALID_DEPENDENCY_RESPONSE' });
        expect(confirmStock).not.toHaveBeenCalled();
    });

    it('stock confirmation failure leaves order unpaid, payment recorded, cart kept', async () => {
        confirmStock.mockRejectedValue(Object.assign(new Error('no'), { statusCode: 409, code: 'INSUFFICIENT_STOCK' }));
        await expect(checkout(input)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

        const updates = prisma.order.update.mock.calls.map(([arg]) => arg.data);
        expect(updates).toHaveLength(1);
        expect(updates[0]).toMatchObject({ paymentId: 'pay1', paymentStatus: 'SUCCEEDED' });
        expect(updates.some((d) => d.status === 'PAID')).toBe(false);
        expect(clearCustomerCart).not.toHaveBeenCalled();
    });
});

describe('checkout - idempotency', () => {
    it('same key + same request replays without side effects', async () => {
        prisma.order.findUnique.mockResolvedValue({
            ...baseOrder, status: 'PAID', paymentId: 'pay1', paymentStatus: 'SUCCEEDED', mockReference: 'ref1',
            requestHash: hash('a1', 'SUCCESS')
        });
        const result = await checkout(input);

        expect(result.replayed).toBe(true);
        expect(result.payment).toEqual({ id: 'pay1', status: 'SUCCEEDED', mockReference: 'ref1' });
        expect(getCustomerCart).not.toHaveBeenCalled();
        expect(createMockPayment).not.toHaveBeenCalled();
    });

    it('replay of a failed payment includes the failure reason', async () => {
        prisma.order.findUnique.mockResolvedValue({
            ...baseOrder, paymentId: 'pay1', paymentStatus: 'FAILED', mockReference: 'r',
            paymentFailureReason: 'Declined', requestHash: hash('a1', 'SUCCESS')
        });
        const result = await checkout(input);
        expect(result.payment.failureReason).toBe('Declined');
    });

    it('replay with no payment yet returns payment: null', async () => {
        prisma.order.findUnique.mockResolvedValue({ ...baseOrder, requestHash: hash('a1', 'SUCCESS') });
        expect((await checkout(input)).payment).toBeNull();
    });

    it('same key + different request -> 409 IDEMPOTENCY_CONFLICT', async () => {
        prisma.order.findUnique.mockResolvedValue({ ...baseOrder, requestHash: hash('other', 'SUCCESS') });
        await expect(checkout(input)).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    });

    it('race (P2002 on create) returns the winner as a replay', async () => {
        prisma.order.findUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ ...baseOrder, requestHash: hash('a1', 'SUCCESS') });
        prisma.order.create.mockRejectedValue({ code: 'P2002' });

        const result = await checkout(input);
        expect(result.replayed).toBe(true);
        expect(createMockPayment).not.toHaveBeenCalled();
    });

    it('other DB errors on create are rethrown', async () => {
        prisma.order.create.mockRejectedValue(new Error('db down'));
        await expect(checkout(input)).rejects.toThrow('db down');
    });
});
