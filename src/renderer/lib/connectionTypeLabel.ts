import type { ConnectionType } from './types';

/**
 * The transport shown after the connection status in the header, for example
 * "Configured (TCP)". MeshCore keeps its companion TCP socket under the `http`
 * connection type, so with `httpIsTcpSocket` that type reads TCP, not HTTP.
 */
export function connectionTypeHeaderLabel(
  connectionType: ConnectionType,
  httpIsTcpSocket: boolean,
): string {
  if (connectionType === 'http' && httpIsTcpSocket) return 'TCP';
  return connectionType.toUpperCase();
}
