import axios from 'axios';
import { env } from '../config/env.js';

export function internalClient(baseURL, token) {
  return axios.create({
    baseURL,
    timeout: env.INTERNAL_HTTP_TIMEOUT_MS,
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
}

export function unwrap(response) {
  return response?.data?.data ?? response?.data;
}

export function dependencyError(error, dependency) {
  const wrapped = new Error(`${dependency} service is unavailable or returned an invalid response.`);
  wrapped.statusCode = 503;
  wrapped.code = 'DEPENDENCY_UNAVAILABLE';
  wrapped.cause = error;
  return wrapped;
}
