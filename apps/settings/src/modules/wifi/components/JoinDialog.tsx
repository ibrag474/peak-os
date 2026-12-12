import { useState } from 'react';
import { Button, Dialog, LoadingIndicator, PasswordInput, Switch } from '@peak-os/ui';
import {
  errorMessages,
  securityNames,
  type CompletedOperation,
  type Network,
  type Profile,
} from '@peak-os/contracts';
import styles from '../WifiPage.module.css';

export function JoinDialog({
  network,
  profile,
  temporary = false,
  savedLive = false,
  busy,
  pending,
  result,
  error,
  onSubmit,
  onClose,
}: {
  network: Network;
  profile?: Profile;
  temporary?: boolean;
  savedLive?: boolean;
  busy: boolean;
  pending: boolean;
  result?: CompletedOperation['result'];
  error?: string;
  onSubmit: (password: string | undefined, autoConnect: boolean) => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [automatic, setAutomatic] = useState(profile?.autoConnect ?? true);
  const requiresPassword =
    !savedLive && network.security !== 'open' && (!profile || result?.status === 'failed');
  const message = error ?? (result?.status === 'failed' ? errorMessages[result.code] : undefined);

  return (
    <Dialog
      title={`Join ${network.ssid}`}
      description={securityNames[network.security]}
      onClose={onClose}
      dismissible={!busy}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || pending) return;
          onSubmit(requiresPassword ? password : undefined, !temporary && !savedLive && automatic);
          setPassword('');
        }}
      >
        {requiresPassword && (
          <PasswordInput
            data-dialog-focus
            name="password"
            label="Wi-Fi password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            maxLength={128}
            required
            readOnly={busy || pending}
            aria-invalid={
              result?.status === 'failed' &&
              ['INCORRECT_PASSWORD', 'AUTHENTICATION_FAILED'].includes(result.code)
            }
            aria-describedby={message ? 'join-error' : undefined}
          />
        )}
        {temporary ? (
          <p className={styles.meta}>
            This connection lasts until you disconnect or stop the Wi-Fi service.
          </p>
        ) : (
          !savedLive && (
            <div className={styles.autoRow}>
              <span>Connect automatically</span>
              <Switch
                label="Connect automatically"
                checked={automatic}
                onCheckedChange={setAutomatic}
                disabled={busy || pending}
              />
            </div>
          )
        )}
        {message && (
          <p className={styles.errorText} role="alert" id="join-error">
            {message}
            {savedLive && result?.status === 'failed' && result.code === 'AUTHENTICATION_FAILED'
              ? ' Forget this network and join again to use a new password.'
              : ''}
          </p>
        )}
        {(busy || pending) && <LoadingIndicator label="Connecting…" />}
        <div className={styles.dialogActions}>
          <Button onClick={onClose} disabled={busy}>
            {pending ? 'Cancel connection' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={busy || pending || (requiresPassword && !password)}
          >
            Connect
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
