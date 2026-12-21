import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  AprsCaltopoSettings,
  AprsSettings,
  AprsTrackedClient,
  CaltopoTrackClass,
} from '@/shared/aprs-types';
import { CALTOPO_TRACK_CLASSES, isCaltopoMapId } from '@/shared/aprs-types';
import { sortByNodeLabel } from '@/shared/nodeListSort';
import { formatMeshtasticNodeId } from '@/shared/nodeNameUtils';
import {
  TAK_TEAM_COLOR_DEFAULT,
  TAK_TEAM_COLORS,
  TAK_TEAM_ROLE_DEFAULT,
  TAK_TEAM_ROLES,
  type TakTeamColor,
  type TakTeamRole,
} from '@/shared/tak-types';
import { parseTcpPortFromString, TCP_PORT_MAX, TCP_PORT_MIN } from '@/shared/tcpPort';
import { getTrackerType, TRACKER_TYPES, type TrackerTypeId } from '@/shared/tracker-types';

import { useAprsBridge } from '../hooks/useAprsBridge';
import { TrackerIcon } from './TrackerIcon';

/** A node the operator can add to the roster. */
export interface AprsCandidateNode {
  nodeId: number;
  label: string;
  hasPosition: boolean;
}

export interface AprsBridgePanelProps {
  /** Nodes currently known to the app, offered in the "add tracker" picker. */
  nodes?: AprsCandidateNode[];
}

const FIELD = 'w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm';

/** The bridge settings typed as numbers, edited as text until the field loses focus. */
type NumberField = 'localPort' | 'minInterval' | 'maxAge';

/** A whole number of seconds, 0 or more; null for anything else (empty, negative, 1.5). */
function parseSeconds(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}
const LABEL = 'text-muted mb-1 block text-xs';
const CARD = 'rounded border border-slate-800 bg-slate-900/40 p-3';

