import {
  API,
  APP_HEADER,
  SETTINGS_APP,
  apiError,
  errorMessages,
  sessionResponse,
  type ErrorCode,
} from '@peak-os/contracts';
import type { z } from 'zod';

export class SettingsApiError extends Error {
  constructor(public readonly code: ErrorCode | 'BACKEND_UNAVAILABLE') {
    super(
      code === 'BACKEND_UNAVAILABLE'
        ? 'Settings could not reach its service. Try again.'
        : errorMessages[code],
    );
  }
}

export async function request<T extends z.ZodType>(
  path: string,
  schema: T,
  method = 'GET',
  body?: unknown,
  timeoutMs = 6000,
): Promise<z.infer<T>> {
  try {
    const response = await fetch(path, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      credentials: 'same-origin',
      cache: 'no-store',
      headers:
        method === 'GET'
          ? {}
          : {
              [APP_HEADER]: SETTINGS_APP,
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data: unknown = await response.json();
    if (!response.ok) {
      const error = apiError.safeParse(data);
      throw new SettingsApiError(error.success ? error.data.error.code : 'BACKEND_UNAVAILABLE');
    }
    const result = schema.safeParse(data);
    if (!result.success) throw new SettingsApiError('BACKEND_UNAVAILABLE');
    return result.data;
  } catch (error) {
    if (error instanceof SettingsApiError) throw error;
    throw new SettingsApiError('BACKEND_UNAVAILABLE');
  }
}

let session: Promise<unknown> | undefined;

export async function withSettingsSession<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof SettingsApiError) || error.code !== 'UNAUTHORIZED') throw error;
    session ??= request(API + '/session', sessionResponse, 'POST', {}).finally(() => {
      session = undefined;
    });
    await session;
    return run();
  }
}
