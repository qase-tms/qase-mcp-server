/**
 * Counts every request to the Qase API by method, route template and status
 * class, with its time per route. Tool errors say that a call failed; these say
 * whether the Qase API was the reason, and which endpoint is slow.
 */

import type { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { getMetrics } from '../cache/index.js';
import { performance } from 'node:perf_hooks';
import { routeTemplate } from '../utils/tool-telemetry.js';

const STARTED = Symbol('upstreamStartedAt');
type Timed = InternalAxiosRequestConfig & { [STARTED]?: number };

/** The API path from the version segment on, whatever host or prefix precedes it. */
function apiPath(config: InternalAxiosRequestConfig): string {
  const url = new URL(config.url ?? '', config.baseURL ?? 'http://localhost');
  const at = url.pathname.search(/\/v\d+(?:\/|$)/);
  return at >= 0 ? url.pathname.slice(at) : url.pathname;
}

function record(config: Timed | undefined, status: number | undefined): void {
  if (!config) return;
  const route = routeTemplate(apiPath(config));
  const statusClass = status ? `${Math.floor(status / 100)}xx` : 'network';
  const metrics = getMetrics();
  metrics.incCounter('qase_mcp_upstream_requests_total', {
    method: (config.method ?? 'get').toUpperCase(),
    route,
    status_class: statusClass,
  });
  const started = config[STARTED];
  if (started !== undefined) {
    metrics.incCounter(
      'qase_mcp_upstream_duration_seconds_sum',
      { route },
      (performance.now() - started) / 1000,
    );
    metrics.incCounter('qase_mcp_upstream_duration_seconds_count', { route });
  }
}

export function attachUpstreamMetrics(instance: AxiosInstance): void {
  instance.interceptors.request.use((config: Timed) => {
    config[STARTED] = performance.now();
    return config;
  });
  instance.interceptors.response.use(
    (response) => {
      record(response.config as Timed, response.status);
      return response;
    },
    (error: AxiosError) => {
      record(error.config as Timed | undefined, error.response?.status);
      return Promise.reject(error);
    },
  );
}
