import { useState } from 'react';
import { Button, Dialog, Switch } from '@peak-os/ui';
import { securityNames, type Connection, type Network, type Profile } from '@peak-os/contracts';
import styles from '../WifiPage.module.css';

const connectivityNames = {
  internet: 'Internet available',
  limited: 'No internet access',
  captive: 'Sign-in required',
  unknown: 'Status unavailable',
};

export function DetailsDialog({
  network,
  profile,
  connection,
  displayNetwork,
  canConnect,
  canManage,
  showConnect = true,
  showDisconnect = true,
  canDisconnect = canConnect,
  busy,
  error,
  onClose,
  onJoin,
  onDisconnect,
  onForget,
  onRemember,
  onAutomatic,
}: {
  network?: Network;
  profile?: Profile;
  connection?: Connection;
  displayNetwork: Pick<Network, 'ssid' | 'security'>;
  canConnect: boolean;
  canManage: boolean;
  showConnect?: boolean;
  showDisconnect?: boolean;
  canDisconnect?: boolean;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onJoin: () => void;
  onDisconnect: () => void;
  onForget: () => void;
  onRemember?: () => void;
  onAutomatic: (automatic: boolean) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const security = securityNames[displayNetwork.security];
  const signal = connection?.network.signal ?? network?.signal;
  if (confirm) {
    return (
      <Dialog
        title={`Forget ${displayNetwork.ssid}?`}
        description="Peak OS will remove the saved profile and disconnect if this network is active."
        onClose={() => setConfirm(false)}
        dismissible={!busy}
      >
        {error && (
          <p className={styles.errorText} role="alert">
            {error}
          </p>
        )}
        <div className={styles.dialogActions}>
          <Button onClick={() => setConfirm(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onForget} disabled={busy || !canManage || !profile}>
            Forget network
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={displayNetwork.ssid}
      description="Network details"
      onClose={onClose}
      dismissible={!busy}
    >
      <dl className={styles.details}>
        <div>
          <dt>Status</dt>
          <dd>{connection ? 'Connected' : network ? 'Disconnected' : 'Out of range'}</dd>
        </div>
        {connection && (
          <div>
            <dt>Internet</dt>
            <dd>{connectivityNames[connection.connectivity]}</dd>
          </div>
        )}
        <div>
          <dt>Signal strength</dt>
          <dd>{signal === undefined ? 'Unavailable' : `${signal}%`}</dd>
        </div>
        <div>
          <dt>Security</dt>
          <dd>{security}</dd>
        </div>
        <div>
          <dt>IP address</dt>
          <dd>{connection?.ipAddress ?? 'Unavailable'}</dd>
        </div>
        <div>
          <dt>MAC address</dt>
          <dd>{connection?.macAddress ?? 'Unavailable'}</dd>
        </div>
      </dl>
      {profile && (
        <div className={styles.autoRow}>
          <span>Connect automatically</span>
          <Switch
            label="Connect automatically"
            checked={profile.autoConnect}
            onCheckedChange={onAutomatic}
            disabled={busy || !canManage}
          />
        </div>
      )}
      {showConnect && displayNetwork.security === 'enterprise' && (
        <p className={styles.meta}>Enterprise sign-in is unavailable.</p>
      )}
      {error && (
        <p className={styles.errorText} role="alert">
          {error}
        </p>
      )}
      <div className={styles.dialogActions}>
        {onRemember && (
          <Button variant="primary" disabled={busy || !canManage} onClick={onRemember}>
            Remember network
          </Button>
        )}
        {profile && (
          <Button variant="danger" disabled={busy || !canManage} onClick={() => setConfirm(true)}>
            Forget network…
          </Button>
        )}
        {(connection ? !showDisconnect : !showConnect) ? (
          <Button onClick={onClose}>Done</Button>
        ) : connection ? (
          <Button onClick={onDisconnect} disabled={busy || !canDisconnect}>
            Disconnect
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={onJoin}
            disabled={
              busy ||
              !canConnect ||
              !network ||
              ['enterprise', 'unsupported'].includes(displayNetwork.security)
            }
          >
            Connect
          </Button>
        )}
      </div>
    </Dialog>
  );
}
