// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Network, WifiState } from '@peak-os/contracts';
import { WifiPage } from './WifiPage';
import { JoinDialog } from './components/JoinDialog';
import { DetailsDialog } from './components/DetailsDialog';
import { wifiApi } from '../../services/wifi-api';

const stream = vi.hoisted(() => ({
  state: undefined as WifiState | undefined,
  status: 'loading',
  retry: vi.fn(),
  update: vi.fn(),
}));
vi.mock('./hooks/useWifi', () => ({ useWifi: () => stream }));
vi.mock('../../services/wifi-api', () => ({
  wifiApi: {
    setEnabled: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue({ operationId: '4bf591e3-627e-4d35-a35f-2ce25f2ee07e' }),
    disconnect: vi.fn().mockResolvedValue(undefined),
    updateProfile: vi.fn().mockResolvedValue(undefined),
    forget: vi.fn(),
    cancel: vi.fn().mockResolvedValue(undefined),
    retrySave: vi.fn().mockResolvedValue(undefined),
    checkConnectivity: vi
      .fn()
      .mockResolvedValue({ operationId: '4bf591e3-627e-4d35-a35f-2ce25f2ee07e' }),
    scan: vi.fn().mockResolvedValue({ operationId: '4bf591e3-627e-4d35-a35f-2ce25f2ee07e' }),
  },
  WifiApiError: class extends Error {},
}));

