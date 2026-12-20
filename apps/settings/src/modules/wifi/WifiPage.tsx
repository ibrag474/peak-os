import { useEffect, useState } from 'react';
import {
  CircleAlert,
  CircleCheck,
  Info,
  LockKeyhole,
  RefreshCw,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  Button,
  LoadingIndicator,
  SettingsGroup,
  SettingsRow,
  Switch,
  WiFiSignalIcon,
} from '@peak-os/ui';
import { errorMessages, securityNames, type Network, type Profile } from '@peak-os/contracts';
import { wifiApi, WifiApiError } from '../../services/wifi-api';
import { DetailsDialog } from './components/DetailsDialog';
import { InternetStatus } from './components/InternetStatus';
import { JoinDialog } from './components/JoinDialog';
import { NetworkRow } from './components/NetworkRow';
import { useWifi } from './hooks/useWifi';
import styles from './WifiPage.module.css';

type Selection = {
  networkId: string;
  ssid: string;
  security: Network['security'];
  kind: 'details' | 'join';
  profileId?: string;
};
type JoinAttempt = { id: string; instanceId: string };

export function WifiPage({ query }: { query: string }) {
  const { state, status, retry, update } = useWifi();
  const [selection, select] = useState<Selection>();
  const [attempt, setAttempt] = useState<JoinAttempt>();
  const [busy, setBusy] = useState(false);
  const [pageError, setPageError] = useState<string>();
  const [forgetNotice, setForgetNotice] = useState<string>();
  const [dialogError, setDialogError] = useState<string>();
  const [scanAttempt, setScanAttempt] = useState<string>();

  const result = attempt && state?.recentOperations.find(({ id }) => id === attempt.id)?.result;
  const connection = state?.connection;
  const connecting = state?.operations.find(({ kind }) => kind === 'connect');
  const joinOperation =
    attempt && !result
      ? attempt.id
      : connecting?.networkId === selection?.networkId
        ? connecting?.id
        : undefined;
  const lastJoin = state?.recentOperations.find(({ kind }) => kind === 'connect');
  const saveWarning =
    connection &&
    !connection.profileId &&
    state?.canRememberConnection &&
    lastJoin?.networkId === connection.network.id &&
    lastJoin.result.status === 'success' &&
    lastJoin.result.warning
      ? errorMessages[lastJoin.result.warning]
      : undefined;
  const scanning = state?.scan.status === 'scanning';
  const checking = state?.operations.some(({ kind }) => kind === 'connectivity');
  const online = status === 'online';
  const unavailable = !online || !state?.providerAvailable;
  const dialogMessage = unavailable
    ? 'Wi-Fi service unavailable. Settings will retry automatically.'
    : dialogError;
  const idle = !unavailable && !checking && !connecting && !scanning;
  const canManage = !unavailable && state.canManage;
  const canManageProfiles = idle && state.canManageProfiles;
  const canScan = !unavailable && !checking && state.canScan;
  const scanResult = state?.recentOperations.find(({ id }) => id === scanAttempt)?.result;
  const live = state?.provider === 'network-manager';
  const canConnect = idle && state.canConnect && state.enabled && (!live || state.canScan);
  const canDisconnect =
    !unavailable && !checking && !connecting && state.canDisconnect && (!live || !scanning);
  const runtime = live
    ? state?.canManageProfiles
      ? 'Live Wi-Fi · Saved networks'
      : state?.canConnect
        ? 'Live Wi-Fi · Temporary connections'
        : 'Live Wi-Fi · Scan and check'
    : 'Simulated Wi-Fi';
  const selectedConnection =
    connection?.network.id === selection?.networkId &&
    (!selection?.profileId || selection.profileId === connection?.profileId)
      ? (connection ?? undefined)
      : undefined;
  const selectedNetwork = state?.networks.find(({ id }) => id === selection?.networkId);
  const profileId = selection?.profileId ?? selectedConnection?.profileId;
  // A connection started outside Settings may have no managed profile UUID.
  const matchingProfiles = state?.profiles.filter(({ uuid, networkId }) =>
    profileId ? uuid === profileId : networkId === selectedConnection?.network.id,
  );
  const selectedProfile = matchingProfiles?.length === 1 ? matchingProfiles[0] : undefined;
  const term = query.trim().toLocaleLowerCase();
  const categoryMatch =
    !term ||
    ['wifi', 'wi-fi', 'wireless', 'network', 'networks'].some((name) => name.includes(term));
  const matches = (name: string) => categoryMatch || name.toLocaleLowerCase().includes(term);
  const known =
    state?.profiles.filter(
      ({ uuid, networkId, ssid }) =>
        uuid !== connection?.profileId && networkId !== connection?.network.id && matches(ssid),
    ) ?? [];
  const available =
    state?.networks.filter(
      ({ id, ssid }) =>
        id !== connection?.network.id &&
        !state.profiles.some(({ networkId }) => networkId === id) &&
        matches(ssid),
    ) ?? [];
  const hasResults = Boolean(
    known.length || available.length || (connection && matches(connection.network.ssid)),
  );

  useEffect(() => {
    if (result?.status === 'success' || result?.status === 'cancelled') {
      select(undefined);
      setAttempt(undefined);
    } else if (attempt && state && attempt.instanceId !== state.instanceId) {
      setAttempt(undefined);
      setDialogError('The Wi-Fi service restarted. Try connecting again.');
    }
  }, [attempt, result, state]);

  async function run<T>(
    action: () => Promise<T>,
    context: 'page' | 'dialog',
    done?: (value: T) => void,
  ) {
    const report = context === 'dialog' ? setDialogError : setPageError;
    setForgetNotice(undefined);
    setBusy(true);
    report(undefined);
    try {
      const value = await action();
      done?.(value);
    } catch (error) {
      if (error instanceof WifiApiError && error.code === 'BACKEND_UNAVAILABLE') {
        report('Settings could not reach the Wi-Fi service. Try again.');
      } else {
        report(error instanceof WifiApiError ? error.message : errorMessages.INTERNAL_ERROR);
      }
    } finally {
      setBusy(false);
      update();
    }
  }

  function show(
    network: Pick<Network, 'id' | 'ssid' | 'security'>,
    kind: Selection['kind'],
    profileId?: string,
  ) {
    setDialogError(undefined);
    setAttempt(undefined);
    select({
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      kind,
      profileId,
    });
  }

  function showProfile({ networkId, ssid, security, uuid }: Profile) {
    show({ id: networkId, ssid, security }, 'details', uuid);
  }

  function scan() {
    setScanAttempt(undefined);
    void run(wifiApi.scan, 'page', ({ operationId }) => setScanAttempt(operationId));
  }

  function closeJoin() {
    if (!unavailable && connecting?.phase === 'saving' && connecting.id === joinOperation) return;
    if (!unavailable && joinOperation) {
      void run(
        async () => {
          try {
            await wifiApi.cancel(joinOperation);
          } catch (error) {
            if (!(error instanceof WifiApiError) || error.code !== 'OPERATION_NOT_FOUND')
              throw error;
          }
        },
        'dialog',
        () => {
          select(undefined);
          setAttempt(undefined);
        },
      );
    } else {
      select(undefined);
      setAttempt(undefined);
    }
  }

  const adapterMessage =
    state?.adapter === 'missing' ? 'No Wi-Fi adapter' : 'Wi-Fi disabled by hardware';
  function radioDescription() {
    if (state?.adapter === 'missing') return 'Check that your Wi-Fi adapter is connected.';
    if (state?.adapter === 'blocked')
      return 'Use the hardware switch or wireless key to enable Wi-Fi.';
    if (live) {
      if (!state.canManage) return 'Restart the live session with --radio to use this switch.';
      if (!idle && !unavailable) return 'Wait for the current Wi-Fi operation to finish.';
      return 'This switch affects all Wi-Fi adapters on this computer.';
    }
    return state?.enabled
      ? 'Discover and connect to nearby networks.'
      : 'Turn on Wi-Fi to discover nearby networks.';
  }

  const knownNetworks = known.length > 0 && (
    <SettingsGroup title="Known networks">
      {known.map((profile) => (
        <NetworkRow
          key={profile.uuid}
          profile={profile}
          network={state?.networks.find(({ id }) => id === profile.networkId)}
          onDetails={() => showProfile(profile)}
        />
      ))}
    </SettingsGroup>
  );

  return (
    <div className={styles.page}>
      <header className={styles.heading}>
        <span className={styles.featureIcon}>
          <Wifi size={25} aria-hidden="true" />
        </span>
        <h1 tabIndex={-1}>Wi-Fi</h1>
        {state && <span className={styles.runtime}>{runtime}</span>}
      </header>

      {status === 'unavailable' && (
        <div className={styles.notice} role="alert">
          <CircleAlert size={20} aria-hidden="true" />
          <div>
            <strong>Wi-Fi service unavailable</strong>
            <p>Settings will retry automatically.</p>
          </div>
          <Button onClick={retry}>Try again</Button>
        </div>
      )}
      {!state && status === 'loading' && (
        <div className={styles.empty}>
          <LoadingIndicator label="Loading Wi-Fi settings…" />
        </div>
      )}
      {state && !state.providerAvailable && status !== 'unavailable' && (
        <div className={styles.notice} role="alert">
          <CircleAlert size={20} aria-hidden="true" />
          <div>
            <strong>Wi-Fi provider unavailable</strong>
            <p>Settings will retry automatically. These are the last known results.</p>
          </div>
        </div>
      )}
      {forgetNotice && (
        <div className={styles.notice} role="status">
          <div>{forgetNotice}</div>
          <Button onClick={() => setForgetNotice(undefined)}>Dismiss</Button>
        </div>
      )}
      {saveWarning && connection && (
        <div className={styles.notice} role="alert">
          <div>{saveWarning}</div>
          <Button
            disabled={busy || !canManageProfiles}
            onClick={() => void run(() => wifiApi.retrySave(connection.network.id), 'page')}
          >
            Retry save
          </Button>
        </div>
      )}

      {pageError ? (
        <div className={styles.notice} role="alert">
          <div>{pageError}</div>
          <Button onClick={() => setPageError(undefined)}>Dismiss</Button>
        </div>
      ) : (
        scanResult?.status === 'failed' &&
        state?.enabled &&
        !scanning && (
          <div className={styles.notice} role="alert">
            <div>{errorMessages[scanResult.code]}</div>
            {canScan && (
              <Button disabled={busy || !!connecting} onClick={scan}>
                Retry scan
              </Button>
            )}
          </div>
        )
      )}

      {state && (
        <>
          <SettingsGroup>
            <SettingsRow className={styles.radio}>
              <span className={styles.radioIcon}>
                {state.enabled ? (
                  <Wifi size={21} aria-hidden="true" />
                ) : (
                  <WifiOff size={21} aria-hidden="true" />
                )}
              </span>
              <div className={styles.flexText}>
                <strong>Wi-Fi</strong>
                <p>{radioDescription()}</p>
              </div>
              <Switch
                label="Wi-Fi"
                checked={state.enabled}
                disabled={!canManage || (live && !idle) || state.adapter !== 'available' || busy}
                onCheckedChange={(enabled) => {
                  void run(() => wifiApi.setEnabled(enabled), 'page');
                }}
              />
            </SettingsRow>
          </SettingsGroup>

          {(!state.enabled || state.adapter !== 'available') && knownNetworks}
          {state.adapter !== 'available' ? (
            <div className={styles.notice} role="status">
              <CircleAlert size={20} aria-hidden="true" />
              <strong>{adapterMessage}</strong>
            </div>
          ) : !state.enabled ? (
            <div className={styles.empty} role="status">
              <WifiOff size={22} aria-hidden="true" /> Wi-Fi is off
            </div>
          ) : (
            <>
              {(!connection || matches(connection.network.ssid)) && (
                <SettingsGroup title="Current network">
                  {connection ? (
                    <SettingsRow className={styles.current}>
                      <span className={styles.currentIcon}>
                        <WiFiSignalIcon signal={connection.network.signal} size={21} />
                      </span>
                      <div className={styles.flexText}>
                        <strong dir="auto">{connection.network.ssid}</strong>
                        <p>
                          {securityNames[connection.network.security]}
                          {connection.network.security !== 'open' && (
                            <LockKeyhole size={12} aria-hidden="true" />
                          )}
                        </p>
                      </div>
                      <span className={styles.connected}>
                        <CircleCheck size={15} aria-hidden="true" /> Connected
                      </span>
                      <Button
                        variant="ghost"
                        iconOnly
                        aria-label={`Details for ${connection.network.ssid}`}
                        onClick={() =>
                          show(connection.network, 'details', connection.profileId ?? undefined)
                        }
                      >
                        <Info size={19} aria-hidden="true" />
                      </Button>
                    </SettingsRow>
                  ) : (
                    <SettingsRow className={styles.muted}>
                      <WifiOff size={19} aria-hidden="true" /> Not connected
                    </SettingsRow>
                  )}
                  {connection && online && state.providerAvailable && (
                    <InternetStatus
                      key={state.instanceId + connection.network.id}
                      connectivity={connection.connectivity}
                      live={live}
                      canCheck={state.canCheckConnectivity}
                      disabled={busy || scanning || !!connecting}
                      checking={!!checking}
                      results={state.recentOperations}
                      onCheck={(simulateSignIn, started) => {
                        void run(
                          () =>
                            wifiApi.checkConnectivity({
                              networkId: connection.network.id,
                              ...(simulateSignIn ? { simulateSignIn: true } : {}),
                            }),
                          'page',
                          ({ operationId }) => started(operationId),
                        );
                      }}
                    />
                  )}
                  {connecting && selection?.kind !== 'join' && (
                    <SettingsRow>
                      <div className={styles.flexText}>
                        <LoadingIndicator
                          label={
                            connecting.phase === 'saving'
                              ? 'Saving network…'
                              : `Connecting to ${state.networks.find(({ id }) => id === connecting.networkId)?.ssid ?? 'saved network'}…`
                          }
                        />
                      </div>
                      <Button
                        variant="ghost"
                        disabled={
                          connecting.phase === 'saving' || !state.canConnect || !online || busy
                        }
                        onClick={() => {
                          void run(() => wifiApi.cancel(connecting.id), 'page');
                        }}
                      >
                        Cancel connection
                      </Button>
                    </SettingsRow>
                  )}
                </SettingsGroup>
              )}

              {knownNetworks}

              <span className={styles.screenReader} role="status">
                {scanning ? 'Scanning for Wi-Fi networks.' : ''}
              </span>
              <SettingsGroup
                title="Other networks"
                action={
                  <Button
                    className={styles.scanButton}
                    variant="ghost"
                    disabled={!canScan || scanning || (live && Boolean(connecting)) || busy}
                    onClick={scan}
                  >
                    {scanning ? (
                      <>
                        <LoadingIndicator /> Scanning…
                      </>
                    ) : (
                      <>
                        <RefreshCw size={16} aria-hidden="true" /> Refresh
                      </>
                    )}
                  </Button>
                }
              >
                {available.length ? (
                  available.map((network) => (
                    <NetworkRow
                      key={network.id}
                      network={network}
                      locked={!canConnect || busy}
                      onDetails={() => show(network, 'details')}
                      onJoin={state.canConnect ? () => show(network, 'join') : undefined}
                    />
                  ))
                ) : (
                  <SettingsRow className={styles.muted}>
                    {scanning
                      ? 'Looking for nearby networks…'
                      : !categoryMatch && !hasResults
                        ? 'No networks match your search.'
                        : 'No other networks available.'}
                  </SettingsRow>
                )}
              </SettingsGroup>
            </>
          )}
        </>
      )}

      {selection?.kind === 'join' && (
        <JoinDialog
          key={selection.networkId}
          network={
            selectedNetwork ?? {
              id: selection.networkId,
              ssid: selection.ssid,
              security: selection.security,
              signal: 0,
            }
          }
          profile={selectedProfile}
          liveMode={live ? (state?.canManageProfiles ? 'profiles' : 'temporary') : undefined}
          saving={Boolean(
            !unavailable && connecting?.phase === 'saving' && connecting.id === joinOperation,
          )}
          savedLive={live && !!selection.profileId}
          busy={busy}
          pending={Boolean(!unavailable && joinOperation)}
          unavailable={unavailable}
          onReviewProfile={selectedProfile ? () => showProfile(selectedProfile) : undefined}
          result={result}
          error={dialogMessage}
          onClose={closeJoin}
          onSubmit={(password, autoConnect) => {
            if (!state || !canConnect) {
              setDialogError(
                online ? 'Wi-Fi is busy or turned off.' : 'Wi-Fi service unavailable.',
              );
              return;
            }
            setAttempt(undefined);
            void run(
              () =>
                wifiApi.connect({
                  networkId: selection.networkId,
                  password,
                  autoConnect,
                  ...(selection.profileId ? { profileId: selection.profileId } : {}),
                }),
              'dialog',
              ({ operationId }) => setAttempt({ id: operationId, instanceId: state.instanceId }),
            );
          }}
        />
      )}
      {selection?.kind === 'details' && (
        <DetailsDialog
          key={selectedProfile?.uuid ?? selection.networkId}
          displayNetwork={selection}
          network={selectedNetwork}
          profile={selectedProfile}
          connection={selectedConnection}
          canConnect={canConnect}
          canManage={canManageProfiles}
          showConnect={Boolean(state?.canConnect)}
          showDisconnect={Boolean(state?.canDisconnect)}
          canDisconnect={canDisconnect}
          busy={busy}
          error={dialogMessage}
          onClose={() => select(undefined)}
          onJoin={() => {
            if (selectedNetwork) show(selectedNetwork, 'join', selectedProfile?.uuid);
          }}
          onDisconnect={() => {
            void run(wifiApi.disconnect, 'dialog');
          }}
          onForget={() => {
            if (selectedProfile)
              void run(
                () => wifiApi.forget(selectedProfile.uuid),
                'dialog',
                (next) => {
                  select(undefined);
                  if (next.connection?.network.id === selection.networkId) {
                    setForgetNotice(
                      'Saved profile removed. A separate connection to this network is still active.',
                    );
                  } else if (
                    next.profiles.some(({ networkId }) => networkId === selectedProfile.networkId)
                  ) {
                    setForgetNotice(
                      'Saved profile removed. Another profile for this network remains in Known networks.',
                    );
                  }
                },
              );
          }}
          onAutomatic={(autoConnect) => {
            if (selectedProfile)
              void run(
                () => wifiApi.updateProfile(selectedProfile.uuid, { autoConnect }),
                'dialog',
              );
          }}
        />
      )}
    </div>
  );
}
