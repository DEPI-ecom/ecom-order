import { env } from '../config/env.js';
import { internalClient, unwrap, dependencyError } from './http.js';

export async function validateStock(items, token) {
  try {
    const response = await internalClient(env.CATALOG_SERVICE_URL, token)
      .post('/internal/stock/validate', { items });
    return unwrap(response);
  } catch (error) {
    if (error.response?.status === 409) {
      const e = new Error(error.response.data?.error?.message || 'Insufficient stock.');
      e.statusCode = 409; e.code = 'INSUFFICIENT_STOCK'; throw e;
    }
    throw dependencyError(error, 'Catalog');
  }
}

export async function confirmStock(orderId, items, token) {
  try {
    await internalClient(env.CATALOG_SERVICE_URL, token)
      .post('/internal/stock/confirm', { orderId, items });
  } catch (error) {
    if (error.response?.status === 409) {
      const e = new Error(error.response.data?.error?.message || 'Stock could not be confirmed.');
      e.statusCode = 409; e.code = 'INSUFFICIENT_STOCK'; throw e;
    }
    throw dependencyError(error, 'Catalog');
  }
}
