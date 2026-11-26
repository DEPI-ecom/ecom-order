import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { checkout, getOrders, getOrderById, getOrderStatusById } from '../controllers/order.controller.js';

const router = Router();
router.use(requireAuth);
router.post('/checkout', checkout);
router.get('/', getOrders);
router.get('/:orderId/status', getOrderStatusById);
router.get('/:orderId', getOrderById);
export default router;
