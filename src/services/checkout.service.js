import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { getCustomerCart, clearCustomerCart } from '../clients/cart.client.js';
import { getShippingAddress } from '../clients/user.client.js';
import { validateStock, confirmStock } from '../clients/catalog.client.js';
import { createMockPayment } from '../clients/payment.client.js';

const fail = (message, statusCode, code) => Object.assign(new Error(message), { statusCode, code });
const money = (value) => new Prisma.Decimal(value).toDecimalPlaces(2);
const decimalString = (value) => new Prisma.Decimal(value).toFixed(2);

function normalizeCart(cart) {
  const rawItems = cart?.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) throw fail('Cart is empty.', 409, 'EMPTY_CART');
  return rawItems.map((item) => {
    const productId = item.productId || item.product?.id;
    const quantity = Number(item.quantity);
    if (!productId || !Number.isInteger(quantity) || quantity < 1) {
      throw fail('Cart contains an invalid item.', 400, 'INVALID_CART');
    }
    return { productId, quantity };
  });
}

function addressSnapshot(address) {
  const source = address?.address || address;
  const snapshot = {
    recipientName: source?.recipientName,
    phone: source?.phone,
    addressLine: source?.addressLine,
    city: source?.city,
    postalCode: source?.postalCode ?? '',
    country: source?.country
  };
  if (!snapshot.recipientName || !snapshot.phone || !snapshot.addressLine || !snapshot.city || !snapshot.country) {
    throw fail('User service returned an incomplete shipping address.', 503, 'INVALID_DEPENDENCY_RESPONSE');
  }
  return snapshot;
}

function normalizeValidatedItems(validation, requestedItems) {
  if (validation?.valid !== true || !Array.isArray(validation.items)) {
    throw fail('Catalog could not validate cart items.', 409, 'INSUFFICIENT_STOCK');
  }
  const byId = new Map(validation.items.map((item) => [item.productId, item]));
  return requestedItems.map((requested) => {
    const current = byId.get(requested.productId);
    if (!current || Number(current.availableQuantity) < requested.quantity) {
      throw fail(`Insufficient stock for product ${requested.productId}.`, 409, 'INSUFFICIENT_STOCK');
    }
    const unitPrice = money(current.unitPrice);
    if (unitPrice.isNegative()) throw fail('Catalog returned an invalid product price.', 503, 'INVALID_DEPENDENCY_RESPONSE');
    return {
      productId: requested.productId,
      productName: current.name || 'Product',
      quantity: requested.quantity,
      unitPrice,
      lineTotal: unitPrice.mul(requested.quantity)
    };
  });
}

function orderInclude() { return { items: true }; }

export async function checkout({ userId, token, addressId, mockPaymentOutcome, idempotencyKey }) {
  const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: orderInclude() });
  if (existing) {
    if (existing.userId !== userId) throw fail('Idempotency key is already used by another customer.', 409, 'IDEMPOTENCY_CONFLICT');
    return { order: existing, payment: paymentFromOrder(existing), replayed: true };
  }

  const cart = await getCustomerCart(token);
  const requestedItems = normalizeCart(cart);
  const [address, validation] = await Promise.all([
    getShippingAddress(userId, addressId, token),
    validateStock(requestedItems, token)
  ]);
  const shipping = addressSnapshot(address);
  const items = normalizeValidatedItems(validation, requestedItems);
  const subtotal = items.reduce((sum, item) => sum.add(item.lineTotal), new Prisma.Decimal(0));
  const currency = env.DEFAULT_CURRENCY.toUpperCase();

  let order;
  try {
    order = await prisma.order.create({
      data: {
        userId,
        status: 'PENDING_PAYMENT',
        subtotal,
        total: subtotal,
        currency,
        idempotencyKey,
        addressId,
        shippingRecipientName: shipping.recipientName,
        shippingPhone: shipping.phone,
        shippingAddressLine: shipping.addressLine,
        shippingCity: shipping.city,
        shippingPostalCode: shipping.postalCode,
        shippingCountry: shipping.country,
        items: { create: items.map((item) => ({
          productId: item.productId,
          productName: item.productName,
          unitPrice: item.unitPrice,
          quantity: item.quantity,
          lineTotal: item.lineTotal
        })) }
      },
      include: orderInclude()
    });
  } catch (error) {
    if (error.code === 'P2002') {
      const duplicate = await prisma.order.findUnique({ where: { idempotencyKey }, include: orderInclude() });
      if (duplicate?.userId === userId) return { order: duplicate, payment: paymentFromOrder(duplicate), replayed: true };
      throw fail('Idempotency key conflict.', 409, 'IDEMPOTENCY_CONFLICT');
    }
    throw error;
  }

  // Payment is deliberately a mock service. No card details are collected.
  const payment = await createMockPayment({
    orderId: order.id,
    userId,
    amount: decimalString(subtotal),
    currency,
    outcome: mockPaymentOutcome
  });

  const paymentStatus = payment.status;
  if (paymentStatus === 'FAILED') {
    order = await prisma.order.update({
      where: { id: order.id },
      data: {
        status: 'PAYMENT_FAILED', paymentId: payment.id,
        paymentStatus: 'FAILED', mockReference: payment.mockReference,
        paymentFailureReason: payment.failureReason || 'Simulated payment failure'
      }, include: orderInclude()
    });
    return { order, payment, replayed: false };
  }
  if (paymentStatus !== 'SUCCEEDED') {
    throw fail('Payment service returned an unexpected status.', 503, 'INVALID_DEPENDENCY_RESPONSE');
  }

  // Persist the successful mock payment before stock confirmation so a failure
  // remains visible for manual reconciliation instead of losing the payment record.
  order = await prisma.order.update({
    where: { id: order.id },
    data: { paymentId: payment.id, paymentStatus: 'SUCCEEDED', mockReference: payment.mockReference },
    include: orderInclude()
  });
  // If stock confirmation fails, leave the order PENDING_PAYMENT and return an
  // error rather than incorrectly marking it PAID. Reconciliation is manual.
  await confirmStock(order.id, requestedItems, token);
  order = await prisma.order.update({
    where: { id: order.id },
    data: { status: 'PAID' },
    include: orderInclude()
  });
  await clearCustomerCart(token);
  return { order, payment, replayed: false };
}

function paymentFromOrder(order) {
  if (!order.paymentId) return null;
  return {
    id: order.paymentId,
    status: order.paymentStatus,
    mockReference: order.mockReference,
    ...(order.paymentFailureReason ? { failureReason: order.paymentFailureReason } : {})
  };
}
