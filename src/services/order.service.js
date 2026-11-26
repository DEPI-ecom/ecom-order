import { prisma } from '../config/database.js';

export async function listOrders(userId, { page, limit, status }) {
  const where = { userId, ...(status ? { status } : {}) };
  const [total, data] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      select: { id: true, status: true, total: true, currency: true, createdAt: true }
    })
  ]);
  return {
    data: data.map((order) => ({ ...order, total: order.total.toFixed(2) })),
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
}

export async function getOrder(userId, orderId) {
  const order = await prisma.order.findFirst({ where: { id: orderId, userId }, include: { items: true } });
  if (!order) {
    const error = new Error('Order was not found.'); error.statusCode = 404; error.code = 'ORDER_NOT_FOUND'; throw error;
  }
  return serializeOrder(order);
}

export async function getOrderStatus(userId, orderId) {
  const order = await prisma.order.findFirst({ where: { id: orderId, userId }, select: { id: true, status: true, updatedAt: true } });
  if (!order) {
    const error = new Error('Order was not found.'); error.statusCode = 404; error.code = 'ORDER_NOT_FOUND'; throw error;
  }
  return { orderId: order.id, status: order.status, updatedAt: order.updatedAt };
}

export function serializeOrder(order) {
  return {
    id: order.id,
    status: order.status,
    subtotal: order.subtotal.toFixed(2),
    total: order.total.toFixed(2),
    currency: order.currency,
    items: order.items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      unitPrice: item.unitPrice.toFixed(2),
      quantity: item.quantity,
      lineTotal: item.lineTotal.toFixed(2)
    })),
    shippingAddress: {
      recipientName: order.shippingRecipientName,
      phone: order.shippingPhone,
      addressLine: order.shippingAddressLine,
      city: order.shippingCity,
      postalCode: order.shippingPostalCode,
      country: order.shippingCountry
    },
    payment: order.paymentId ? {
      id: order.paymentId,
      status: order.paymentStatus,
      mockReference: order.mockReference,
      ...(order.paymentFailureReason ? { failureReason: order.paymentFailureReason } : {})
    } : null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt
  };
}
