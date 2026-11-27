import { z } from 'zod';
import { checkout as runCheckout } from '../services/checkout.service.js';
import { getOrder, getOrderStatus, listOrders, serializeOrder } from '../services/order.service.js';

const externalIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid id');

const checkoutSchema = z.object({
  addressId: externalIdSchema,
  mockPaymentOutcome: z.enum(['SUCCESS', 'FAILURE'])
});

const uuidSchema = z.string().uuid();
const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
  status: z.enum(['PENDING_PAYMENT', 'PAID', 'PAYMENT_FAILED', 'CANCELLED']).optional()
});

function validationError(error) {
  const e = new Error('The request contains invalid fields.');
  e.statusCode = 400; e.code = 'VALIDATION_ERROR';
  e.details = error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message }));
  return e;
}

export async function checkout(req, res, next) {
  try {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);
    const key = req.get('Idempotency-Key')?.trim();
    if (!key || key.length > 128) {
      const e = new Error('A unique Idempotency-Key header (1-128 characters) is required.');
      e.statusCode = 400; e.code = 'VALIDATION_ERROR'; e.details = [{ field: 'Idempotency-Key', message: 'Required; maximum 128 characters.' }]; throw e;
    }
    const result = await runCheckout({
      userId: req.user.id,
      token: req.get('Authorization').slice(7),
      ...parsed.data,
      idempotencyKey: key
    });
    res.status(result.replayed ? 200 : 201).json({
      data: { order: serializeOrder(result.order), payment: result.payment }
    });
  } catch (error) { next(error); }
}

export async function getOrders(req, res, next) {
  try {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) throw validationError(parsed.error);
    const result = await listOrders(req.user.id, parsed.data);
    res.json(result);
  } catch (error) { next(error); }
}

export async function getOrderById(req, res, next) {
  try {
    const id = uuidSchema.safeParse(req.params.orderId);
    if (!id.success) throw validationError(id.error);
    res.json({ data: await getOrder(req.user.id, id.data) });
  } catch (error) { next(error); }
}

export async function getOrderStatusById(req, res, next) {
  try {
    const id = uuidSchema.safeParse(req.params.orderId);
    if (!id.success) throw validationError(id.error);
    res.json({ data: await getOrderStatus(req.user.id, id.data) });
  } catch (error) { next(error); }
}
