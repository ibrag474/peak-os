import { ChevronRight, Info, LockKeyhole, LockKeyholeOpen, Wifi } from 'lucide-react';
import { Button, SettingsRow, WiFiSignalIcon } from '@peak-os/ui';
import { securityNames, type Network, type Profile } from '@peak-os/contracts';
import styles from '../WifiPage.module.css';

export function NetworkRow({ network, profile, onDetails, onJoin, locked }: {
  network?: Network; profile?: Profile; locked?: boolean;
  onDetails: () => void; onJoin?: () => void;
}) {
  const identity = profile ?? network;
  if (!identity) return null;
  const { ssid, security } = identity;
  const supported = security !== 'enterprise';
  const secured = security !== 'open';
  const description = !network ? 'Out of range' : supported ? securityNames[security] : 'Enterprise sign-in unavailable';
  const icon = network ? <WiFiSignalIcon signal={network.signal} decorative size={20} /> : <Wifi size={20} aria-hidden="true" />;
  return (
    <SettingsRow className={styles.networkRow}>
      <button type="button" className={styles.networkButton} onClick={onJoin ?? onDetails}
        disabled={Boolean(onJoin) && (!supported || locked)}
        aria-label={onJoin ? `Connect to ${ssid}` : `View ${ssid}`}
        aria-describedby={`network-description-${identity.ssid.length}-${profile?.uuid ?? network?.id}`}>
        <span className={styles.networkSignal}>{icon}</span>
        <span className={styles.networkText}>
          <span className={styles.networkName} dir="auto">{ssid}</span>
          <span className={styles.meta} id={`network-description-${identity.ssid.length}-${profile?.uuid ?? network?.id}`}>
            {description}
          </span>
        </span>
      </button>
      {secured ? <LockKeyhole className={styles.lock} size={15} aria-hidden="true" /> : <LockKeyholeOpen className={styles.lock} size={15} aria-hidden="true" />}
      <Button variant="ghost" iconOnly aria-label={`Details for ${ssid}`} onClick={onDetails}>
        {profile ? <ChevronRight size={17} aria-hidden="true" /> : <Info size={17} aria-hidden="true" />}
      </Button>
    </SettingsRow>
  );
}
