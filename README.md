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
- 🔒 **Security & Admin Subpath**:
  - **Clean Public View**: Regular visitors navigating to `https://your-map.com/` see only the clean map with zero editor buttons or clutter.
  - **Hidden Admin Route**: The editor activates only on the `/admin` route (e.g. `https://your-map.com/admin`) or with a direct token parameter.
  - **Console Admin Token**: Server console generates an admin token on startup. Saving or deleting markers requires this token, preventing unauthorized edits.
- ⌨️ **Game-Safe Keyboard Input**:
  - Native BlueMap camera controls intercept `W`, `A`, `S`, `D`, and `Space`. BlueMapWebMarkers isolates all input events so you can type descriptions, base names, and coordinates without moving the camera.
- 💾 **Non-Destructive Storage**:
  - Merges directly with `markers.json` without overwriting existing marker sets or manual markers.
  - Live reloads BlueMap markers so all online map visitors see updates immediately.
- 💻 **Offline PC Tool Included**:
  - Includes a standalone `pc-tool/marker-builder.html` web application to generate or append marker JSON locally without needing server access.

---

## 🚀 Quick Start

### 1. Installation
1. Ensure your server is running **Paper / Purpur / Folia 1.21+** with **BlueMap 5.x** installed.
2. Download the latest `BlueMapWebMarkers-1.0.0.jar` from the [Releases](https://github.com/Sebay3647/Bluemap-Marker-Plugin-Web/releases) tab (or build from source).
3. Place `BlueMapWebMarkers-1.0.0.jar` into your server's `plugins/` directory.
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
1. Open your browser and navigate to:
   ```text
   https://your-map-domain.com/admin
   ```
   *(Or with automatic token login: `https://your-map-domain.com/admin?token=YOUR_TOKEN`)*
2. In the top **🔑 Admin Console Token** bar, enter your token and click **Verify** (saved in browser `localStorage`).
3. Left-click any block on the 3D map.
4. Click **+ Add Marker** in the coordinate popup.
5. Select the marker type (**Shape**, **Extrude**, **POI**, or **Line**).
6. Click additional blocks on the map to add perimeter points—watch the live 3D lines connect each point!
7. Adjust the label, colors, heights (`minY` / `maxY`), and marker set ID.
8. Click the **💾 Save Marker** button. The marker instantly updates on BlueMap for all players!

---

## ⚙️ Configuration (`config.yml`)

```yaml
# ==========================================
# BlueMapWebMarkers Configuration
# ==========================================

# Default map ID if none is specified in API requests
default-map: "world"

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
git clone https://github.com/Sebay3647/Bluemap-Marker-Plugin-Web.git
cd BlueMap-Marker-Plugin-Web
./gradlew build
```

The compiled plugin jar will be generated at:
```text
build/libs/BlueMapWebMarkers-1.0.0.jar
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
