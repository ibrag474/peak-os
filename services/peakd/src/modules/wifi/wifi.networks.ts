import type { Network } from '@peak-os/contracts';

export function sortNetworks(networks: Network[]): Network[] {
  return [...networks].sort((a, b) => b.signal - a.signal || a.id.localeCompare(b.id));
}
