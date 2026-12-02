/**
 * A 404 from the framework's router — the host serves no such endpoint, as an
 * older self-hosted Qase without API v2 would. A missing run or project is also
 * a 404, but with `errorMessage`, and must surface as an error.
 */
export function isRouteMissing(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { message?: unknown } } })
    ?.response;
  const message = response?.data?.message;
  return (
    response?.status === 404 &&
    typeof message === 'string' &&
    /^The route .* could not be found\.?$/.test(message)
  );
}

/** Call API v2; on a host that serves no such endpoint, make the same call through v1. */
export async function withV1Fallback<T>(v2: () => Promise<T>, v1: () => Promise<T>): Promise<T> {
  try {
    return await v2();
  } catch (error) {
    if (!isRouteMissing(error)) throw error;
    return v1();
  }
}
