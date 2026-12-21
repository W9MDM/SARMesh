# Feeding CalTopo / SARTopo from the mesh

## What this does

Meshtastic and MeshCore radios report position over LoRa. CalTopo and SARTopo do
not speak either protocol, but they do consume **APRS**. SARMesh sits in the
middle: it watches positions arriving on the mesh and re-emits the ones you have
put on the roster as APRS position reports.

```
 field radio ──LoRa──> your node ──USB/BLE/TCP──> SARMesh ──APRS──> CalTopo
```

Positions are picked up wherever they arrive — RF, MQTT, Bluetooth or serial —
because the bridge observes the same node store the rest of the app writes to.

## Four ways out, and which to use

The bridge can emit to four sinks at once. They are not equivalent, and the
difference matters legally as well as operationally.

### 1. CalTopo Desktop: for a map open in CalTopo Desktop

CalTopo Desktop's own APRS input listens to a radio with a TNC on a serial
port. It does not connect to an APRS-IS server, so pointing it at the local
APRS-IS server below does nothing. CalTopo's
[Desktop APRS guide](https://training.caltopo.com/all_users/desktop/desktopaprs)
describes only the serial TNC setup (checked November 2026).

Instead, SARMesh posts straight to CalTopo Desktop's local map API. For each
roster radio it keeps one marker (last known position) and one line (the
track) on the map you name:

```
POST http://127.0.0.1:8080/api/v1/map/{MAP_ID}/Marker/{CALL}-marker
POST http://127.0.0.1:8080/api/v1/map/{MAP_ID}/Shape/{CALL}-track
```

Each body is form-encoded with the GeoJSON feature under `json`. Posting the
same id again moves the marker and extends the track. A position at the same
spot as the track's last point refreshes the marker without adding a point, so
a radio left in one place does not fill its track with copies.

Set it up on the APRS tab, in the **CalTopo Desktop output** card:

| Setting                 | Value                                                    |
| ----------------------- | -------------------------------------------------------- |
| Send to CalTopo Desktop | ticked                                                   |
| Map ID                  | the ID at the end of the map's URL in CalTopo Desktop    |
| CalTopo Desktop host    | `127.0.0.1` (CalTopo Desktop on the same computer)       |
| Port                    | the port in that map's URL, `8080` unless you changed it |
| Track type              | `Shape` (default); try `Track` if lines do not draw      |

A map ID uses only letters, digits, `-` and `_`. Anything else (a space, a
slash, a pasted line break) is flagged under the field and is not saved, so a
bad paste shows up while you type rather than as an error when you press Start.

For an IPv6 host, type the address with or without brackets: `::1` and
`[::1]` both work.

The port is saved when you leave the field. A port outside 1 to 65535, or an
empty field, puts the saved port back and saves nothing.

Settings apply the next time you start the bridge. Callsigns `TEAM1` and
`TEAM-01` share one marker and track (`TEAM-01`), and teams are coloured by
number: TEAM-01 red, TEAM-02 blue, and so on. Other callsigns draw green.

Nothing leaves the machine unless you set the host to another computer, and no
amateur radio licence is involved. Stopping the bridge leaves the markers and
tracks on the map; delete them in CalTopo when the incident closes.

The sink card shows `1 client` once CalTopo Desktop has accepted a post. If a
post fails, the card shows the error (for example a wrong map ID, or CalTopo
Desktop not running) and the next position tries again. When nothing answers,
the error names the reason, for example `fetch failed: connect ECONNREFUSED
127.0.0.1:8080` when CalTopo Desktop is not running or uses another port, or
`no answer within 5 s`.

A beacon counts as sent once its marker lands. If CalTopo Desktop takes the
marker but rejects the track line, the card keeps `1 client`, counts the beacon,
and shows the track error (for example `Shape TEAM-01-track rejected with HTTP
400`). The marker is on the map; try the other **Track type** to get the line.

Posts to CalTopo Desktop go out one at a time. If you stop or restart the
bridge while a position is still waiting its turn, that position is dropped,
and its entry in the bridge's beacon history no longer lists CalTopo Desktop
as a sink, so the history never claims a fix reached CalTopo when it did not.

### 2. Local APRS-IS server: for other APRS software

SARMesh runs a TCP server speaking the APRS-IS protocol on `127.0.0.1:14580`.
Anything that can point at an APRS-IS server will connect and receive your
teams' positions: APRSIS32, YAAC, Xastir, PinPoint.

Nothing is transmitted over RF and nothing reaches the public APRS network, so
**no amateur radio licence is involved** and your team's positions stay on your
machine. Tactical callsigns like `TEAM1` or `K9-2` are fine here — they never
touch a regulated network.

This is on by default. It is what you want for APRS software that takes an
APRS-IS server; for CalTopo Desktop, use the output above.

Configure the consumer with:

| Setting  | Value       |
| -------- | ----------- |
| Server   | `127.0.0.1` |
| Port     | `14580`     |
| Callsign | anything    |
| Passcode | `-1`        |

The server accepts any login and marks it unverified, because the feed is
one-way: the client receives, it never injects.

If another machine on the incident network needs the feed, change the bind
address from `127.0.0.1` to `0.0.0.0` on the APRS tab. Treat that as putting
team positions on the local network in clear.

### 3. KISS over TCP: for tools that want a TNC

Some software expects a hardware TNC rather than an APRS-IS feed. SARMesh can
serve KISS-framed AX.25 UI frames on `127.0.0.1:8001` for those. Internet-only
path elements (`TCPIP*`, `qAC`) are stripped, since they are meaningless on an
AX.25 link.

Use this only if your tool has no APRS-IS option.

### 4. Public APRS-IS: read this before enabling it

This pushes positions into the global APRS-IS network, which is how they would
reach cloud SARTopo, aprs.fi and every other APRS consumer worldwide.

**Two things to understand first:**

- It requires a **valid amateur radio callsign and its APRS-IS passcode**.
  Injecting under a callsign that is not yours, or under a made-up tactical
  call, is not acceptable use of the network. SARMesh refuses to start this sink
  without a callsign.
- Everything injected is **public and archived**. Subject locations, team
  positions and search areas become permanently visible on public map sites. For
  most SAR work that alone rules it out.

It is off by default. If the login comes back `unverified`, the passcode does not
match the callsign and the network will silently discard your packets.

## What gets beaconed

Only radios on the roster, on the **APRS** tab. Everything else on the mesh is
ignored, so a busy public mesh does not end up on your incident map.

For each roster entry you set:

- **Callsign** — the APRS source call, e.g. `TEAM1`, `K9-2`, `IC`. Coerced to
  APRS rules automatically (uppercase, max 6 characters plus an optional SSID),
  so "Team 1" becomes `TEAM1` rather than being rejected.
- **Team** — free text, appended to the APRS comment.
- **Type** — see below.
- **On** — a quick enable/disable without losing the configuration.

## Tracker types

Each tracked radio has a type describing what it is in the field. That single
choice drives two things:

- the **APRS symbol** other software renders
- the **icon SARMesh draws** in its own lists and map

so a K9 team looks like a dog everywhere, and nobody has to know that `/p` means
"rover".

| Type             | APRS symbol | Notes                                      |
| ---------------- | ----------- | ------------------------------------------ |
| Ground team      | `/[`        | Jogger / human — a person on foot          |
| K9 team          | `/p`        | "Rover (puppy)", the usual dog-team symbol |
| Hasty team       | `/b`        |                                            |
| UTV / ATV        | `/j`        | Jeep; the closest standard off-road symbol |
| Vehicle          | `/>`        | Car                                        |
| Truck            | `/k`        |                                            |
| Ambulance        | `/a`        |                                            |
| Helicopter       | `/X`        |                                            |
| Aircraft         | `/'`        | Small aircraft                             |
| Boat             | `/s`        |                                            |
| Command post     | `/W`        |                                            |
| Base             | `/-`        | House / QTH, for a fixed incident base     |
| Repeater / relay | `/#`        | Digipeater, for a deployed relay node      |

These symbol codes are from the APRS Protocol Reference 1.0.1 primary table. They
are what other APRS software renders, so they are not free to change once teams
rely on them.

## Beacon rules

Set on the APRS tab:

- **Minimum seconds between beacons** (default 30) — the floor between beacons
  for a single radio, so a chatty node cannot flood the map.
- **Drop fixes older than** (default 900s) — stale positions are worse than no
  position on an incident map. Radios re-report an old fix when GPS is lost.
- **Comment suffix** — appended to every beacon.

The number fields here (the local server port and both of the seconds fields)
are saved when you leave the field, like the CalTopo port. The seconds fields
take a whole number, 0 or more; 0 turns that rule off. A port outside 1 to
65535, a negative or fractional number of seconds, or an empty field puts the
saved value back and saves nothing.

Positions with no GPS lock arrive as latitude/longitude `0,0` and are always
dropped.

## Frame format

Uncompressed APRS position reports with a zulu day/hour/minute timestamp, in
TNC2 monitor format:

```
TEAM1>APZSAR,TCPIP*:@141705z3944.35N/10459.42W[090/003/A=005279 Alpha via SARMesh
```

- `TEAM1` — source callsign from the roster
- `APZSAR` — destination. `APZ` is the reserved prefix for experimental
  applications, so SARMesh is identifiable and collides with no registered vendor
- `TCPIP*` — marks the packet as internet-injected, never RF-originated
- `@141705z` — fix time, day 14 at 17:05 UTC
- `3944.35N/10459.42W` — position, with `/` and `[` as the symbol
- `090/003` — course 090° true, 3 knots (converted from metres per second)
- `/A=005279` — altitude in feet (converted from metres)

## Verifying before you deploy

The APRS tab has a **Send test beacon** button. Open the map in CalTopo Desktop,
turn on the CalTopo Desktop output with that map's ID, start the bridge, send a
test beacon at a known coordinate, and confirm a `TEST-1` marker appears there.
Do this before the team leaves, not after.

The **Recent beacons** list shows the exact frames emitted, which is the first
place to look if something is not appearing.

## Troubleshooting

**Nothing appears in CalTopo.** Check the CalTopo Desktop card on the APRS tab
shows `1 client`. If it shows an error, check that CalTopo Desktop is running,
the map is open, and the map ID matches the map's URL. For other APRS software,
check the local server card shows a client count above zero. If it is zero, the
consumer never connected, and the problem is on its side. If a client is
connected but no beacons are being sent, check that the radio is on the roster,
is enabled, and has a GPS fix.

**Positions appear but are old.** Raise "drop fixes older than", or check whether
the radio has actually lost GPS and is re-reporting its last known position.

**A radio beacons far too often.** Raise the minimum interval. The bridge rate
limits per radio, not globally. One position can reach the bridge more than
once (over MQTT and from the radio, or saved twice for one packet); the same
spot offered again within 5 seconds of the fix already beaconed is dropped,
even with the minimum interval at 0.
