import { describe, expect, it, vi } from 'vitest';

import type { DeviceTarget, FirmwareManifest } from '@/shared/meshtasticFirmware';
import {
  buildCleanInstallPlan,
  buildManifestUpdatePlan,
  buildUpdatePlan,
} from '@/shared/meshtasticFirmware';

import manifest2726 from './fixtures/meshtastic-manifest-heltec-v3-2.7.26.54e0d8d.mt.json';
import manifest283 from './fixtures/meshtastic-manifest-heltec-v3-2.8.3.65961e2.mt.json';
import type { FetchLike } from './meshtasticFirmwareCatalog';
import {
  cleanVersion,
  conventionalFileNames,
  fetchDeviceTargets,
  fetchFirmwareReleases,
  fetchTargetManifest,
  findAppFile,
  findFactoryFile,
  findFileSystemFile,
  findOtaFile,
  findTargetByPioEnv,
  findUpdateFile,
  firmwareAssetUrl,
  isUf2Architecture,
  targetManifestUrl,
} from './meshtasticFirmwareCatalog';

function jsonFetch(body: unknown, ok = true, status = 200): FetchLike {
  return vi.fn().mockResolvedValue({ ok, status, json: () => Promise.resolve(body) });
}

describe('URL building', () => {
  it('drops the v prefix the release directories do not use', () => {
    expect(cleanVersion('v2.8.0.abc1234')).toBe('2.8.0.abc1234');
    expect(cleanVersion('2.8.0')).toBe('2.8.0');
  });

  it('builds the per-target manifest url', () => {
    expect(targetManifestUrl('v2.8.0', 'heltec-v3')).toBe(
      'https://release.meshtastic.org/2.8.0/firmware-heltec-v3-2.8.0.mt.json',
    );
  });

  it('builds an asset url under the version directory', () => {
    expect(firmwareAssetUrl('v2.8.0', 'littlefs-2.8.0.bin')).toBe(
      'https://release.meshtastic.org/2.8.0/littlefs-2.8.0.bin',
    );
  });
});

describe('fetchFirmwareReleases', () => {
  const body = {
    releases: {
      stable: [
        { id: 'v2.8.0', title: '2.8.0' },
        { id: 'v2.7.9', title: '2.7.9' },
      ],
      alpha: [
        { id: 'v2.9.0', title: '2.9.0 alpha' },
        { id: 'v2.9.1', title: '2.9.1 Preview' },
      ],
    },
  };

  it('returns stable and alpha with the channel tagged', () => {
    return fetchFirmwareReleases(jsonFetch(body)).then((releases) => {
      expect(releases.filter((r) => r.channel === 'stable').map((r) => r.id)).toEqual([
        'v2.8.0',
        'v2.7.9',
      ]);
      expect(releases.find((r) => r.id === 'v2.9.0')?.channel).toBe('alpha');
    });
  });

  it('drops Preview builds — not something to put on a field radio', async () => {
    const releases = await fetchFirmwareReleases(jsonFetch(body));
    expect(releases.map((r) => r.id)).not.toContain('v2.9.1');
  });

  it('honours the limit', async () => {
    const releases = await fetchFirmwareReleases(jsonFetch(body), 1);
    expect(releases).toHaveLength(2); // one stable + one alpha
  });

  it('throws with the status rather than returning an empty list', async () => {
    await expect(fetchFirmwareReleases(jsonFetch({}, false, 503))).rejects.toThrow(/503/);
  });

  it('tolerates a response with no releases key', async () => {
    await expect(fetchFirmwareReleases(jsonFetch({}))).resolves.toEqual([]);
  });
});

