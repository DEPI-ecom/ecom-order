import { env } from '../config/env.js';
import { internalClient, unwrap, dependencyError } from './http.js';

export async function getShippingAddress(userId, addressId, token) {
  try {
    const response = await internalClient(env.USER_SERVICE_URL, token)
      .get(`/internal/users/${userId}/addresses/${addressId}`);
    return unwrap(response);
  } catch (error) {
    if (error.response?.status === 404 && error.response.data?.error?.code === 'ADDRESS_NOT_FOUND') {
      const e = new Error('Shipping address was not found.'); e.statusCode = 404; e.code = 'ADDRESS_NOT_FOUND'; throw e;
    }
    throw dependencyError(error, 'User');
  }
}
