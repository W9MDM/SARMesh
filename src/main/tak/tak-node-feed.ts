import type { MeshNode } from '../../renderer/lib/types';
import { sanitizeLogMessage } from '../sanitize-log-message';

/** The part of the TAK server manager the node feed needs. */
export interface TakNodeSink {
  onNodeUpdate(node: Partial<MeshNode> & { node_id: number }): void;
}

function finiteNumber(value: unknown): number | undefined {
  if (value == null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Builds the TAK update for a node saved through db:saveNode. Only fields that
 * are present and valid are included, so a save without a position does not
 * erase a position the TAK cache already holds. Returns null when the node id
 * is not a positive finite number.
 */
export function buildTakNodeUpdate(
  node: Record<string, unknown>,
): (Partial<MeshNode> & { node_id: number }) | null {
  const nodeId = finiteNumber(node.node_id);
  if (nodeId === undefined || nodeId <= 0) return null;

  const update: Partial<MeshNode> & { node_id: number } = { node_id: nodeId };

  const latitude = finiteNumber(node.latitude);
  const longitude = finiteNumber(node.longitude);
  // Meshtastic reports 0,0 when a node has no fix; that is not a position.
  const hasPosition =
    latitude !== undefined &&
    longitude !== undefined &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !(latitude === 0 && longitude === 0);
  if (hasPosition) {
    update.latitude = latitude;
    update.longitude = longitude;
  }

  const altitude = finiteNumber(node.altitude);
  if (altitude !== undefined) update.altitude = altitude;
  const battery = finiteNumber(node.battery);
  if (battery !== undefined) update.battery = battery;
  const lastHeard = finiteNumber(node.last_heard);
  if (lastHeard !== undefined) update.last_heard = lastHeard;
  const shortName = nonEmptyString(node.short_name);
  if (shortName !== undefined) update.short_name = shortName;
  const longName = nonEmptyString(node.long_name);
  if (longName !== undefined) update.long_name = longName;

  return update;
}

/**
 * Offers a node saved through db:saveNode to the TAK server, so nodes heard
 * over RF (BLE, serial, TCP) reach TAK clients, not only MQTT nodes. Does
 * nothing when the TAK server was never started. Never throws.
 */
export function offerNodeToTak(sink: TakNodeSink | null, node: Record<string, unknown>): void {
  if (!sink) return;
  const update = buildTakNodeUpdate(node);
  if (!update) return;
  try {
    sink.onNodeUpdate(update);
  } catch (err) {
    console.warn(
      '[tak] node update failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}
