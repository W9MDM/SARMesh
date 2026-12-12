import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meshtasticDmKeyBackupStorageKey } from '../lib/meshtasticDmKeyBackupStorage';
import { renderWithToast } from '../lib/testRenderHelpers';
import SecurityPanel from './SecurityPanel';

vi.mock('../lib/writeClipboardText', () => ({
  writeClipboardText: vi.fn().mockResolvedValue(undefined),
}));

function makeSecurityConfig() {
  return {
    publicKey: new Uint8Array(32).fill(0x01),
    privateKey: new Uint8Array(32).fill(0x02),
    adminKey: [] as Uint8Array[],
    isManaged: false,
    serialEnabled: false,
    debugLogApiEnabled: false,
    adminChannelEnabled: false,
  };
}

describe('SecurityPanel', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.clear();
    vi.mocked(window.electronAPI.safeStorage.isAvailable).mockResolvedValue(false);
    vi.mocked(window.electronAPI.safeStorage.encrypt).mockResolvedValue(null);
    vi.mocked(window.electronAPI.safeStorage.decrypt).mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows connect hint when disconnected', () => {
    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected={false}
        securityConfig={makeSecurityConfig()}
      />,
    );
    expect(
      screen.getByText('Connect to a device to manage security settings.'),
    ).toBeInTheDocument();
  });

  it('backs up keys per nodeNum when safeStorage is available', async () => {
    const user = userEvent.setup();
    vi.mocked(window.electronAPI.safeStorage.isAvailable).mockResolvedValue(true);
    vi.mocked(window.electronAPI.safeStorage.encrypt).mockImplementation(async (plain) =>
      Promise.resolve(`enc:${plain}`),
    );

    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={makeSecurityConfig()}
        localNodeNum={0x100}
        localNodeLabel="Test Node"
      />,
    );

    await waitFor(() => {
      expect(
        screen.queryByText(
          'System keychain encryption is not available on this platform. Backup and restore are disabled.',
        ),
      ).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Backup Keys' }));

    await waitFor(() => {
      expect(window.electronAPI.safeStorage.encrypt).toHaveBeenCalled();
    });
    expect(localStorage.getItem(meshtasticDmKeyBackupStorageKey(0x100))).toBeTruthy();
  });

  it('shows MeshCore sign section when protocol is meshcore', async () => {
    vi.mocked(window.electronAPI.safeStorage.isAvailable).mockResolvedValue(true);
    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={null}
        protocol="meshcore"
        meshcorePublicKey={new Uint8Array(32).fill(0x05)}
        meshcoreNodeId={0x300}
        onSignData={vi.fn().mockResolvedValue(new Uint8Array(8))}
        onExportPrivateKey={vi.fn().mockResolvedValue(new Uint8Array(32))}
      />,
    );
    expect(screen.getByLabelText('Sign Data')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Backup Keys' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Regenerate Keys' })).not.toBeInTheDocument();
  });

  it('Regenerate Keys sends a real generated keypair, never zero-filled keys', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    const onCommit = vi.fn().mockResolvedValue(undefined);
    renderWithToast(
      <SecurityPanel
        onSetConfig={onSetConfig}
        onCommit={onCommit}
        isConnected
        securityConfig={makeSecurityConfig()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Regenerate Keys' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalledTimes(1);
    });
    const sent = onSetConfig.mock.calls[0]?.[0] as {
      payloadVariant: { case: string; value: { publicKey: Uint8Array; privateKey: Uint8Array } };
    };
    expect(sent.payloadVariant.case).toBe('security');
    const { publicKey, privateKey } = sent.payloadVariant.value;
    expect(privateKey).toHaveLength(32);
    expect(publicKey).toHaveLength(32);
    expect(privateKey.some((b) => b !== 0)).toBe(true);
    expect(publicKey.some((b) => b !== 0)).toBe(true);
    expect(Array.from(privateKey)).not.toEqual(Array.from(makeSecurityConfig().privateKey));
    expect(onCommit).toHaveBeenCalled();
  });

  it('keeps packet_signature_policy on a remote save that has no private key', async () => {
    const user = userEvent.setup();
    const onSetConfig = vi.fn().mockResolvedValue(undefined);
    // 2.8 strips private_key from remote get_config replies.
    const remoteConfig: { privateKey?: Uint8Array; packetSignaturePolicy: number } & Omit<
      ReturnType<typeof makeSecurityConfig>,
      'privateKey'
    > = { ...makeSecurityConfig(), packetSignaturePolicy: 2 };
    delete remoteConfig.privateKey;
    renderWithToast(
      <SecurityPanel
        onSetConfig={onSetConfig}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={remoteConfig}
        configTarget={{ mode: 'remote', nodeNum: 0x200, isReady: true, isLoading: false }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Apply Settings' }));

    await waitFor(() => {
      expect(onSetConfig).toHaveBeenCalledTimes(1);
    });
    const sent = (onSetConfig.mock.calls[0]?.[0] as { payloadVariant: { value: object } })
      .payloadVariant.value;
    expect(sent).toMatchObject({ packetSignaturePolicy: 2, adminChannelEnabled: false });
    expect(sent).not.toHaveProperty('privateKey');
  });

  it('hides key backup when configuring a remote target', () => {
    renderWithToast(
      <SecurityPanel
        onSetConfig={vi.fn().mockResolvedValue(undefined)}
        onCommit={vi.fn().mockResolvedValue(undefined)}
        isConnected
        securityConfig={makeSecurityConfig()}
        configTarget={{ mode: 'remote', nodeNum: 0x200, isReady: true, isLoading: false }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Backup Keys' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Regenerate Keys' })).not.toBeInTheDocument();
  });
});
