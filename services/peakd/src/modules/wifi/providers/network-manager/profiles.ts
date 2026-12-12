import { z } from 'zod';
import { ApiError } from '../../../../errors.ts';
import { startHelper } from './activation.ts';

const rawProfile = z.strictObject({
  uuid: z.uuid(),
  ssid: z.array(z.number().int().min(0).max(255)).min(1).max(32),
  security: z.enum(['open', 'wpa2-personal', 'wpa3-personal']),
  autoConnect: z.boolean(),
});
export type RawProfile = z.infer<typeof rawProfile>;

const failure = z.strictObject({
  status: z.literal('failed'),
  code: z.enum(['PROFILE_DENIED', 'PROFILE_FAILED', 'PROFILE_NOT_FOUND', 'PROFILE_CHANGED']),
});

type ActiveProfile = { uuid: string; device: string; active: string };
type ProfileCommand = 'list' | 'remember' | 'update' | 'forget' | 'disconnect';

async function run<T extends z.ZodType>(
  command: ProfileCommand,
  request: object,
  result: T,
  signal: AbortSignal,
) {
  const child = startHelper([command], AbortSignal.any([signal, AbortSignal.timeout(5000)]));
  const output = await new Promise<string>((resolve, reject) => {
    let output = '';
    function failed() {
      reject(new ApiError('PROFILE_FAILED', 503));
    }
    child.once('error', failed);
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data: string) => {
      output += data;
      if (output.length > 128 * 1024) {
        child.kill();
        failed();
      }
    });
    child.once('close', (code) => {
      if (code === 0) resolve(output);
      else failed();
    });
    child.stdin.end(JSON.stringify(request) + '\n');
  });
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    throw new ApiError('PROFILE_FAILED', 503);
  }
  const rejected = failure.safeParse(value);
  if (rejected.success) {
    const { code } = rejected.data;
    const status = {
      PROFILE_DENIED: 403,
      PROFILE_FAILED: 503,
      PROFILE_NOT_FOUND: 404,
      PROFILE_CHANGED: 409,
    };
    throw new ApiError(code, status[code]);
  }
  const reply = z.strictObject({ status: z.literal('ok'), result: z.unknown() }).safeParse(value);
  const parsed = result.safeParse(reply.success ? reply.data.result : undefined);
  if (!parsed.success) throw new ApiError('PROFILE_FAILED', 503);
  return parsed.data;
}

export const networkManagerProfiles = {
  list: (signal: AbortSignal) => run('list', {}, z.array(rawProfile).max(256), signal),
  remember: (profile: ActiveProfile, signal: AbortSignal) =>
    run('remember', profile, z.null(), signal),
  update: (uuid: string, autoConnect: boolean, signal: AbortSignal) =>
    run('update', { uuid, autoConnect }, z.null(), signal),
  forget: (uuid: string, signal: AbortSignal) => run('forget', { uuid }, z.null(), signal),
  disconnect: (profile: ActiveProfile, signal: AbortSignal) =>
    run('disconnect', profile, z.null(), signal),
};

export type NetworkManagerProfiles = typeof networkManagerProfiles;
