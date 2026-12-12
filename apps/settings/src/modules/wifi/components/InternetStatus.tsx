import { useState } from 'react';
import { ExternalLink, Globe, GlobeLock } from 'lucide-react';
import { errorMessages, type Connectivity, type CompletedOperation } from '@peak-os/contracts';
import { Button, LoadingIndicator, SettingsRow } from '@peak-os/ui';
import styles from '../WifiPage.module.css';

type Props = {
  connectivity: Connectivity;
  live: boolean;
  canCheck: boolean;
  disabled: boolean;
  checking: boolean;
  results: CompletedOperation[];
  onCheck: (simulateSignIn: boolean, started: (id: string) => void) => void;
};

export function InternetStatus({
  connectivity,
  live,
  canCheck,
  disabled,
  checking,
  results,
  onCheck,
}: Props) {
  const [attempt, setAttempt] = useState<string>();
  const result = results.find(({ id }) => id === attempt)?.result;
  const checked = result?.status === 'success';
  const captive = connectivity === 'captive';
  const connected = connectivity === 'internet';

  function check(simulateSignIn: boolean) {
    setAttempt(undefined);
    onCheck(simulateSignIn, setAttempt);
  }

  if (connected && !checking) {
    return checked ? (
      <SettingsRow className={styles.restored}>
        <Globe size={18} aria-hidden="true" />
        <span role="status">Internet available</span>
        <Button variant="ghost" onClick={() => setAttempt(undefined)}>
          Dismiss
        </Button>
      </SettingsRow>
    ) : null;
  }

  const title = captive
    ? checked
      ? 'Sign-in still required'
      : 'Sign-in required'
    : connectivity === 'limited'
      ? checked
        ? 'Still no internet access'
        : 'No internet access'
      : 'Internet status unknown';
  const hint = captive
    ? live
      ? 'Verify the sign-in page in the new tab. Return here to check access.'
      : 'Simulate signing in without leaving Settings.'
    : connectivity === 'limited'
      ? 'Keep using offline apps or choose another network.'
      : !canCheck
        ? 'System internet checks are unavailable.'
        : 'Check whether this network has internet access.';

  return (
    <SettingsRow className={styles.connectivity}>
      <div className={styles.internetMessage}>
        <GlobeLock size={19} aria-hidden="true" />
        <div>
          <strong role="status">{checking ? 'Checking internet access…' : title}</strong>
          <p>{hint}</p>
          {!checking && result?.status === 'failed' && (
            <p className={styles.checkError} role="alert">
              {errorMessages[result.code]}
            </p>
          )}
        </div>
      </div>
      <div className={styles.internetActions}>
        {captive && live && !disabled && !checking && (
          <a
            href="http://detectportal.firefox.com/canonical.html"
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Open sign-in page <ExternalLink size={15} aria-hidden="true" />
          </a>
        )}
        {captive && !live && (
          <Button variant="primary" disabled={disabled || checking} onClick={() => check(true)}>
            Simulate sign-in
          </Button>
        )}
        {canCheck && (
          <Button disabled={disabled || checking} onClick={() => check(false)}>
            {checking ? (
              <>
                <LoadingIndicator /> Checking…
              </>
            ) : (
              'Check again'
            )}
          </Button>
        )}
      </div>
    </SettingsRow>
  );
}