describe('fetchDeviceTargets', () => {
  it('keeps only entries that name a PlatformIO target', async () => {
    const targets = await fetchDeviceTargets(
      jsonFetch([
        { platformioTarget: 'tbeam', displayName: 'T-Beam', hwModel: 4, architecture: 'esp32' },
        { displayName: 'No target', hwModel: 99, architecture: 'esp32' },
      ]),
    );
    expect(targets.map((t) => t.platformioTarget)).toEqual(['tbeam']);
  });

  it('drops Linux native boards and keeps one entry per env', async () => {
    // Shape of the live catalog: two portduino boards share the `native` env,
    // which also gave the board list duplicate React keys.
    const targets = await fetchDeviceTargets(
      jsonFetch([
        {
          platformioTarget: 'heltec-v3',
          displayName: 'Heltec V3',
          hwModel: 43,
          architecture: 'esp32-s3',
        },
        {
          platformioTarget: 'native',
          displayName: 'RAK6421 Hat+',
          hwModel: 118,
          architecture: 'portduino',
        },
        {
          platformioTarget: 'native',
          displayName: 'Elecrow Meshstick 1262',
          hwModel: 121,
          architecture: 'portduino',
        },
        {
          platformioTarget: 'rak4631',
          displayName: 'RAK4631',
          hwModel: 9,
          architecture: 'nrf52840',
        },
        {
          platformioTarget: 'heltec-v3',
          displayName: 'Heltec V3 (dup)',
          hwModel: 43,
          architecture: 'esp32-s3',
        },
        { platformioTarget: 'pico', displayName: 'Pico', hwModel: 47, architecture: 'rp2040' },
        {
          platformioTarget: 'xiao-c6',
          displayName: 'XIAO C6',
          hwModel: 0,
          architecture: 'esp32-c6',
        },
        { platformioTarget: 'mystery', displayName: 'No arch', hwModel: 0 },
      ]),
    );
    expect(targets.map((t) => t.platformioTarget)).toEqual([
      'heltec-v3',
      'rak4631',
      'pico',
      'xiao-c6',
    ]);
    expect(targets[0]?.displayName).toBe('Heltec V3');
  });

  it('throws on a failed fetch', async () => {
    await expect(fetchDeviceTargets(jsonFetch([], false, 500))).rejects.toThrow(/500/);
  });
});

describe('fetchTargetManifest', () => {
  it('returns null for a release that shipped no manifest', async () => {
    await expect(
      fetchTargetManifest(jsonFetch({}, false, 404), 'v2.5.0', 'tbeam'),
    ).resolves.toBeNull();
  });

  it('returns the manifest when present', async () => {
    const manifest: FirmwareManifest = { version: '2.8.0', files: [] };
    await expect(fetchTargetManifest(jsonFetch(manifest), 'v2.8.0', 'tbeam')).resolves.toEqual(
      manifest,
    );
  });
});

describe('findTargetByPioEnv', () => {
  const targets: DeviceTarget[] = [
    { platformioTarget: 'tbeam', displayName: 'T-Beam', hwModel: 4 },
    { platformioTarget: 'heltec-v3', displayName: 'Heltec V3', hwModel: 43 },
  ];

  it('matches the pio_env an mDNS browse reports', () => {
    expect(findTargetByPioEnv(targets, 'heltec-v3')?.displayName).toBe('Heltec V3');
  });

  it('ignores case and whitespace from the TXT record', () => {
    expect(findTargetByPioEnv(targets, '  TBEAM ')?.platformioTarget).toBe('tbeam');
  });

  it('returns undefined rather than a wrong board', () => {
    expect(findTargetByPioEnv(targets, 'unknown-board')).toBeUndefined();
    expect(findTargetByPioEnv(targets, undefined)).toBeUndefined();
    expect(findTargetByPioEnv(targets, '')).toBeUndefined();
  });
});

describe('manifest file lookup', () => {
  const manifest: FirmwareManifest = {
    version: '2.8.0',
    files: [
      { name: 'firmware-tbeam-2.8.0.bin', part_name: 'app0' },
      { name: 'firmware-tbeam-2.8.0-update.bin' },
      { name: 'littlefs-2.8.0.bin' },
      { name: 'bleota.bin' },
    ],
  };

  it('finds the app image by partition name', () => {
    expect(findAppFile(manifest, 'tbeam')).toBe('firmware-tbeam-2.8.0.bin');
  });

  it('never returns the update image as the app image', () => {
    const noPart: FirmwareManifest = {
      version: '2.8.0',
      files: [{ name: 'firmware-tbeam-2.8.0-update.bin' }, { name: 'firmware-tbeam-2.8.0.bin' }],
    };
    expect(findAppFile(noPart, 'tbeam')).toBe('firmware-tbeam-2.8.0.bin');
  });

  it('finds the update image', () => {
    expect(findUpdateFile(manifest, 'tbeam')).toBe('firmware-tbeam-2.8.0-update.bin');
  });

  it('finds the filesystem image, including the web-UI variant', () => {
    expect(findFileSystemFile(manifest)).toBe('littlefs-2.8.0.bin');
    expect(
      findFileSystemFile({ version: '2.8.0', files: [{ name: 'littlefswebui-2.8.0.bin' }] }),
    ).toBe('littlefswebui-2.8.0.bin');
  });

  it('finds the OTA image in both the legacy and 2.8+ naming', () => {
    expect(findOtaFile(manifest)).toBe('bleota.bin');
    expect(findOtaFile({ version: '2.8.0', files: [{ name: 'bleota-s3.bin' }] })).toBe(
      'bleota-s3.bin',
    );
    expect(findOtaFile({ version: '2.8.0', files: [{ name: 'mt-esp32s3-ota.bin' }] })).toBe(
      'mt-esp32s3-ota.bin',
    );
  });

  it('returns undefined when the manifest is missing or empty', () => {
    expect(findOtaFile(null)).toBeUndefined();
    expect(findAppFile(undefined, 'tbeam')).toBeUndefined();
    expect(findFileSystemFile({ version: '1', files: [] })).toBeUndefined();
  });
});