const network: Network = {
  id: 'net_L8dw',
  ssid: 'Cedar House',
  signal: 89,
  security: 'wpa2-personal',
};
const fixture: WifiState = {
  instanceId: '4bf591e3-627e-4d35-a35f-2ce25f2ee07e',
  enabled: true,
  revision: 1,
  provider: 'mock',
  canManage: true,
  canManageProfiles: true,
  canRememberConnection: false,
  canConnect: true,
  canDisconnect: true,
  canScan: true,
  canCheckConnectivity: true,
  providerAvailable: true,
  adapter: 'available',
  connection: null,
  profiles: [],
  scan: { status: 'idle', lastCompletedAt: null },
  networks: [network, { id: 'net_Y3bf', ssid: 'Campus', security: 'enterprise', signal: 31 }],
  operations: [],
  recentOperations: [],
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Wi-Fi settings', () => {
  it('communicates loading and backend recovery actions', async () => {
    stream.state = undefined;
    stream.status = 'loading';
    const { rerender } = render(<WifiPage query="" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading Wi-Fi settings');
    stream.status = 'unavailable';
    rerender(<WifiPage query="" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Wi-Fi service unavailable');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(stream.retry).toHaveBeenCalledOnce();
  });

  it('uses the keyboard for the radio switch and filters available networks', async () => {
    stream.state = fixture;
    stream.status = 'online';
    const user = userEvent.setup();
    const { rerender } = render(<WifiPage query="" />);
    const toggle = screen.getByRole('switch', { name: 'Wi-Fi' });
    await user.tab();
    expect(toggle).toHaveFocus();
    expect(toggle).toBeChecked();
    await user.keyboard(' ');
    expect(wifiApi.setEnabled).toHaveBeenCalledWith(false);
    expect(screen.getByRole('button', { name: 'Connect to Campus' })).toBeDisabled();
    expect(screen.getByText('Enterprise sign-in unavailable')).toBeInTheDocument();
    rerender(<WifiPage query="cedar" />);
    expect(screen.getByRole('button', { name: 'Connect to Cedar House' })).toBeInTheDocument();
    expect(screen.queryByText('Campus')).not.toBeInTheDocument();
  });

  it('allows real scans and reports denial while leaving connection and radio controls read-only', async () => {
    stream.status = 'online';
    stream.state = {
      ...fixture,
      provider: 'network-manager',
      canManage: false,
      canManageProfiles: false,
      canConnect: false,
      canDisconnect: false,
    };
    const { rerender } = render(<WifiPage query="" />);
    expect(screen.getByText('Live Wi-Fi · Scan and check')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Wi-Fi' })).toBeDisabled();
    expect(
      screen.getByText('Restart the live session with --radio to use this switch.'),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Connect to Cedar House' }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View Cedar House' }));
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(wifiApi.scan).toHaveBeenCalledOnce();
    stream.state = {
      ...stream.state,
      recentOperations: [
        {
          id: '4bf591e3-627e-4d35-a35f-2ce25f2ee07e',
          kind: 'scan',
          result: { status: 'failed', code: 'SCAN_DENIED' },
        },
      ],
    };
    rerender(<WifiPage query="" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/did not authorize scanning/);
    await userEvent.click(screen.getByRole('button', { name: 'Retry scan' }));
    expect(wifiApi.scan).toHaveBeenCalledTimes(2);
  });

  it('allows turning live Wi-Fi off and on with radio permission', async () => {
    stream.status = 'online';
    stream.state = { ...fixture, provider: 'network-manager', canConnect: false };
    const { rerender } = render(<WifiPage query="" />);
    const toggle = screen.getByRole('switch', { name: 'Wi-Fi' });
    const user = userEvent.setup();
    await user.click(toggle);
    expect(wifiApi.setEnabled).toHaveBeenLastCalledWith(false);

    stream.state = { ...stream.state, enabled: false, canScan: false, networks: [] };
    rerender(<WifiPage query="" />);
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(wifiApi.setEnabled).toHaveBeenLastCalledWith(true);
    expect(wifiApi.setEnabled).toHaveBeenCalledTimes(2);
  });

  it('separates live portal navigation from checking access and handles a failed check', async () => {
    const user = userEvent.setup();
    const id = fixture.instanceId;
    const connection = {
      network,
      profileId: null,
      connectivity: 'captive' as const,
      ipAddress: null,
      macAddress: null,
    };
    const live: WifiState = { ...fixture, provider: 'network-manager', connection };
    stream.status = 'online';
    stream.state = live;
    const { rerender } = render(<WifiPage query="" />);
    const link = screen.getByRole('link', { name: 'Open sign-in page' });
    expect(link).toHaveAttribute('href', 'http://detectportal.firefox.com/canonical.html');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByText('Simulate sign-in')).not.toBeInTheDocument();
    expect(wifiApi.checkConnectivity).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(wifiApi.checkConnectivity).toHaveBeenCalledWith({ networkId: network.id });
    const operation = { id, kind: 'connectivity' as const, networkId: network.id };
    stream.state = { ...live, operations: [operation] };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Checking internet access…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    stream.state = {
      ...live,
      recentOperations: [{ ...operation, result: { status: 'failed', code: 'CHECK_TIMEOUT' } }],
    };
    rerender(<WifiPage query="" />);
    expect(screen.getByRole('alert')).toHaveTextContent(/timed out/);
    expect(screen.getByText('Connected')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    stream.state = {
      ...live,
      connection: { ...connection, connectivity: 'internet' },
      recentOperations: [{ ...operation, result: { status: 'success' } }],
    };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Internet available')).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps simulated sign-in offline, and hides recovery actions for stale or disabled checks', async () => {
    const connection = {
      network,
      profileId: null,
      connectivity: 'captive' as const,
      ipAddress: null,
      macAddress: null,
    };
    stream.status = 'online';
    stream.state = { ...fixture, connection };
    const { rerender } = render(<WifiPage query="" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    const signIn = screen.getByRole('button', { name: 'Simulate sign-in' });
    signIn.focus();
    await userEvent.keyboard('{Enter}');
    expect(wifiApi.checkConnectivity).toHaveBeenCalledWith({
      networkId: network.id,
      simulateSignIn: true,
    });
    stream.state = {
      ...fixture,
      provider: 'network-manager',
      connection,
      providerAvailable: false,
    };
    rerender(<WifiPage query="" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByText('Check again')).not.toBeInTheDocument();
    stream.state = {
      ...fixture,
      provider: 'network-manager',
      connection: { ...connection, connectivity: 'unknown' },
      canCheckConnectivity: false,
    };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Internet status unknown')).toBeVisible();
    expect(screen.queryByText('Check again')).not.toBeInTheDocument();
    expect(screen.queryByText('No internet access')).not.toBeInTheDocument();
  });

  it('retries a failed automatic save only for the eligible active network', async () => {
    stream.status = 'online';
    stream.state = {
      ...fixture,
      provider: 'network-manager',
      canRememberConnection: true,
      connection: {
        network,
        profileId: null,
        connectivity: 'internet',
        ipAddress: null,
        macAddress: null,
      },
      recentOperations: [
        {
          id: fixture.instanceId,
          kind: 'connect',
          networkId: network.id,
          result: { status: 'success', warning: 'PROFILE_SAVE_FAILED' },
        },
      ],
    };
    const { rerender } = render(<WifiPage query="" />);
    await userEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    expect(wifiApi.retrySave).toHaveBeenCalledWith(network.id);
    stream.state = {
      ...stream.state,
      connection: { ...stream.state.connection!, profileId: fixture.instanceId },
      canRememberConnection: false,
    };
    rerender(<WifiPage query="" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers temporary connections with no auto-connect or system connection controls', async () => {
    stream.status = 'online';
    const live: WifiState = {
      ...fixture,
      provider: 'network-manager',
      canManage: false,
      canManageProfiles: false,
      canConnect: true,
      canDisconnect: false,
    };
    stream.state = live;
    const user = userEvent.setup();
    const { rerender } = render(<WifiPage query="" />);
    expect(screen.getByText('Live Wi-Fi · Temporary connections')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Wi-Fi' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Connect to Cedar House' }));
    expect(screen.queryByRole('switch', { name: 'Connect automatically' })).not.toBeInTheDocument();
    expect(screen.getByText(/This connection lasts/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Wi-Fi password'), 'temporary-key');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(wifiApi.connect).toHaveBeenCalledWith({
      networkId: network.id,
      password: 'temporary-key',
      autoConnect: false,
    });
    expect(screen.getByLabelText('Wi-Fi password')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Cancel connection' }));
    stream.state = {
      ...live,
      connection: {
        network,
        profileId: null,
        connectivity: 'unknown',
        ipAddress: null,
        macAddress: null,
      },
    };
    rerender(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Details for Cedar House' }));
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
    stream.state = { ...stream.state, canDisconnect: true };
    rerender(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(wifiApi.disconnect).toHaveBeenCalledOnce();
  });

  it('keeps recovery visible in the join dialog after a service outage or saved authentication failure', async () => {
    const saved = {
      uuid: fixture.instanceId,
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      autoConnect: false,
    };
    const live: WifiState = { ...fixture, provider: 'network-manager', profiles: [saved] };
    stream.state = live;
    stream.status = 'online';
    const user = userEvent.setup();
    const { rerender } = render(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Details for Cedar House' }));
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    stream.status = 'unavailable';
    rerender(<WifiPage query="" />);
    const join = within(screen.getByRole('dialog'));
    expect(join.getByRole('alert')).toHaveTextContent('Wi-Fi service unavailable');
    expect(join.getByRole('button', { name: 'Connect' })).toBeDisabled();
    stream.status = 'online';
    rerender(<WifiPage query="" />);
    await user.click(join.getByRole('button', { name: 'Connect' }));
    stream.state = {
      ...live,
      recentOperations: [
        {
          id: fixture.instanceId,
          kind: 'connect',
          networkId: network.id,
          result: { status: 'failed', code: 'AUTHENTICATION_FAILED' },
        },
      ],
    };
    rerender(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Review saved network' }));
    expect(screen.getByRole('button', { name: 'Forget network…' })).toBeVisible();
    expect(wifiApi.forget).not.toHaveBeenCalled();
  });

  it('saves after connecting and reconnects using the saved profile', async () => {
    const id = 'c2dcdb18-54e5-436b-9352-19f748422083';
    const operationId = '4bf591e3-627e-4d35-a35f-2ce25f2ee07e';
    const saved = {
      uuid: id,
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      autoConnect: false,
    };
    const live: WifiState = {
      ...fixture,
      provider: 'network-manager',
      canManage: false,
      canManageProfiles: true,
    };
    const connection: NonNullable<WifiState['connection']> = {
      network,
      profileId: id,
      connectivity: 'unknown',
      ipAddress: null,
      macAddress: null,
    };
    stream.status = 'online';
    stream.state = live;
    const { rerender } = render(<WifiPage query="" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Connect to Cedar House' }));
    expect(screen.getByText('This network will be saved after it connects.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Wi-Fi password'), 'test-password');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(wifiApi.connect).toHaveBeenLastCalledWith({
      networkId: network.id,
      password: 'test-password',
      autoConnect: false,
    });
    stream.state = {
      ...live,
      operations: [{ id: operationId, kind: 'connect', networkId: network.id, phase: 'saving' }],
    };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Saving network…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel connection' })).toBeDisabled();

    stream.state = {
      ...live,
      connection,
      profiles: [saved],
      recentOperations: [
        { id: operationId, kind: 'connect', networkId: network.id, result: { status: 'success' } },
      ],
    };
    rerender(<WifiPage query="" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Details for Cedar House' }));
    expect(screen.queryByRole('button', { name: 'Remember network' })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Connect automatically' })).not.toBeChecked();
    await user.click(screen.getByRole('switch', { name: 'Connect automatically' }));
    expect(wifiApi.updateProfile).toHaveBeenCalledWith(id, { autoConnect: true });

    await user.keyboard('{Escape}');
    stream.state = { ...live, connection: { ...connection, profileId: null }, profiles: [saved] };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Cedar House')).toBeInTheDocument();
    expect(screen.queryByText('Known networks')).not.toBeInTheDocument();

    stream.state = { ...live, profiles: [saved] };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Known networks')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View Cedar House' }));
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.queryByLabelText('Wi-Fi password')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(wifiApi.connect).toHaveBeenLastCalledWith({
      networkId: network.id,
      profileId: id,
      password: undefined,
      autoConnect: false,
    });
  });

  it('shows radio, scanning, and adapter states', () => {
    stream.status = 'online';
    stream.state = {
      ...fixture,
      networks: [],
      scan: { status: 'scanning', lastCompletedAt: null },
    };
    const { rerender } = render(<WifiPage query="" />);
    expect(screen.getByRole('status')).toHaveTextContent('Scanning');
    stream.state = { ...fixture, enabled: false };
    rerender(<WifiPage query="" />);
    expect(screen.getByText('Wi-Fi is off')).toBeInTheDocument();
    stream.state = { ...fixture, adapter: 'missing', enabled: false };
    rerender(<WifiPage query="" />);
    expect(screen.getByRole('switch', { name: 'Wi-Fi' })).toBeDisabled();
    expect(screen.getByText('No Wi-Fi adapter')).toBeInTheDocument();
  });
});

describe('Wi-Fi dialogs', () => {
  it('labels the password, toggles visibility, clears the submitted value, and announces a failed join', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const close = vi.fn();
    const controls = { network, busy: false, pending: false, onSubmit, onClose: close };
    const { rerender } = render(<JoinDialog {...controls} />);
    const dialog = screen.getByRole('dialog', { name: 'Join Cedar House' });
    const password = within(dialog).getByLabelText('Wi-Fi password');
    await user.type(password, 'fictional-key');
    await user.click(within(dialog).getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    await user.click(within(dialog).getByRole('button', { name: 'Connect' }));
    expect(onSubmit).toHaveBeenCalledWith('fictional-key', true);
    expect(password).toHaveValue('');
    rerender(
      <JoinDialog {...controls} result={{ status: 'failed', code: 'INCORRECT_PASSWORD' }} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Incorrect password');
    await user.keyboard('{Escape}');
    expect(close).toHaveBeenCalledOnce();
  });

  it('forgets the unique saved profile from current network details without an active UUID', async () => {
    const saved = {
      uuid: 'c2dcdb18-54e5-436b-9352-19f748422083',
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      autoConnect: false,
    };
    stream.status = 'online';
    stream.state = {
      ...fixture,
      provider: 'network-manager',
      canDisconnect: false,
      connection: {
        network,
        profileId: null,
        connectivity: 'internet',
        ipAddress: null,
        macAddress: null,
      },
      profiles: [saved],
    };
    const user = userEvent.setup();
    const { rerender } = render(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Details for Cedar House' }));
    await user.click(screen.getByRole('button', { name: 'Forget network…' }));
    expect(wifiApi.forget).not.toHaveBeenCalled();

    const duplicate = { ...saved, uuid: fixture.instanceId };
    stream.state = { ...stream.state, profiles: [saved, duplicate] };
    rerender(<WifiPage query="" />);
    expect(screen.queryByRole('button', { name: /Forget network/ })).not.toBeInTheDocument();

    stream.state = { ...stream.state, profiles: [saved] };
    rerender(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Forget network…' }));
    vi.mocked(wifiApi.forget).mockResolvedValueOnce({ ...stream.state, profiles: [] });
    await user.click(screen.getByRole('button', { name: 'Forget network' }));
    expect(wifiApi.forget).toHaveBeenCalledWith(saved.uuid);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/A separate connection/)).toBeInTheDocument();
  });

  it('keeps the confirmed profile available to retry if deletion fails after disconnect', async () => {
    const saved = {
      uuid: fixture.instanceId,
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      autoConnect: true,
    };
    stream.status = 'online';
    stream.state = {
      ...fixture,
      provider: 'network-manager',
      connection: {
        network,
        profileId: saved.uuid,
        connectivity: 'internet',
        ipAddress: null,
        macAddress: null,
      },
      profiles: [saved],
    };
    const user = userEvent.setup();
    const { rerender } = render(<WifiPage query="" />);
    await user.click(screen.getByRole('button', { name: 'Details for Cedar House' }));
    await user.click(screen.getByRole('button', { name: 'Forget network…' }));
    vi.mocked(wifiApi.forget).mockRejectedValueOnce(new Error());
    await user.click(screen.getByRole('button', { name: 'Forget network' }));
    stream.state = { ...stream.state, connection: null };
    rerender(<WifiPage query="" />);
    const confirmation = screen.getByRole('dialog', { name: 'Forget Cedar House?' });
    expect(within(confirmation).getByRole('alert')).toBeVisible();
    vi.mocked(wifiApi.forget).mockResolvedValueOnce({ ...stream.state, profiles: [] });
    await user.click(within(confirmation).getByRole('button', { name: 'Forget network' }));
    expect(wifiApi.forget).toHaveBeenLastCalledWith(saved.uuid);
    stream.state = { ...stream.state, profiles: [] };
    rerender(<WifiPage query="" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Connect to Cedar House' }));
    expect(screen.getByLabelText('Wi-Fi password')).toBeVisible();
  });

  it('displays details and asks for confirmation before forgetting', async () => {
    const profile = {
      uuid: 'fad81593-be6b-4799-ba6e-1acf1fed8d0d',
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      autoConnect: true,
    };
    const onForget = vi.fn();
    const onAutomatic = vi.fn();
    render(
      <DetailsDialog
        network={network}
        profile={profile}
        displayNetwork={network}
        canConnect
        canManage
        busy={false}
        connection={{
          network,
          profileId: profile.uuid,
          connectivity: 'limited',
          ipAddress: '192.168.42.23',
          macAddress: '02:50:45:41:4b:01',
        }}
        onClose={vi.fn()}
        onJoin={vi.fn()}
        onDisconnect={vi.fn()}
        onForget={onForget}
        onAutomatic={onAutomatic}
      />,
    );
    expect(screen.getByText('192.168.42.23')).toBeInTheDocument();
    expect(screen.getByText('No internet access')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name: 'Connect automatically' }));
    expect(onAutomatic).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole('button', { name: 'Forget network…' }));
    expect(screen.getByRole('dialog', { name: 'Forget Cedar House?' })).toBeInTheDocument();
    expect(onForget).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Forget network' }));
    expect(onForget).toHaveBeenCalledOnce();
  });
});
