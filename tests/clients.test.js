import { describe, it, expect, vi, beforeEach } from 'vitest';

const http = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
vi.mock('../src/clients/http.js', async (importOriginal) => ({
  ...(await importOriginal()),
  internalClient: vi.fn(() => http)
}));

import { internalClient, unwrap, dependencyError } from '../src/clients/http.js';
import { getCustomerCart, clearCustomerCart } from '../src/clients/cart.client.js';
import { getShippingAddress } from '../src/clients/user.client.js';
import { validateStock, confirmStock } from '../src/clients/catalog.client.js';
import { createMockPayment } from '../src/clients/payment.client.js';

const axiosError = (status, data) => Object.assign(new Error('axios'), { response: status ? { status, data } : undefined });

beforeEach(() => {
  http.get.mockReset(); http.post.mockReset(); http.delete.mockReset();
  internalClient.mockClear();
});

describe('http helpers', () => {
  it('unwrap prefers response.data.data, falls back to response.data', () => {
    expect(unwrap({ data: { data: { a: 1 } } })).toEqual({ a: 1 });
    expect(unwrap({ data: { a: 1 } })).toEqual({ a: 1 });
    expect(unwrap(undefined)).toBeUndefined();
  });

  it('dependencyError builds a 503 DEPENDENCY_UNAVAILABLE with cause', () => {
    const cause = new Error('boom');
    const err = dependencyError(cause, 'Cart');
    expect(err).toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE', cause });
    expect(err.message).toContain('Cart');
  });
});

describe('cart client', () => {
  it('getCustomerCart unwraps data and forwards the token', async () => {
    http.get.mockResolvedValue({ data: { data: { items: [] } } });
    expect(await getCustomerCart('tok')).toEqual({ items: [] });
    expect(internalClient).toHaveBeenCalledWith('http://cart.test', 'tok');
    expect(http.get).toHaveBeenCalledWith('/internal/cart');
  });

  it('404 -> CART_NOT_FOUND, other errors -> DEPENDENCY_UNAVAILABLE', async () => {
    http.get.mockRejectedValueOnce(axiosError(404));
    await expect(getCustomerCart('t')).rejects.toMatchObject({ statusCode: 404, code: 'CART_NOT_FOUND' });
    http.get.mockRejectedValueOnce(axiosError());
    await expect(getCustomerCart('t')).rejects.toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('clearCustomerCart deletes, and wraps failures', async () => {
    http.delete.mockResolvedValue({});
    await clearCustomerCart('t');
    expect(http.delete).toHaveBeenCalledWith('/internal/cart');
    http.delete.mockRejectedValue(axiosError(500));
    await expect(clearCustomerCart('t')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });
});

describe('user client', () => {
  it('fetches the address by user and id', async () => {
    http.get.mockResolvedValue({ data: { data: { city: 'c' } } });
    expect(await getShippingAddress('u1', 'a1', 't')).toEqual({ city: 'c' });
    expect(http.get).toHaveBeenCalledWith('/internal/users/u1/addresses/a1');
  });

  it('404 with ADDRESS_NOT_FOUND code -> 404 ADDRESS_NOT_FOUND', async () => {
    http.get.mockRejectedValueOnce(axiosError(404, { error: { code: 'ADDRESS_NOT_FOUND' } }));
    await expect(getShippingAddress('u', 'a', 't')).rejects.toMatchObject({ statusCode: 404, code: 'ADDRESS_NOT_FOUND' });
  });

  it('other 404s and other errors -> 503 DEPENDENCY_UNAVAILABLE', async () => {
    http.get.mockRejectedValueOnce(axiosError(404)); // no error code, for example a wrong route
    await expect(getShippingAddress('u', 'a', 't')).rejects.toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    http.get.mockRejectedValueOnce(axiosError(500));
    await expect(getShippingAddress('u', 'a', 't')).rejects.toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' });
  });
});

describe('catalog client', () => {
  it('validateStock posts items and unwraps', async () => {
    http.post.mockResolvedValue({ data: { data: { valid: true } } });
    expect(await validateStock([{ productId: 'p', quantity: 1 }], 't')).toEqual({ valid: true });
    expect(http.post).toHaveBeenCalledWith('/internal/stock/validate', { items: [{ productId: 'p', quantity: 1 }] });
  });

  it('validateStock 409 -> INSUFFICIENT_STOCK with upstream message; other -> 503', async () => {
    http.post.mockRejectedValueOnce(axiosError(409, { error: { message: 'Out of mugs' } }));
    await expect(validateStock([], 't')).rejects.toMatchObject({ statusCode: 409, code: 'INSUFFICIENT_STOCK', message: 'Out of mugs' });
    http.post.mockRejectedValueOnce(axiosError(500));
    await expect(validateStock([], 't')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('confirmStock posts orderId + items; 409 -> INSUFFICIENT_STOCK; other -> 503', async () => {
    http.post.mockResolvedValueOnce({});
    await confirmStock('o1', [{ productId: 'p', quantity: 1 }], 't');
    expect(http.post).toHaveBeenCalledWith('/internal/stock/confirm', { orderId: 'o1', items: [{ productId: 'p', quantity: 1 }] });

    http.post.mockRejectedValueOnce(axiosError(409));
    await expect(confirmStock('o1', [], 't')).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK', message: 'Stock could not be confirmed.' });
    http.post.mockRejectedValueOnce(axiosError());
    await expect(confirmStock('o1', [], 't')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });
});

describe('payment client', () => {
  it('posts the payload without a token and unwraps', async () => {
    http.post.mockResolvedValue({ data: { data: { id: 'pay1' } } });
    expect(await createMockPayment({ orderId: 'o1' })).toEqual({ id: 'pay1' });
    expect(internalClient).toHaveBeenCalledWith('http://payment.test');
    expect(http.post).toHaveBeenCalledWith('/internal/payments/mock', { orderId: 'o1' });
  });

  it('wraps failures', async () => {
    http.post.mockRejectedValue(axiosError(500));
    await expect(createMockPayment({})).rejects.toMatchObject({ statusCode: 503, code: 'DEPENDENCY_UNAVAILABLE' });
  });
});
