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
  liveMode,
  savedLive = false,
  saving = false,
  busy,
  pending,
  unavailable = false,
  onReviewProfile,
  result,
  error,
  onSubmit,
  onClose,
}: {
  network: Network;
  profile?: Profile;
  liveMode?: 'temporary' | 'profiles';
  savedLive?: boolean;
  saving?: boolean;
  busy: boolean;
  pending: boolean;
  unavailable?: boolean;
  onReviewProfile?: () => void;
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
      dismissible={!busy && !saving}
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || pending || unavailable) return;
          onSubmit(requiresPassword ? password : undefined, !liveMode && automatic);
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
        {liveMode && !savedLive && (
          <p className={styles.meta}>
            {liveMode === 'profiles'
              ? 'This network will be saved after it connects.'
              : 'This connection lasts until you disconnect or stop the Wi-Fi service.'}
          </p>
        )}
        {!liveMode && (
          <div className={styles.autoRow}>
            <span>Connect automatically</span>
            <Switch
              label="Connect automatically"
              checked={automatic}
              onCheckedChange={setAutomatic}
              disabled={busy || pending}
            />
          </div>
        )}
        {message && (
          <p className={styles.errorText} role="alert" id="join-error">
            {message}
            {savedLive && result?.status === 'failed' && result.code === 'AUTHENTICATION_FAILED'
              ? ' Forget this network and join again to use a new password.'
              : ''}
          </p>
        )}
        {(busy || pending) && (
          <LoadingIndicator label={saving ? 'Saving network…' : 'Connecting…'} />
        )}
        <div className={styles.dialogActions}>
          {savedLive &&
            result?.status === 'failed' &&
            result.code === 'AUTHENTICATION_FAILED' &&
            onReviewProfile && (
              <Button onClick={onReviewProfile} disabled={unavailable || busy}>
                Review saved network
              </Button>
            )}
          <Button onClick={onClose} disabled={busy || saving}>
            {pending ? 'Cancel connection' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            type="submit"
            disabled={busy || pending || unavailable || (requiresPassword && !password)}
          >
            Connect
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
