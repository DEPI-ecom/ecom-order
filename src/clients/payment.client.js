import { env } from '../config/env.js';
import { internalClient, unwrap, dependencyError } from './http.js';

export async function createMockPayment(payload) {
  try {
    const response = await internalClient(env.PAYMENT_SERVICE_URL).post('/internal/payments/mock', payload);
    return unwrap(response);
  } catch (error) {
    throw dependencyError(error, 'Payment');
  }
}
