import { env } from '../config/env.js';
import { internalClient, unwrap, dependencyError } from './http.js';

export async function getCustomerCart(token) {
  try {
    const response = await internalClient(env.CART_SERVICE_URL, token).get('/internal/cart');
    return unwrap(response);
  } catch (error) {
    if (error.response?.status === 404) {
      const e = new Error('Cart was not found.'); e.statusCode = 404; e.code = 'CART_NOT_FOUND'; throw e;
    }
    throw dependencyError(error, 'Cart');
  }
}

export async function clearCustomerCart(token) {
  try {
    await internalClient(env.CART_SERVICE_URL, token).delete('/internal/cart');
  } catch (error) {
    throw dependencyError(error, 'Cart');
  }
}
