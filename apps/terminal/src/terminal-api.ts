import { TERMINAL_API, terminalChallenge } from '@peak-os/contracts';

export async function connectTerminal(signal: AbortSignal) {
  const init: RequestInit = {
    method: 'POST',
    signal,
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
  };
  const challengeResponse = await fetch(TERMINAL_API + '/challenge', init);
  if (!challengeResponse.ok) throw new Error('The active Peak desktop login is required.');
  const { challenge } = terminalChallenge.parse(await challengeResponse.json());
  const session = await fetch(TERMINAL_API + '/session', {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Peak-Terminal-Challenge': challenge,
    },
    body: JSON.stringify({ challenge }),
  });
  if (!session.ok) throw new Error('Open Terminal from the Peak dock in an active desktop login.');
  signal.throwIfAborted();
  const url = new URL(TERMINAL_API + '/stream', location.origin);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  return socket;
}