export function AprsBridgePanel({ nodes = [] }: AprsBridgePanelProps): React.JSX.Element {
  const { t } = useTranslation();
  const {
    status,
    settings,
    roster,
    recent,
    error,
    busy,
    start,
    stop,
    saveSettings,
    upsertClient,
    removeClient,
    sendTestBeacon,
  } = useAprsBridge();

  const ids = useId();
  const [draft, setDraft] = useState<AprsSettings | null>(null);
  const [pendingNode, setPendingNode] = useState('');
  const [testLat, setTestLat] = useState('41.5934');
  const [testLon, setTestLon] = useState('-87.3464');
  /** CalTopo port text while it is being typed; null shows the saved port. */
  const [caltopoPortText, setCaltopoPortText] = useState<string | null>(null);
  /** Number field text while it is being typed; a missing entry shows the saved value. */
  const [numberText, setNumberText] = useState<Partial<Record<NumberField, string | undefined>>>(
    {},
  );

  // The form edits a local draft so a half-typed port never reaches the bridge.
  const form = draft ?? settings;
  const edit = (patch: Partial<AprsSettings>): void => {
    setDraft({ ...form, ...patch });
  };
  const commit = async (): Promise<void> => {
    await saveSettings(form);
    setDraft(null);
  };
  const editCaltopo = (patch: Partial<AprsCaltopoSettings>): void => {
    edit({ caltopo: { ...form.caltopo, ...patch } });
  };
  const numberValue = (field: NumberField, saved: number): string =>
    numberText[field] ?? String(saved);
  const typeNumber = (field: NumberField, text: string): void => {
    // Keep the raw text so a cleared field stays empty while it is retyped.
    setNumberText((prev) => ({ ...prev, [field]: text }));
  };
  /**
   * On blur, save a valid number. Empty or out of range puts the saved value
   * back and saves nothing, like the CalTopo port.
   */
  const commitNumber = (
    field: NumberField,
    parse: (text: string) => number | null,
    toPatch: (value: number) => Partial<AprsSettings>,
  ): void => {
    const text = numberText[field];
    setNumberText((prev) => ({ ...prev, [field]: undefined }));
    if (text === undefined) return;
    const value = parse(text.trim());
    if (value === null) return;
    void (async () => {
      await saveSettings({ ...form, ...toPatch(value) });
      setDraft(null);
    })();
  };

  /** Checkbox and select changes save at once; there is no blur to wait for. */
  const commitCaltopo = async (patch: Partial<AprsCaltopoSettings>): Promise<void> => {
    await saveSettings({ ...form, caltopo: { ...form.caltopo, ...patch } });
    setDraft(null);
  };

  // Empty is allowed (not set up yet); anything else must be a postable map ID.
  const caltopoMapIdInvalid = form.caltopo.mapId !== '' && !isCaltopoMapId(form.caltopo.mapId);

  const rosterIds = useMemo(() => new Set(roster.map((entry) => entry.nodeId)), [roster]);
  const available = useMemo(
    () =>
      sortByNodeLabel(
        nodes.filter((node) => !rosterIds.has(node.nodeId)),
        (node) => node.label,
        (node) => node.nodeId,
      ),
    [nodes, rosterIds],
  );

  // A full callout roster runs to dozens of radios; a leader looking for one
  // team should not have to scroll a table to find it.
  const [rosterFilter, setRosterFilter] = useState('');
  const visibleRoster = useMemo(() => {
    const sorted = sortByNodeLabel(
      roster,
      (client) => client.callsign,
      (client) => client.nodeId,
    );
    const needle = rosterFilter.trim().toLowerCase();
    if (!needle) return sorted;
    return sorted.filter((client) =>
      [
        client.callsign,
        client.team,
        formatMeshtasticNodeId(client.nodeId),
        String(client.nodeId),
        t(`aprsPanel.trackerType.${getTrackerType(client.trackerType).labelKey}`),
      ]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(needle)),
    );
  }, [roster, rosterFilter, t]);

  const addTracker = async (): Promise<void> => {
    const nodeId = Number.parseInt(pendingNode, 10);
    if (!Number.isFinite(nodeId)) return;
    const type = getTrackerType('ground-team');
    await upsertClient({
      nodeId,
      callsign: `TEAM${roster.length + 1}`,
      trackerType: 'ground-team',
      symbolTable: type.symbolTable,
      symbolCode: type.symbolCode,
      enabled: true,
    });
    setPendingNode('');
  };

  const patchClient = (client: AprsTrackedClient, patch: Partial<AprsTrackedClient>): void => {
    void upsertClient({ ...client, ...patch });
  };

  /** Changing the tracker type re-derives the APRS symbol to match. */
  const changeTrackerType = (client: AprsTrackedClient, trackerType: TrackerTypeId): void => {
    const type = getTrackerType(trackerType);
    patchClient(client, {
      trackerType,
      symbolTable: type.symbolTable,
      symbolCode: type.symbolCode,
    });
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">{t('aprsPanel.title')}</h2>
        <span
          className={`rounded-full border px-2 py-0.5 text-xs ${
            status.running
              ? 'border-emerald-700 text-emerald-400'
              : 'border-slate-700 text-slate-400'
          }`}
        >
          {status.running ? t('aprsPanel.running') : t('aprsPanel.stopped')}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          className="rounded bg-sky-700 px-3 py-1 text-sm disabled:opacity-50"
          disabled={busy}
          onClick={() => void (status.running ? stop() : start())}
        >
          {status.running ? t('aprsPanel.stop') : t('aprsPanel.start')}
        </button>
      </header>

      <p className="text-muted text-sm">
        {t('aprsPanel.localHintAprsIs', { port: form.localServer.port })}
      </p>

      {error ? (
        <p className="rounded border border-red-800 bg-red-950/40 p-2 text-sm text-red-300">
          {error}
        </p>
      ) : null}
      {status.error ? (
        <p className="rounded border border-amber-800 bg-amber-950/30 p-2 text-sm text-amber-300">
          {status.error}
        </p>
      ) : null}

      {/* ── sink status ─────────────────────────────────────────────── */}
      {/* Four sinks: two to a row, or all four on a wide window, never 3 + 1. */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {status.sinks.map((sink) => (
          <div key={sink.kind} className={CARD}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">{t(`aprsPanel.sink.${sink.kind}`)}</span>
              <span className={sink.running ? 'text-xs text-emerald-400' : 'text-muted text-xs'}>
                {sink.running ? t('aprsPanel.up') : t('aprsPanel.down')}
              </span>
            </div>
            <p className="text-muted mt-1 text-xs">
              {t('aprsPanel.sinkStats', { clients: sink.clients, emitted: sink.emitted })}
            </p>
            {sink.error ? (
              <p className="mt-1 text-xs break-all text-amber-300">{sink.error}</p>
            ) : null}
          </div>
        ))}
      </div>

      {/* ── roster ──────────────────────────────────────────────────── */}
      <section className={CARD}>
        <h3 className="mb-2 text-sm font-semibold">{t('aprsPanel.rosterTitle')}</h3>
        <p className="text-muted mb-3 text-xs">{t('aprsPanel.rosterHint')}</p>

        <div className="mb-3 flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1">
            <label className={LABEL} htmlFor={`${ids}-add`}>
              {t('aprsPanel.addTracker')}
            </label>
            <select
              id={`${ids}-add`}
              className={FIELD}
              value={pendingNode}
              onChange={(e) => {
                setPendingNode(e.target.value);
              }}
            >
              <option value="">{t('aprsPanel.choose')}</option>
              {available.map((node) => (
                <option key={node.nodeId} value={node.nodeId}>
                  {node.label}
                  {node.hasPosition ? '' : ` ${t('aprsPanel.noFixSuffix')}`}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="rounded bg-slate-700 px-3 py-1 text-sm disabled:opacity-50"
            disabled={busy || !pendingNode}
            onClick={() => void addTracker()}
          >
            {t('aprsPanel.add')}
          </button>
        </div>

        {roster.length > 0 && (
          <div className="mb-2">
            <label className="sr-only" htmlFor={`${ids}-roster-search`}>
              {t('aprsPanel.rosterSearch')}
            </label>
            <input
              id={`${ids}-roster-search`}
              type="search"
              className={FIELD}
              placeholder={t('aprsPanel.rosterSearchPlaceholder')}
              value={rosterFilter}
              onChange={(e) => {
                setRosterFilter(e.target.value);
              }}
            />
          </div>
        )}

        {roster.length === 0 ? (
          <p className="text-muted py-4 text-center text-sm">{t('aprsPanel.rosterEmpty')}</p>
        ) : visibleRoster.length === 0 ? (
          <p className="text-muted py-4 text-center text-sm">
            {t('aprsPanel.rosterNoMatch', { query: rosterFilter.trim() })}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted text-left text-xs">
                  <th className="py-1 pr-2">{t('aprsPanel.colNode')}</th>
                  <th className="py-1 pr-2">{t('aprsPanel.colCallsign')}</th>
                  <th className="py-1 pr-2">{t('aprsPanel.colTeam')}</th>
                  <th className="py-1 pr-2">{t('aprsPanel.colType')}</th>
                  <th className="py-1 pr-2">{t('aprsPanel.colTakColor')}</th>
                  <th className="py-1 pr-2">{t('aprsPanel.colTakRole')}</th>
                  <th className="py-1 pr-2">{t('aprsPanel.colOn')}</th>
                  <th className="py-1">
                    <span className="sr-only">{t('aprsPanel.colActions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleRoster.map((client) => (
                  <tr key={client.nodeId} className="border-t border-slate-800">
                    <td className="py-1 pr-2">
                      <span className="flex items-center gap-2">
                        <TrackerIcon
                          trackerType={client.trackerType}
                          className="h-4 w-4 text-sky-400"
                        />
                        <span className="font-mono text-xs">
                          {formatMeshtasticNodeId(client.nodeId)}
                        </span>
                      </span>
                    </td>
                    <td className="py-1 pr-2">
                      <input
                        className={FIELD}
                        aria-label={t('aprsPanel.colCallsign')}
                        defaultValue={client.callsign}
                        onBlur={(e) => {
                          patchClient(client, { callsign: e.target.value });
                        }}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <input
                        className={FIELD}
                        aria-label={t('aprsPanel.colTeam')}
                        defaultValue={client.team ?? ''}
                        onBlur={(e) => {
                          patchClient(client, { team: e.target.value });
                        }}
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <select
                        className={FIELD}
                        aria-label={t('aprsPanel.colType')}
                        value={client.trackerType}
                        onChange={(e) => {
                          changeTrackerType(client, e.target.value as TrackerTypeId);
                        }}
                      >
                        {TRACKER_TYPES.map((type) => (
                          <option key={type.id} value={type.id}>
                            {t(`aprsPanel.trackerType.${type.labelKey}`)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1 pr-2">
                      {/* TAK's own color names: CoT carries them as written. */}
                      <select
                        className={FIELD}
                        aria-label={t('aprsPanel.colTakColor')}
                        value={client.takColor ?? TAK_TEAM_COLOR_DEFAULT}
                        onChange={(e) => {
                          patchClient(client, { takColor: e.target.value as TakTeamColor });
                        }}
                      >
                        {TAK_TEAM_COLORS.map((color) => (
                          <option key={color} value={color}>
                            {color}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1 pr-2">
                      {/* TAK's own role names: CoT carries them as written. */}
                      <select
                        className={FIELD}
                        aria-label={t('aprsPanel.colTakRole')}
                        value={client.takRole ?? TAK_TEAM_ROLE_DEFAULT}
                        onChange={(e) => {
                          patchClient(client, { takRole: e.target.value as TakTeamRole });
                        }}
                      >
                        {TAK_TEAM_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1 pr-2">
                      <input
                        type="checkbox"
                        checked={client.enabled}
                        aria-label={t('aprsPanel.colOn')}
                        onChange={(e) => {
                          patchClient(client, { enabled: e.target.checked });
                        }}
                      />
                    </td>
                    <td className="py-1">
                      <button
                        type="button"
                        className="text-xs text-red-400"
                        onClick={() => void removeClient(client.nodeId)}
                      >
                        {t('aprsPanel.remove')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-muted mt-2 text-xs">{t('aprsPanel.takTeamHelp')}</p>
          </div>
        )}
      </section>

      {/* ── settings ────────────────────────────────────────────────── */}
      <section className={CARD}>
        <h3 className="mb-2 text-sm font-semibold">{t('aprsPanel.settingsTitle')}</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={LABEL} htmlFor={`${ids}-host`}>
              {t('aprsPanel.bindAddress')}
            </label>
            <input
              id={`${ids}-host`}
              className={FIELD}
              value={form.localServer.host}
              onChange={(e) => {
                edit({ localServer: { ...form.localServer, host: e.target.value } });
              }}
              onBlur={() => void commit()}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-port`}>
              {t('aprsPanel.port')}
            </label>
            <input
              id={`${ids}-port`}
              className={FIELD}
              type="number"
              min={TCP_PORT_MIN}
              max={TCP_PORT_MAX}
              value={numberValue('localPort', form.localServer.port)}
              onChange={(e) => {
                typeNumber('localPort', e.target.value);
              }}
              onBlur={() => {
                const saved = form.localServer.port;
                commitNumber(
                  'localPort',
                  (text) => {
                    const port = parseTcpPortFromString(text, saved);
                    return port === saved ? null : port;
                  },
                  (port) => ({ localServer: { ...form.localServer, port } }),
                );
              }}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-interval`}>
              {t('aprsPanel.minInterval')}
            </label>
            <input
              id={`${ids}-interval`}
              className={FIELD}
              type="number"
              min={0}
              step={1}
              value={numberValue('minInterval', form.minIntervalSeconds)}
              onChange={(e) => {
                typeNumber('minInterval', e.target.value);
              }}
              onBlur={() => {
                commitNumber('minInterval', parseSeconds, (minIntervalSeconds) => ({
                  minIntervalSeconds,
                }));
              }}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-age`}>
              {t('aprsPanel.maxAge')}
            </label>
            <input
              id={`${ids}-age`}
              className={FIELD}
              type="number"
              min={0}
              step={1}
              value={numberValue('maxAge', form.maxAgeSeconds)}
              onChange={(e) => {
                typeNumber('maxAge', e.target.value);
              }}
              onBlur={() => {
                commitNumber('maxAge', parseSeconds, (maxAgeSeconds) => ({ maxAgeSeconds }));
              }}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL} htmlFor={`${ids}-comment`}>
              {t('aprsPanel.commentSuffix')}
            </label>
            <input
              id={`${ids}-comment`}
              className={FIELD}
              value={form.commentSuffix}
              onChange={(e) => {
                edit({ commentSuffix: e.target.value });
              }}
              onBlur={() => void commit()}
            />
          </div>
        </div>
      </section>

      {/* ── CalTopo Desktop ─────────────────────────────────────────── */}
      <section className={CARD}>
        <h3 className="mb-1 text-sm font-semibold">{t('aprsPanel.caltopoTitle')}</h3>
        <p className="text-muted mb-3 text-xs">{t('aprsPanel.caltopoHint')}</p>
        <label className="mb-3 flex items-center gap-2 text-sm" htmlFor={`${ids}-ct-on`}>
          <input
            id={`${ids}-ct-on`}
            type="checkbox"
            checked={form.caltopo.enabled}
            onChange={(e) => void commitCaltopo({ enabled: e.target.checked })}
          />
          {t('aprsPanel.caltopoEnabled')}
        </label>
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <label className={LABEL} htmlFor={`${ids}-ct-map`}>
              {t('aprsPanel.caltopoMapId')}
            </label>
            <input
              id={`${ids}-ct-map`}
              className={FIELD}
              value={form.caltopo.mapId}
              aria-invalid={caltopoMapIdInvalid}
              aria-describedby={caltopoMapIdInvalid ? `${ids}-ct-map-error` : undefined}
              onChange={(e) => {
                editCaltopo({ mapId: e.target.value.trim() });
              }}
              onBlur={() => {
                // The bridge would refuse it; keep the draft so the hint stays visible.
                if (caltopoMapIdInvalid) return;
                void commit();
              }}
            />
            {caltopoMapIdInvalid ? (
              <p id={`${ids}-ct-map-error`} role="alert" className="mt-1 text-xs text-red-300">
                {t('aprsPanel.caltopoMapIdInvalid')}
              </p>
            ) : null}
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-ct-host`}>
              {t('aprsPanel.caltopoHost')}
            </label>
            <input
              id={`${ids}-ct-host`}
              className={FIELD}
              value={form.caltopo.host}
              onChange={(e) => {
                editCaltopo({ host: e.target.value });
              }}
              onBlur={() => void commit()}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-ct-port`}>
              {t('aprsPanel.port')}
            </label>
            <input
              id={`${ids}-ct-port`}
              className={FIELD}
              type="number"
              min={TCP_PORT_MIN}
              max={TCP_PORT_MAX}
              value={caltopoPortText ?? String(form.caltopo.port)}
              onChange={(e) => {
                // Keep the raw text so a cleared field stays empty while retyped.
                setCaltopoPortText(e.target.value);
              }}
              onBlur={() => {
                const text = caltopoPortText;
                setCaltopoPortText(null);
                if (text === null) return;
                // Out of range or empty reverts to the saved port; nothing is saved.
                const port = parseTcpPortFromString(text.trim(), form.caltopo.port);
                if (port !== form.caltopo.port) void commitCaltopo({ port });
              }}
            />
          </div>
          <div>
            <label className={LABEL} htmlFor={`${ids}-ct-class`}>
              {t('aprsPanel.caltopoTrackClass')}
            </label>
            <select
              id={`${ids}-ct-class`}
              className={FIELD}
              value={form.caltopo.trackClass}
              onChange={(e) =>
                void commitCaltopo({ trackClass: e.target.value as CaltopoTrackClass })
              }
            >
              {CALTOPO_TRACK_CLASSES.map((value) => (
                <option key={value} value={value}>
                  {value === 'Shape'
                    ? t('aprsPanel.caltopoTrackShape')
                    : t('aprsPanel.caltopoTrackTrack')}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* ── verify ──────────────────────────────────────────────────── */}
      <section className={CARD}>
        <h3 className="mb-1 text-sm font-semibold">{t('aprsPanel.verifyTitle')}</h3>
        <p className="text-muted mb-2 text-xs">{t('aprsPanel.verifyHint')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${FIELD} max-w-32`}
            value={testLat}
            aria-label={t('aprsPanel.latitude')}
            onChange={(e) => {
              setTestLat(e.target.value);
            }}
          />
          <input
            className={`${FIELD} max-w-32`}
            value={testLon}
            aria-label={t('aprsPanel.longitude')}
            onChange={(e) => {
              setTestLon(e.target.value);
            }}
          />
          <button
            type="button"
            className="rounded bg-slate-700 px-3 py-1 text-sm disabled:opacity-50"
            disabled={busy || !status.running}
            onClick={() =>
              void sendTestBeacon('TEST-1', Number.parseFloat(testLat), Number.parseFloat(testLon))
            }
          >
            {t('aprsPanel.sendTest')}
          </button>
        </div>
      </section>

      {/* ── recent beacons ──────────────────────────────────────────── */}
      <section className={CARD}>
        <h3 className="mb-2 text-sm font-semibold">{t('aprsPanel.recentTitle')}</h3>
        {recent.length === 0 ? (
          <p className="text-muted py-3 text-center text-sm">{t('aprsPanel.recentEmpty')}</p>
        ) : (
          <ul className="max-h-64 overflow-y-auto font-mono text-xs">
            {recent.map((record, index) => (
              <li key={`${record.time}-${index}`} className="flex gap-2 py-0.5">
                <span className="text-muted shrink-0">
                  {new Date(record.time).toLocaleTimeString()}
                </span>
                <span className="break-all">{record.frame}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default AprsBridgePanel;
