# 🗺️ BlueMap Web Markers (Marker Studio)

[![Platform](https://img.shields.io/badge/Platform-Paper%20%7C%20Purpur%20%7C%20Folia-blue.svg)](https://papermc.io)
[![BlueMap Version](https://img.shields.io/badge/BlueMap-5.x-teal.svg)](https://bluemap.bluecolored.de)
[![Java Version](https://img.shields.io/badge/Java-21%2B%20%2F%2025-orange.svg)](https://adoptium.net)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

An interactive, in-browser 3D marker creator and manager for **[BlueMap](https://github.com/BlueMap-Minecraft/BlueMap)**. 

Say goodbye to awkward in-game commands and guessing coordinates: create **Shapes**, **3D Extrudes**, **Points of Interest (POIs)**, and **Lines** directly inside the BlueMap 3D web viewer with live preview, keyboard isolation, and secure server-side synchronization.

---

## ✨ Features

- 🎯 **Click-to-Place in 3D**: Click any block in the BlueMap 3D map viewer to inspect coordinates and start placing marker points immediately.
- 📐 **Full Marker Type Support**:
  - **Extrude Markers (3D Prisms)**: Specify polygon boundaries and set custom `minY` / `maxY` elevations with height sliders—ideal for player bases, factions, claims, and underground areas.
  - **Shape Markers (2D Polygons)**: Flat area boundaries draped over the terrain.
  - **POI Markers (Icons & Pins)**: Custom icons, anchor offsets, and labels for key landmarks and waypoints.
  - **Line Markers (Polylines)**: Connected waypoints for roads, railway lines, and flight paths.
- 👁️ **Live Interactive 3D Preview**:
  - Automatically draws dynamic lines connecting your clicked blocks in real-time.
  - Live color picker with opacity preview.
  - Clear, add, and re-order points with instant visual feedback.
- 🔒 **Admin and player access**
  - Share `/users` with Minecraft players on your server whitelist. Each player can create, edit, and delete their own claims.
  - The shared admin token opens the full editor and `markers.json` export on `/admin` or `/users`.
  - Visitors on `/` see the rendered markers on the public map.
- ⌨️ **Game-Safe Keyboard Input**:
  - Native BlueMap camera controls intercept `W`, `A`, `S`, `D`, and `Space`. BlueMapWebMarkers isolates all input events so you can type descriptions, base names, and coordinates without moving the camera.
- 💾 **Non-Destructive Storage**:
  - Saves claims and their ownership in the plugin data folder while importing existing marker sets.
  - Live reloads BlueMap markers so all online map visitors see updates immediately.
- 💻 **Offline PC Tool Included**:
  - Includes a standalone `pc-tool/marker-builder.html` web application to generate or append marker JSON locally without needing server access.

---

## 🚀 Quick Start

### 1. Installation
1. Ensure your server is running **Paper / Purpur / Folia 1.21+** with **BlueMap 5.x** installed.
2. Build `BlueMapWebMarkers-1.1.1.jar` from source or download it from your fork's Releases page.
3. Place the JAR in your server's `plugins/` directory, replacing the previous BlueMapWebMarkers JAR if installed.
4. Restart your server.

### 2. Getting Your Admin Token
On first startup, the plugin logs your admin token to the console:
```text
[BlueMapWebMarkers] ==========================================
[BlueMapWebMarkers] Admin web marker editing enabled at /admin
[BlueMapWebMarkers] Admin Edit Token: bm-jtbPsbPYJS
[BlueMapWebMarkers] You can change this in config.yml or with /bmmweb token <new-token>
[BlueMapWebMarkers] ==========================================
```

You can view or change your token anytime from the console or in-game (requires `bmwebmarkers.admin` permission):
```bash
/bmmweb token              # View current token and admin URL
/bmmweb token <new-token>  # Set a custom token
/bmmweb token regen        # Generate a new random token
```

### 3. Creating Markers in the Web Viewer

1. As an admin, open `https://your-map-domain.com/admin` and sign in with the console token.
2. Share `https://your-map-domain.com/users` with players. Add them with the Minecraft server's `/whitelist add <name>` command. The page opens with Minecraft-name sign-in selected. Anyone who knows a whitelisted name can use it to sign in.
3. Choose **Shape**, **Extrude**, **POI**, or **Line**, pick points on the map, and enter a name. The **Set ID** dropdown defaults to `1 – POI` for points and `2 – Bases` for the other types.
4. Choose **Create claim**. Multiple overlapping claims are allowed. Each player has a random default color for new claims and can change the color of each claim.
5. In **My claims**, players can edit or delete their own claims. Admins can manage all claims in **Saved markers** and export the saved markers as JSON.

Marker names and other editable marker text are limited to 128 characters. Claim popups show `Name`, `User`, and `Created`. The plugin sets the owner and displays the server time as `04.12.2026 14:05:09 (UTC+01:00)`. It refreshes the time each time the claim is saved. The claim ID stays the same when edited.

The editor uses BlueMap's integrated web server. If you have a reverse proxy, route `/admin`, `/users`, and `/api/bm-editor/` to that server and forward the `Authorization`, `X-BM-Token`, and `X-BM-Payload` request headers.

---

## ⚙️ Configuration (`config.yml`)

```yaml
# ==========================================
# BlueMapWebMarkers Configuration
# ==========================================

# Default map ID if none is specified in API requests
default-map: "world"

# Maximum horizontal area enclosed by a Shape or Extrude, in square blocks.
# Use a positive integer. A 1000 by 1000 block square has an area of 1000000.
max-region-area: 1000000

# Default Marker Set IDs and Labels for different marker types
default-sets:
  poi:
    id: "1"
    label: "SPAWN"
  shape:
    id: "2"
    label: "Bases"
  extrude:
    id: "2"
    label: "Bases"
  line:
    id: "2"
    label: "Bases"

# Protect specific markers from accidental deletion via the web UI
# Format: "<mapId>:<setId>:<markerId>"
protected-markers:
  - "world:1:1"

# Admin edit token (auto-generated on startup, or set your own)
edit-token: "bm-jtbPsbPYJS"
```

---

## 🛠️ Commands & Permissions

| Command | Description | Permission |
| :--- | :--- | :--- |
| `/bmmweb token` | Display current admin token and `/admin` URL | `bmwebmarkers.admin` |
| `/bmmweb token <new-token>` | Update the admin editing token | `bmwebmarkers.admin` |
| `/bmmweb token regen` | Generate a fresh random admin token | `bmwebmarkers.admin` |
| `/bmmweb reload` | Reload `config.yml` and re-sync web endpoints | `bmwebmarkers.admin` |
| `/bmmweb status` | Display registered maps and active markers | `bmwebmarkers.admin` |

*Aliases: `/bmwebmarkers`, `/bmwm`, `/bmwebeditor`, `/bmmweb`*

---

## 💻 Standalone Offline PC Tool

If you prefer to generate marker JSON snippets on your local computer and paste them into `markers.json` manually:
1. Open [`pc-tool/marker-builder.html`](pc-tool/marker-builder.html) directly in any web browser.
2. Select your marker type, fill in coordinates, labels, colors, and line widths.
3. Click **Generate Marker JSON** or upload your server's `markers.json` to append the marker with one click.

---

## 🏗️ Building From Source

This project uses Gradle. Clone the repository and run:

```bash
git clone https://github.com/SkyExit/Bluemap-Marker-Plugin-Web.git
cd Bluemap-Marker-Plugin-Web
./gradlew build
```

The compiled plugin jar will be generated at:
```text
build/libs/BlueMapWebMarkers-1.1.1.jar
```

---

## 🤝 Contributing & Upstream Integration

The frontend client code lives in [`src/main/resources/web/`](src/main/resources/web/):
- `bm-marker-editor.js`: Interacts with BlueMap's Vue 3 reactive store (`window.bluemap`), Three.js scene, and camera controllers.
- `bm-marker-editor.css`: Styled responsive panel matching BlueMap's dark theme aesthetics.

If you are interested in contributing or integrating this functionality directly into BlueMap core, feel free to open an issue or pull request!

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
