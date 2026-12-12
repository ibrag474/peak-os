import { useId } from 'react';
import { ChevronRight, Info, LockKeyhole, LockKeyholeOpen, Wifi } from 'lucide-react';
import { Button, SettingsRow, WiFiSignalIcon } from '@peak-os/ui';
import { securityNames, type Network, type Profile } from '@peak-os/contracts';
import styles from '../WifiPage.module.css';

export function NetworkRow({
  network,
  profile,
  onDetails,
  onJoin,
  locked,
}: {
  network?: Network;
  profile?: Profile;
  locked?: boolean;
  onDetails: () => void;
  onJoin?: () => void;
}) {
  const descriptionId = useId();
  const identity = profile ?? network;
  if (!identity) return null;
  const { ssid, security } = identity;
  const supported = security !== 'enterprise' && security !== 'unsupported';
  const secured = security !== 'open';
  const description = !network
    ? 'Out of range'
    : onJoin && !supported
      ? 'Enterprise sign-in unavailable'
      : securityNames[security];
  const icon = network ? (
    <WiFiSignalIcon signal={network.signal} decorative size={20} />
  ) : (
    <Wifi size={20} aria-hidden="true" />
  );
  return (
    <SettingsRow className={styles.networkRow}>
      <button
        type="button"
        className={styles.networkButton}
        onClick={onJoin ?? onDetails}
        disabled={Boolean(onJoin) && (!supported || locked)}
        aria-label={onJoin ? `Connect to ${ssid}` : `View ${ssid}`}
        aria-describedby={descriptionId}
      >
        <span className={styles.networkSignal}>{icon}</span>
        <span className={styles.networkText}>
          <span className={styles.networkName} dir="auto">
            {ssid}
          </span>
          <span className={styles.meta} id={descriptionId}>
            {description}
            {network && (
              <span className={styles.screenReader}>. Signal strength {network.signal}%</span>
            )}
          </span>
        </span>
      </button>
      {secured ? (
        <LockKeyhole className={styles.lock} size={15} aria-hidden="true" />
      ) : (
        <LockKeyholeOpen className={styles.lock} size={15} aria-hidden="true" />
      )}
      <Button variant="ghost" iconOnly aria-label={`Details for ${ssid}`} onClick={onDetails}>
        {profile ? (
          <ChevronRight size={17} aria-hidden="true" />
        ) : (
          <Info size={17} aria-hidden="true" />
        )}
      </Button>
    </SettingsRow>
  );
}