describe('conventionalFileNames', () => {
  it('matches the pre-manifest naming', () => {
    expect(conventionalFileNames('v2.7.0', 'tbeam')).toEqual({
      appFile: 'firmware-tbeam-2.7.0.bin',
      factoryFile: 'firmware-tbeam-2.7.0.factory.bin',
      updateFile: 'firmware-tbeam-2.7.0-update.bin',
      littleFsFile: 'littlefs-2.7.0.bin',
      otaFile: 'bleota.bin',
    });
  });
});

describe('isUf2Architecture', () => {
  it('flags the boards that take a drag-and-drop instead of a serial flash', () => {
    expect(isUf2Architecture('nrf52840')).toBe(true);
    expect(isUf2Architecture('rp2040')).toBe(true);
    expect(isUf2Architecture('esp32')).toBe(false);
    expect(isUf2Architecture('esp32s3')).toBe(false);
    expect(isUf2Architecture(undefined)).toBe(false);
  });
});

/**
 * Real heltec-v3 manifests from release.meshtastic.org. Neither release ships a
 * `-update.bin`; asking for one is what made Update mode fail with HTTP 404.
 */
describe.each([
  ['2.7.26.54e0d8d', manifest2726 as FirmwareManifest],
  ['2.8.3.65961e2', manifest283 as FirmwareManifest],
])('real %s manifest', (version, manifest) => {
  it('has no -update.bin, so the update must come from the app0 image', () => {
    expect(findUpdateFile(manifest, 'heltec-v3')).toBeUndefined();
    expect(manifest.files?.some((f) => f.name.includes('-update.'))).toBe(false);
  });

  it('builds an update from the app0 image plus the app1 OTA image, erasing nothing', () => {
    const plan = buildManifestUpdatePlan({
      manifest,
      appFile: findAppFile(manifest, 'heltec-v3'),
      otaFile: findOtaFile(manifest),
    });
    expect(plan).toEqual({
      files: [
        { name: `firmware-heltec-v3-${version}.bin`, address: 0x10000 },
        { name: 'mt-esp32s3-ota.bin', address: 0x340000 },
      ],
      eraseAll: false,
      source: 'manifest',
    });
    // Every name in the plan is a file the release actually ships.
    const shipped = new Set(manifest.files?.map((f) => f.name));
    for (const file of plan?.files ?? []) expect(shipped).toContain(file.name);
  });

  it('clean-installs the .factory.bin at 0x00, never the app0 image', () => {
    const plan = buildCleanInstallPlan({
      appFile: findFactoryFile(manifest) ?? 'missing',
      otaFile: findOtaFile(manifest) ?? 'missing',
      littleFsFile: findFileSystemFile(manifest) ?? 'missing',
      manifest,
      partitionScheme: '8MB',
      firmwareVersion: version,
    });
    expect(plan.files).toEqual([
      { name: `firmware-heltec-v3-${version}.factory.bin`, address: 0x00 },
      { name: 'mt-esp32s3-ota.bin', address: 0x340000 },
      { name: `littlefs-heltec-v3-${version}.bin`, address: 0x670000 },
    ]);
    expect(plan.files[0]?.name).not.toBe(findAppFile(manifest, 'heltec-v3'));
  });

  it('never picks the .elf or the .factory.bin as the app image', () => {
    const noPartNames: FirmwareManifest = {
      ...manifest,
      files: manifest.files?.map((f) => ({ name: f.name, md5: f.md5, bytes: f.bytes })),
    };
    expect(findAppFile(noPartNames, 'heltec-v3')).toBe(`firmware-heltec-v3-${version}.bin`);
  });
});

describe('update plan without a manifest', () => {
  it('falls back to the conventional -update.bin at the legacy app offset', () => {
    expect(
      buildManifestUpdatePlan({ manifest: null, appFile: undefined, otaFile: undefined }),
    ).toBeNull();
    const plan = buildUpdatePlan({
      updateFile: conventionalFileNames('v2.7.15', 'tbeam').updateFile,
    });
    expect(plan.files).toEqual([{ name: 'firmware-tbeam-2.7.15-update.bin', address: 0x10000 }]);
  });
});
