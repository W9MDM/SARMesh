import { useEffect, useRef, useState } from 'react';

import {
  TAK_ONLY_LISTED_UNITS_DEFAULT,
  TAK_STALE_MINUTES_DEFAULT,
  type TakChatChannel,
  type TAKClientInfo,
  type TAKServerStatus,
  type TAKSettings,
} from '@/shared/tak-types';

const DEFAULT_SETTINGS: TAKSettings = {
  enabled: false,
  port: 8089,
  serverName: 'sarmesh',
  requireClientCert: true,
  autoStart: false,
  staleMinutes: TAK_STALE_MINUTES_DEFAULT,
  onlyListedUnits: TAK_ONLY_LISTED_UNITS_DEFAULT,
  chatDmChannel: null,
  chatGroupChannel: null,
};

interface UseTakServerResult {
  status: TAKServerStatus;
  clients: TAKClientInfo[];
  settings: TAKSettings;
  isLoading: boolean;
  error: string | null;
  takClientLoss: boolean;
  setSettings: (s: TAKSettings) => void;
  start: (s: TAKSettings) => Promise<void>;
  stop: () => Promise<void>;
  setStaleMinutes: (minutes: number) => Promise<void>;
  setChatChannels: (dm: TakChatChannel | null, group: TakChatChannel | null) => Promise<void>;
  generateDataPackage: () => Promise<void>;
  regenerateCertificates: () => Promise<void>;
}

export function useTakServer(): UseTakServerResult {
  const [status, setStatus] = useState<TAKServerStatus>({
    running: false,
    port: DEFAULT_SETTINGS.port,
    clientCount: 0,
  });
  const [clients, setClients] = useState<TAKClientInfo[]>([]);
  const [settings, setSettings] = useState<TAKSettings>(DEFAULT_SETTINGS);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [takClientLoss, setTakClientLoss] = useState(false);
  const statusRef = useRef(status);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    // Show the saved settings, so a restart keeps the panel in step with the file.
    void window.electronAPI.tak
      .getSettings()
      .then((saved) => {
        if (saved) setSettings({ ...DEFAULT_SETTINGS, ...saved });
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
    void window.electronAPI.tak
      .getStatus()
      .then(setStatus)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
    void window.electronAPI.tak
      .getConnectedClients()
      .then(setClients)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });

    const unsubStatus = window.electronAPI.tak.onStatus((s) => {
      setStatus(s);
      if (s.error) setError(s.error);
      else setError(null);
      if (!s.running) setTakClientLoss(false);
    });
    const unsubConnected = window.electronAPI.tak.onClientConnected((client) => {
      setClients((prev) => [...prev, client]);
      setTakClientLoss(false);
    });
    const unsubDisconnected = window.electronAPI.tak.onClientDisconnected((id) => {
      setClients((prev) => prev.filter((c) => c.id !== id));
      if (statusRef.current.running) setTakClientLoss(true);
    });

    return () => {
      unsubStatus();
      unsubConnected();
      unsubDisconnected();
    };
  }, []);

  const start = async (s: TAKSettings) => {
    setIsLoading(true);
    setError(null);
    setTakClientLoss(false);
    try {
      await window.electronAPI.tak.start(s);
      setSettings(s);
    } catch (err) {
      console.debug('[TakServer] start error:', err instanceof Error ? err.message : err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const stop = async () => {
    setIsLoading(true);
    setError(null);
    setTakClientLoss(false);
    try {
      await window.electronAPI.tak.stop();
    } catch (err) {
      console.debug('[TakServer] stop error:', err instanceof Error ? err.message : err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const setStaleMinutes = async (minutes: number) => {
    setError(null);
    try {
      await window.electronAPI.tak.setStaleMinutes(minutes);
      setSettings((prev) => ({ ...prev, staleMinutes: minutes }));
    } catch (err) {
      console.debug('[TakServer] setStaleMinutes error:', err instanceof Error ? err.message : err);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const setChatChannels = async (dm: TakChatChannel | null, group: TakChatChannel | null) => {
    setError(null);
    try {
      await window.electronAPI.tak.setChatChannels({ dm, group });
      setSettings((prev) => ({ ...prev, chatDmChannel: dm, chatGroupChannel: group }));
    } catch (err) {
      console.debug('[TakServer] setChatChannels error:', err instanceof Error ? err.message : err);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const generateDataPackage = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await window.electronAPI.tak.generateDataPackage();
    } catch (err) {
      console.debug(
        '[TakServer] generateDataPackage error:',
        err instanceof Error ? err.message : err,
      );
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  const regenerateCertificates = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await window.electronAPI.tak.regenerateCertificates();
    } catch (err) {
      console.debug(
        '[TakServer] regenerateCertificates error:',
        err instanceof Error ? err.message : String(err),
      );
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  };

  return {
    status,
    clients,
    settings,
    isLoading,
    error,
    takClientLoss,
    setSettings,
    start,
    stop,
    setStaleMinutes,
    setChatChannels,
    generateDataPackage,
    regenerateCertificates,
  };
}
