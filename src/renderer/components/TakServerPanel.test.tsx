import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import TakServerPanel from './TakServerPanel';

describe('TakServerPanel', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: false,
      port: 8089,
      clientCount: 0,
    });
    vi.mocked(window.electronAPI.tak.getConnectedClients).mockResolvedValue([]);
    vi.mocked(window.electronAPI.tak.onStatus).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.tak.onClientConnected).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.tak.onClientDisconnected).mockReturnValue(() => {});
  });

  it('renders stopped status initially', async () => {
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByText('Stopped')).toBeInTheDocument();
  });

  it('shows Start Server button when stopped', async () => {
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: /start server/i })).toBeInTheDocument();
  });

  it('shows Stop Server button when running', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: /stop server/i })).toBeInTheDocument();
  });

  it('calls tak.start with current settings on Start click', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /start server/i }));
    expect(window.electronAPI.tak.start).toHaveBeenCalledWith({
      enabled: true,
      port: 8089,
      serverName: 'sarmesh',
      requireClientCert: true,
      autoStart: false,
      staleMinutes: 10,
      onlyListedUnits: false,
      chatDmChannel: null,
      chatGroupChannel: null,
    });
  });

  const CHANNELS = [
    { index: 0, name: 'LongFast' },
    { index: 1, name: 'Teams' },
    { index: 2, name: 'SAR' },
  ];

  it('has both chat channels Off until chosen, and saves each choice at once', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel meshtasticChannels={CHANNELS} />);
    await act(async () => {});
    const dm = screen.getByRole('combobox', { name: /DM channel/i });
    const group = screen.getByRole('combobox', { name: /group chat channel/i });
    expect(dm).toHaveValue('off');
    expect(group).toHaveValue('off');
    expect(screen.getAllByRole('option', { name: 'Ch 2: SAR' })).toHaveLength(2);

    await user.selectOptions(dm, 'Ch 2: SAR');
    expect(window.electronAPI.tak.setChatChannels).toHaveBeenLastCalledWith({
      dm: { index: 2, name: 'SAR' },
      group: null,
    });
    await user.selectOptions(group, 'Ch 1: Teams');
    expect(window.electronAPI.tak.setChatChannels).toHaveBeenLastCalledWith({
      dm: { index: 2, name: 'SAR' },
      group: { index: 1, name: 'Teams' },
    });
    expect(dm).toHaveValue('2');
    expect(group).toHaveValue('1');

    // Starting the server keeps the chosen channels.
    await user.click(screen.getByRole('button', { name: /start server/i }));
    expect(window.electronAPI.tak.start).toHaveBeenLastCalledWith(
      expect.objectContaining({
        chatDmChannel: { index: 2, name: 'SAR' },
        chatGroupChannel: { index: 1, name: 'Teams' },
      }),
    );

    await user.selectOptions(group, 'Off');
    expect(window.electronAPI.tak.setChatChannels).toHaveBeenLastCalledWith({
      dm: { index: 2, name: 'SAR' },
      group: null,
    });
  });

  it('shows a saved channel the radio no longer has, and asks for a new choice', async () => {
    vi.mocked(window.electronAPI.tak.getSettings).mockResolvedValueOnce({
      enabled: true,
      port: 8089,
      serverName: 'sarmesh',
      requireClientCert: true,
      autoStart: false,
      chatDmChannel: { index: 2, name: 'OldName' },
      chatGroupChannel: { index: 1, name: 'Teams' },
    });
    render(<TakServerPanel meshtasticChannels={CHANNELS} />);
    await act(async () => {});
    expect(screen.getByRole('combobox', { name: /DM channel/i })).toHaveValue('gone');
    expect(screen.getByRole('combobox', { name: /group chat channel/i })).toHaveValue('1');
    expect(
      screen.getByText('Channel 2 (OldName) is no longer on the radio. Choose a channel again.'),
    ).toBeInTheDocument();
  });

  it('sends every unit by default and can send only listed units instead', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const onlyListed = screen.getByRole('checkbox', { name: /only send listed units/i });
    expect(onlyListed).not.toBeChecked();
    await user.click(onlyListed);
    await user.click(screen.getByRole('button', { name: /start server/i }));
    expect(window.electronAPI.tak.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ onlyListedUnits: true }),
    );
  });

  it('shows an error and disables Start for an out-of-range stale time', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const staleInput = screen.getByRole('spinbutton', { name: /stale time/i });
    expect(staleInput).toHaveValue(10);
    await user.clear(staleInput);
    await user.type(staleInput, '5');
    expect(screen.getByText(/stale time must be a whole number/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start server/i })).toBeDisabled();
  });

  it('applies a new stale time while the server runs', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const staleInput = screen.getByRole('spinbutton', { name: /stale time/i });
    expect(staleInput).toBeEnabled();
    await user.clear(staleInput);
    await user.type(staleInput, '480{Enter}');
    expect(window.electronAPI.tak.setStaleMinutes).toHaveBeenCalledWith(480);
  });

  it('calls tak.stop on Stop click', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /stop server/i }));
    expect(window.electronAPI.tak.stop).toHaveBeenCalled();
  });

  it('disables Start button when port is invalid', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const portInput = screen.getByRole('spinbutton', { name: /port/i });
    await user.clear(portInput);
    await user.type(portInput, '80');
    expect(screen.getByRole('button', { name: /start server/i })).toBeDisabled();
  });

  it('shows port validation error for out-of-range port', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    const portInput = screen.getByRole('spinbutton', { name: /port/i });
    await user.clear(portInput);
    await user.type(portInput, '80');
    expect(screen.getByText(/port must be 1024/i)).toBeInTheDocument();
  });

  it('calls generateDataPackage when Generate button is clicked (server running)', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 0,
    });
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /generate & reveal/i }));
    expect(window.electronAPI.tak.generateDataPackage).toHaveBeenCalled();
  });

  it('calls regenerateCertificates on Regenerate Certificates click', async () => {
    const user = userEvent.setup();
    render(<TakServerPanel />);
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: /regenerate certificates/i }));
    expect(window.electronAPI.tak.regenerateCertificates).toHaveBeenCalled();
  });

  it('shows client count in status bar when running', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 2,
    });
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText(/2 clients/i)).toBeInTheDocument();
  });

  it('shows connected clients list when running', async () => {
    vi.mocked(window.electronAPI.tak.getStatus).mockResolvedValue({
      running: true,
      port: 8089,
      clientCount: 1,
    });
    vi.mocked(window.electronAPI.tak.getConnectedClients).mockResolvedValue([
      { id: 'a', address: '10.0.0.1', callsign: 'ALPHA', connectedAt: Date.now() - 5000 },
    ]);
    render(<TakServerPanel />);
    await act(async () => {});
    expect(screen.getByText('ALPHA')).toBeInTheDocument();
  });

  it('has no axe accessibility violations', async () => {
    const { container } = render(
      <TakServerPanel meshtasticChannels={[{ index: 1, name: 'Teams' }]} />,
    );
    await act(async () => {});
    hydrateAxeThemeColors(container);
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
