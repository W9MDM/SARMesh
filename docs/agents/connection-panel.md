# Agent reference: Connection panel helpers

Deep subsystem reference for AI assistants. Open this when a task touches ConnectionPanel error humanization, last-connection rehydrate, storage migrations, or MeshCore chat-channel filtering. Hard rules live in [`AGENTS.md`](../../AGENTS.md).

- **Error humanization:** `connectionPanelErrorHumanize.ts` — serial/HTTP/BLE user-facing hints (i18n); uses `electronAPI.getPlatform()`. An empty return means "show no error": MeshCore setup aborts, and a closed Web Serial port picker (`isSerialPortPickerCancelError` in `serialPortPickerCancel.ts`, the Chromium "No port selected by the user" rejection from Cancel or main's stale-picker timeout). Both runtimes log that cancel at `console.debug`, not `console.error`, and still run their connect-failure cleanup (`serialPickerCancel.contract.test.ts`).
- **Last connection / reconnect rehydrate:** `lastConnectionStorage.ts` — `mesh-client:lastConnection:<protocol>` and BLE fallback keys; rebuild RF params after wake or Noble disconnect.
- **Storage migrations:** `connectionPanelStorageMigrations.ts` — idempotent localStorage fixes on ConnectionPanel mount and from `main.tsx` before React mount (MeshCore MQTT preset reconcile, Colorado port 443 migration, Colorado region-ack auto-launch gate, and IATA topic-prefix normalization).
- **MeshCore chat channel filter:** `meshcoreConfiguredChatChannels.ts` — zero-PSK slots excluded from unread badges and chat channel pills.
