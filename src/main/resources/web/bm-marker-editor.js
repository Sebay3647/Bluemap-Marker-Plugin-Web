/**
 * BlueMap Web Marker Studio (bm-marker-editor.js)
 * Interactive in-map marker creator (Shapes, Extrudes, POIs, Lines) for BlueMap 5.x.
 */
(() => {
  if (window.__BM_MARKER_EDITOR_LOADED__) return;
  window.__BM_MARKER_EDITOR_LOADED__ = true;

  const PREVIEW_SET_ID = "bm-editor-preview-set";
  const TOKEN_STORAGE_KEY = "bm_editor_admin_token";

  const initialParams = new URLSearchParams(window.location.search);
  if (initialParams.has("token")) {
    const urlToken = (initialParams.get("token") || "").trim();
    if (urlToken) {
      try {
        localStorage.setItem(TOKEN_STORAGE_KEY, urlToken);
      } catch (_) {}
    }
  }

  function isAdminRoute() {
    if (window.__BM_ADMIN_MODE === true) return true;
    const path = window.location.pathname || "";
    if (path === "/admin" || path.startsWith("/admin/")) return true;
    const params = new URLSearchParams(window.location.search);
    if (params.has("admin") || params.has("token")) return true;
    return false;
  }

  // Only activate Marker Studio on /admin (or ?admin / ?token) so regular visitors see normal BlueMap
  if (!isAdminRoute()) {
    return;
  }

  let savedToken = "";
  try {
    savedToken = localStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch (_) {}

  const state = {
    panelOpen: false,
    activeTab: "create", // "create" | "saved"
    pickingEnabled: true,
    snapCenter: true,
    type: "shape", // "shape" | "extrude" | "poi" | "line"
    mapId: "world",
    setId: "2",
    setLabel: "Bases",
    setCustomEdited: false,
    markerId: "1",
    markerIdCustomEdited: false,
    label: "Base",
    detail: "",
    points: [], // Array of { x, y, z }
    // Shape & Extrude & Line properties
    shapeY: 67,
    shapeMinY: 60,
    shapeMaxY: 95,
    lineColorHex: "#3b82f6",
    lineOpacity: 1.0,
    fillColorHex: "#3b82f6",
    fillOpacity: 0.35,
    lineWidth: 2,
    depthTest: false,
    // POI properties
    icon: "spawn.png",
    anchorX: 16,
    anchorY: 16,
    minDistance: 0,
    maxDistance: 10000000,
    listed: true,
    // JSON view mode
    jsonMode: "full", // "full" | "append" | "single"
    // Admin token state
    editToken: savedToken,
    tokenRequired: true,
    tokenVerified: false,
    showToken: false,
    // Server data
    existingMarkers: {},
    availableIcons: ["spawn.png", "assets/poi.svg"],
    protectedMarkers: ["world:1:1"],
    defaultSets: {
      poi: { id: "1", label: "SPAWN" },
      shape: { id: "2", label: "Bases" },
      extrude: { id: "2", label: "Bases" },
      line: { id: "2", label: "Bases" }
    }
  };

  let previewMarkerSet = null;
  let previewMeshes = [];

  // Utility: hex (#rrggbb) + alpha -> { r, g, b, a }
  function hexToRgbaObj(hex, alpha) {
    const clean = (hex || "#3b82f6").replace("#", "");
    const num = parseInt(clean.length === 3
      ? clean.split("").map(c => c + c).join("")
      : clean, 16) || 0;
    return {
      r: (num >> 16) & 255,
      g: (num >> 8) & 255,
      b: num & 255,
      a: Number(parseFloat(alpha ?? 1).toFixed(2))
    };
  }

  function rgbaObjToHex(c) {
    if (!c) return "#3b82f6";
    const r = Math.max(0, Math.min(255, c.r || 0)).toString(16).padStart(2, "0");
    const g = Math.max(0, Math.min(255, c.g || 0)).toString(16).padStart(2, "0");
    const b = Math.max(0, Math.min(255, c.b || 0)).toString(16).padStart(2, "0");
    return `#${r}${g}${b}`;
  }

  function roundCoord(n) {
    return Math.round(Number(n) * 100) / 100;
  }

  function getActiveMapId() {
    return window.bluemap?.mapViewer?.map?.data?.id || state.mapId || "world";
  }

  function isProtectedMarker(mapId, setId, markerId) {
    const key = `${mapId}:${setId}:${markerId}`.toLowerCase();
    return state.protectedMarkers.some(p => p.toLowerCase() === key) ||
      (mapId === "world" && String(setId) === "1" && String(markerId) === "1");
  }

  function computeNextMarkerId(setId) {
    const setObj = state.existingMarkers?.[setId];
    const markers = setObj?.markers || {};
    let idx = 1;
    while (
      Object.prototype.hasOwnProperty.call(markers, String(idx)) ||
      isProtectedMarker(getActiveMapId(), setId, String(idx))
    ) {
      idx++;
    }
    return String(idx);
  }

  function applySmartDefaultsForType(newType, preservePoints = true) {
    state.type = newType;
    const def = state.defaultSets[newType] || (newType === "poi"
      ? { id: "1", label: "SPAWN" }
      : { id: "2", label: "Bases" });

    if (!state.setCustomEdited) {
      state.setId = def.id;
      const existingSet = state.existingMarkers?.[state.setId];
      state.setLabel = existingSet?.label || def.label;
    }
    if (!state.markerIdCustomEdited) {
      state.markerId = computeNextMarkerId(state.setId);
    }
    if (newType === "poi") {
      if (state.label === "Base" || !state.label) state.label = "SPAWN";
      if (!preservePoints && state.points.length > 1) {
        state.points = [state.points[state.points.length - 1]];
      }
    } else {
      if (state.label === "SPAWN" || !state.label) state.label = "Base";
    }
  }

  function calculateCenterPosition(pts, fallbackY) {
    if (!pts || pts.length === 0) {
      return { x: 0, y: fallbackY || 64, z: 0 };
    }
    let minX = Infinity, maxX = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    let sumY = 0;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
      sumY += (p.y ?? fallbackY ?? 64);
    }
    return {
      x: roundCoord((minX + maxX) / 2),
      y: roundCoord(fallbackY !== undefined ? fallbackY : sumY / pts.length),
      z: roundCoord((minZ + maxZ) / 2)
    };
  }

  /**
   * Builds the exact BlueMap Marker JSON object for the current editor state.
   */
  function buildMarkerObject() {
    const label = (state.label || "Marker").trim();
    const detail = (state.detail || label).trim();
    const minDistance = Number(state.minDistance) || 0.0;
    const maxDistance = Number(state.maxDistance) || 10000000.0;

    if (state.type === "poi") {
      const pt = state.points[0] || { x: 0, y: 67, z: 0 };
      return {
        classes: [],
        detail,
        icon: (state.icon || "spawn.png").trim(),
        anchor: {
          x: Math.round(Number(state.anchorX) || 16),
          y: Math.round(Number(state.anchorY) || 16)
        },
        minDistance,
        maxDistance,
        type: "poi",
        label,
        position: {
          x: roundCoord(pt.x),
          y: roundCoord(pt.y),
          z: roundCoord(pt.z)
        },
        sorting: 0,
        listed: !!state.listed
      };
    }

    if (state.type === "line") {
      const linePts = state.points.map(p => ({
        x: roundCoord(p.x),
        y: roundCoord(p.y),
        z: roundCoord(p.z)
      }));
      const center = calculateCenterPosition(linePts);
      return {
        detail,
        link: null,
        newTab: false,
        depthTest: !!state.depthTest,
        lineWidth: Math.max(1, Math.round(Number(state.lineWidth) || 2)),
        lineColor: hexToRgbaObj(state.lineColorHex, state.lineOpacity),
        line: linePts,
        minDistance,
        maxDistance,
        type: "line",
        label,
        position: center,
        sorting: 0,
        listed: !!state.listed
      };
    }

    const shapePts = state.points.map(p => ({
      x: roundCoord(p.x),
      z: roundCoord(p.z)
    }));

    if (state.type === "extrude") {
      const minY = Number(state.shapeMinY) || 60.0;
      const maxY = Number(state.shapeMaxY) || 95.0;
      const center = calculateCenterPosition(state.points, (minY + maxY) / 2);
      return {
        detail,
        link: null,
        newTab: false,
        depthTest: !!state.depthTest,
        lineWidth: Math.max(1, Math.round(Number(state.lineWidth) || 2)),
        lineColor: hexToRgbaObj(state.lineColorHex, state.lineOpacity),
        fillColor: hexToRgbaObj(state.fillColorHex, state.fillOpacity),
        holes: [],
        shapeMinY: minY,
        shapeMaxY: maxY,
        shape: shapePts,
        minDistance,
        maxDistance,
        type: "extrude",
        label,
        position: center,
        sorting: 0,
        listed: !!state.listed
      };
    }

    // Default: "shape"
    const shapeY = Number(state.shapeY) || 67.0;
    const center = calculateCenterPosition(state.points, shapeY);
    return {
      detail,
      link: null,
      newTab: false,
      depthTest: !!state.depthTest,
      lineWidth: Math.max(1, Math.round(Number(state.lineWidth) || 2)),
      lineColor: hexToRgbaObj(state.lineColorHex, state.lineOpacity),
      fillColor: hexToRgbaObj(state.fillColorHex, state.fillOpacity),
      holes: [],
      shapeY,
      shape: shapePts,
      minDistance,
      maxDistance,
      type: "shape",
      label,
      position: center,
      sorting: 0,
      listed: !!state.listed
    };
  }

  /**
   * Builds the merged markers.json object with the current marker appended.
   */
  function buildMergedMarkersJson() {
    const clone = JSON.parse(JSON.stringify(state.existingMarkers || {}));
    const sId = (state.setId || "2").trim();
    const mId = (state.markerId || "1").trim();
    if (!clone[sId]) {
      clone[sId] = {
        label: (state.setLabel || sId).trim(),
        toggleable: true,
        defaultHidden: false,
        sorting: 0,
        markers: {}
      };
    } else if (state.setLabel && state.setLabel.trim()) {
      clone[sId].label = state.setLabel.trim();
    }
    if (!clone[sId].markers) clone[sId].markers = {};
    clone[sId].markers[mId] = buildMarkerObject();
    return clone;
  }

  function buildJsonExportText() {
    const sId = (state.setId || "2").trim();
    const mId = (state.markerId || "1").trim();
    const markerObj = buildMarkerObject();

    if (state.jsonMode === "single") {
      return JSON.stringify({ [mId]: markerObj }, null, 2);
    }
    if (state.jsonMode === "append") {
      const merged = buildMergedMarkersJson();
      return JSON.stringify({ [sId]: merged[sId] }, null, 2);
    }
    return JSON.stringify(buildMergedMarkersJson());
  }

  /**
   * Toast notification using Popover API (manual) with fallback.
   */
  function showToast(message, variant = "success") {
    let stack = document.getElementById("bm-editor-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "bm-editor-toast-stack";
      document.body.appendChild(stack);
    }

    const toast = document.createElement("div");
    const supportsPopover = "popover" in HTMLElement.prototype;
    const toastId = "bm-toast-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
    toast.id = toastId;

    if (supportsPopover) {
      toast.setAttribute("popover", "manual");
      toast.className = `bm-ed-toast ${variant}`;
    } else {
      toast.className = `bm-ed-toast-fallback bm-ed-toast ${variant}`;
    }

    const textSpan = document.createElement("span");
    textSpan.textContent = message;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "bm-ed-toast-close";
    closeBtn.textContent = "✕";
    if (supportsPopover) {
      closeBtn.setAttribute("popovertarget", toastId);
      closeBtn.setAttribute("popovertargetaction", "hide");
    }
    closeBtn.addEventListener("click", () => {
      if (supportsPopover && typeof toast.hidePopover === "function") {
        try { toast.hidePopover(); } catch (_) {}
      }
      toast.remove();
    });

    toast.appendChild(textSpan);
    toast.appendChild(closeBtn);
    stack.appendChild(toast);

    if (supportsPopover && typeof toast.showPopover === "function") {
      try { toast.showPopover(); } catch (_) {}
    }

    setTimeout(() => {
      if (supportsPopover && typeof toast.hidePopover === "function") {
        try { toast.hidePopover(); } catch (_) {}
      }
      toast.remove();
    }, 3600);
  }

  /**
   * Ensures our live 3D preview MarkerSet exists inside window.bluemap.mapViewer.markers
   * and updates the 3D scene immediately whenever points or style settings change.
   */
  function update3DPreview() {
    const bm = window.bluemap;
    const BM = window.BlueMap;
    if (!bm || !bm.mapViewer || !bm.mapViewer.markers || !BM) return;

    if (!previewMarkerSet || !bm.mapViewer.markers.markerSets.has(PREVIEW_SET_ID)) {
      previewMarkerSet = new BM.MarkerSet(PREVIEW_SET_ID);
      previewMarkerSet.data.label = "Editor Preview";
      previewMarkerSet.data.toggleable = false;
      bm.mapViewer.markers.add(previewMarkerSet);
    }

    // Remove previous custom 3D vertex cubes
    for (const mesh of previewMeshes) {
      previewMarkerSet.remove(mesh);
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) mesh.material.dispose();
    }
    previewMeshes = [];
    previewMarkerSet.clear();

    if (!state.panelOpen || state.activeTab !== "create" || state.points.length === 0) {
      bm.mapViewer.redraw();
      return;
    }

    const Three = BM.Three;
    const pts = state.points;

    // 1. Render glowing 3D block highlight & floating vertex index badge for each picked point
    pts.forEach((pt, index) => {
      if (Three && Three.BoxGeometry && Three.MeshBasicMaterial && Three.Mesh) {
        const bx = Math.floor(pt.x);
        const by = Math.floor(pt.y ?? state.shapeY ?? 67);
        const bz = Math.floor(pt.z);
        const geom = new Three.BoxGeometry(1.03, 1.03, 1.03).translate(bx + 0.5, by + 0.5, bz + 0.5);
        const mat = new Three.MeshBasicMaterial({
          color: 0x22c55e,
          opacity: 0.55,
          transparent: true,
          depthTest: false
        });
        const cube = new Three.Mesh(geom, mat);
        cube.onClick = () => false;
        previewMarkerSet.add(cube);
        previewMeshes.push(cube);
      }

      const badge = new BM.HtmlMarker(`bm-ed-vtx-${index + 1}`);
      badge.updateFromData({
        type: "html",
        label: `Point #${index + 1}`,
        position: { x: pt.x, y: (pt.y ?? state.shapeY ?? 67) + 1.15, z: pt.z },
        html: `<div class="bm-editor-vertex-badge">${index + 1}</div>`,
        anchor: { x: 0, y: 0 },
        classes: [],
        listed: false,
        minDistance: 0,
        maxDistance: 10000000
      });
      badge.onClick = () => false;
      previewMarkerSet.add(badge);
    });

    // 2. Render live marker preview based on type & point count
    if (state.type === "poi") {
      const poiPreview = new BM.PoiMarker("bm-ed-preview-poi");
      poiPreview.updateFromData({ ...buildMarkerObject(), listed: false });
      poiPreview.onClick = () => false;
      previewMarkerSet.add(poiPreview);
    } else if (state.type === "line" && pts.length >= 2) {
      const linePreview = new BM.LineMarker("bm-ed-preview-line");
      linePreview.updateFromData({ ...buildMarkerObject(), listed: false });
      linePreview.onClick = () => false;
      previewMarkerSet.add(linePreview);
    } else if (state.type === "shape" || state.type === "extrude") {
      if (pts.length === 2) {
        // With 2 points picked: draw a live connecting line between Point #1 and Point #2
        const yLevel = state.type === "extrude"
          ? Number(state.shapeMaxY) || (pts[0].y + 1)
          : Number(state.shapeY) || pts[0].y || 67;
        const linePreview = new BM.LineMarker("bm-ed-preview-edge");
        linePreview.updateFromData({
          type: "line",
          label: state.label || "Preview",
          detail: state.detail || state.label || "Preview",
          position: calculateCenterPosition(pts, yLevel),
          line: [
            { x: pts[0].x, y: yLevel + 0.05, z: pts[0].z },
            { x: pts[1].x, y: yLevel + 0.05, z: pts[1].z }
          ],
          lineWidth: Math.max(2, Number(state.lineWidth) || 2),
          lineColor: hexToRgbaObj(state.lineColorHex, state.lineOpacity),
          depthTest: false,
          listed: false,
          minDistance: 0,
          maxDistance: 10000000
        });
        linePreview.onClick = () => false;
        previewMarkerSet.add(linePreview);
      } else if (pts.length >= 3) {
        // With 3+ points picked: render the actual ShapeMarker or ExtrudeMarker directly!
        const markerData = buildMarkerObject();
        const shapePreview = state.type === "extrude"
          ? new BM.ExtrudeMarker("bm-ed-preview-extrude")
          : new BM.ShapeMarker("bm-ed-preview-shape");
        shapePreview.updateFromData({ ...markerData, listed: false });
        shapePreview.onClick = () => false;
        previewMarkerSet.add(shapePreview);
      }
    }

    bm.mapViewer.redraw();
  }

  /**
   * Fetches current markers.json and server configuration.
   */
  async function verifyAdminToken(showFeedback = false) {
    const token = (state.editToken || "").trim();
    try {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } catch (_) {}

    try {
      const resp = await fetch(`/api/bm-editor/verify?token=${encodeURIComponent(token)}&_t=${Date.now()}`, {
        cache: "no-store"
      });
      if (resp.ok) {
        const data = await resp.json();
        state.tokenVerified = !!data.authenticated;
        updateTokenStatusBadge();
        if (showFeedback) {
          if (state.tokenVerified) {
            showToast("🔓 Admin token verified! You can now create, edit, and delete markers.");
          } else {
            showToast("🔒 Invalid token. Check server console (or run: bmmweb token).", "error");
          }
        }
        return state.tokenVerified;
      }
    } catch (_) {}
    return false;
  }

  function updateTokenStatusBadge() {
    const badge = document.getElementById("bm-ed-token-badge");
    if (!badge) return;
    if (!state.tokenRequired || state.tokenVerified) {
      badge.className = "bm-ed-token-badge verified";
      badge.textContent = "🔓 Verified";
    } else {
      badge.className = "bm-ed-token-badge locked";
      badge.textContent = "🔒 Console Token Required";
    }
  }

  /**
   * Fetches current markers.json and server configuration.
   */
  async function refreshServerData() {
    state.mapId = getActiveMapId();
    try {
      const statusResp = await fetch(
        `/api/bm-editor/status?token=${encodeURIComponent((state.editToken || "").trim())}&_t=${Date.now()}`,
        { cache: "no-store" }
      );
      if (statusResp.ok) {
        const statusData = await statusResp.json();
        if (statusData.defaultSets) state.defaultSets = statusData.defaultSets;
        if (Array.isArray(statusData.icons) && statusData.icons.length > 0) {
          state.availableIcons = statusData.icons;
        }
        if (Array.isArray(statusData.protectedMarkers)) {
          state.protectedMarkers = statusData.protectedMarkers;
        }
        if (typeof statusData.tokenRequired === "boolean") {
          state.tokenRequired = statusData.tokenRequired;
        }
        if (typeof statusData.authenticated === "boolean") {
          state.tokenVerified = statusData.authenticated;
        }
      }
    } catch (_) {}

    try {
      const markersResp = await fetch(`/api/bm-editor/markers?map=${encodeURIComponent(state.mapId)}&_t=${Date.now()}`, {
        cache: "no-store"
      });
      if (markersResp.ok) {
        state.existingMarkers = await markersResp.json();
        if (!state.markerIdCustomEdited) {
          state.markerId = computeNextMarkerId(state.setId);
        }
        renderLeftPanel();
        return;
      }
    } catch (_) {}

    // Fallback to live/markers.json
    try {
      const fallbackResp = await fetch(`maps/${encodeURIComponent(state.mapId)}/live/markers.json?_t=${Date.now()}`, {
        cache: "no-store"
      });
      if (fallbackResp.ok) {
        state.existingMarkers = await fallbackResp.json();
        if (!state.markerIdCustomEdited) {
          state.markerId = computeNextMarkerId(state.setId);
        }
        renderLeftPanel();
      }
    } catch (_) {}
  }

  /**
   * Submits the created marker to the server when pressing the green checkmark.
   */
  async function submitMarkerToServer() {
    if (state.tokenRequired && !(state.editToken || "").trim()) {
      showToast("🔑 Please enter the Admin Token from your server console first (run: bmmweb token).", "error");
      document.getElementById("bm-ed-admin-token")?.focus();
      return;
    }
    if (state.type === "poi" && state.points.length < 1) {
      showToast("Click at least 1 block on the map to set the POI position.", "error");
      return;
    }
    if (state.type === "line" && state.points.length < 2) {
      showToast("Select at least 2 blocks on the map to create a Line.", "error");
      return;
    }
    if ((state.type === "shape" || state.type === "extrude") && state.points.length < 3) {
      showToast(`Select at least 3 blocks on the map to create a ${state.type === "extrude" ? "3D Extrude" : "Shape"} (currently ${state.points.length}).`, "error");
      return;
    }

    const mapId = getActiveMapId();
    const markerObj = buildMarkerObject();
    const payload = {
      token: (state.editToken || "").trim(),
      mapId,
      setId: (state.setId || "2").trim(),
      setLabel: (state.setLabel || state.setId || "Bases").trim(),
      toggleable: true,
      defaultHidden: false,
      markerId: (state.markerId || "1").trim(),
      marker: markerObj
    };

    try {
      const b64 = encodeUtf8Base64(JSON.stringify(payload));
      const resp = await fetch(`/api/bm-editor/upsert?b64=${encodeURIComponent(b64)}&_t=${Date.now()}`, {
        method: "GET",
        headers: { "X-BM-Payload": b64 },
        cache: "no-store"
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        if (data.error && data.error.toLowerCase().includes("token")) {
          state.tokenVerified = false;
          updateTokenStatusBadge();
          document.getElementById("bm-ed-admin-token")?.focus();
        }
        throw new Error(data.error || `HTTP ${resp.status}`);
      }

      state.tokenVerified = true;
      updateTokenStatusBadge();
      state.existingMarkers = data.markers || buildMergedMarkersJson();

      // Immediately update BlueMap's live markers in this browser
      if (window.bluemap?.markerFileManager) {
        window.bluemap.markerFileManager.updateFromData(state.existingMarkers);
      }
      if (window.bluemap?.mapViewer) {
        window.bluemap.mapViewer.redraw();
      }

      showToast(`✓ Saved "${markerObj.label}" (Set ${data.setId} "${data.setLabel}" → ID ${data.markerId}) to BlueMap!`);

      // Prepare for next marker
      state.points = [];
      state.markerIdCustomEdited = false;
      state.markerId = computeNextMarkerId(state.setId);
      update3DPreview();
      renderLeftPanel();
    } catch (err) {
      showToast(`Failed to save to server: ${err.message}`, "error");
    }
  }

  function encodeUtf8Base64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  async function deleteSavedMarker(mapId, setId, markerId) {
    if (isProtectedMarker(mapId, setId, markerId)) {
      showToast(`Marker ${setId}:${markerId} (SPAWN) is protected and cannot be deleted.`, "error");
      return;
    }
    if (state.tokenRequired && !(state.editToken || "").trim()) {
      showToast("🔑 Please enter the Admin Token from your server console first (run: bmmweb token).", "error");
      document.getElementById("bm-ed-admin-token")?.focus();
      return;
    }
    try {
      const b64 = encodeUtf8Base64(JSON.stringify({
        token: (state.editToken || "").trim(),
        mapId,
        setId,
        markerId
      }));
      const resp = await fetch(`/api/bm-editor/delete?b64=${encodeURIComponent(b64)}&_t=${Date.now()}`, {
        method: "GET",
        headers: { "X-BM-Payload": b64 },
        cache: "no-store"
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      state.tokenVerified = true;
      updateTokenStatusBadge();
      state.existingMarkers = data.markers || {};
      if (window.bluemap?.markerFileManager) {
        window.bluemap.markerFileManager.updateFromData(state.existingMarkers);
      }
      if (window.bluemap?.mapViewer) {
        window.bluemap.mapViewer.redraw();
      }
      if (!state.markerIdCustomEdited) {
        state.markerId = computeNextMarkerId(state.setId);
      }
      showToast(`Deleted marker #${markerId} from set "${setId}".`);
      renderLeftPanel();
    } catch (err) {
      showToast(`Delete failed: ${err.message}`, "error");
    }
  }

  function addBlockPoint(rawBlock) {
    const offset = state.snapCenter ? 0.5 : 0;
    const pt = {
      x: roundCoord(Number(rawBlock.x) + offset),
      y: roundCoord(Number(rawBlock.y ?? state.shapeY ?? 67)),
      z: roundCoord(Number(rawBlock.z) + offset)
    };

    if (state.points.length === 0 && rawBlock.hasY) {
      state.shapeY = Math.round(Number(rawBlock.y));
      state.shapeMinY = Math.round(Number(rawBlock.y)) - 2;
      state.shapeMaxY = Math.round(Number(rawBlock.y)) + 20;
    }

    if (state.type === "poi") {
      state.points = [pt];
    } else {
      state.points.push(pt);
    }

    update3DPreview();
    renderLeftPanel();
  }

  function stopMapEventPropagation(el) {
    for (const evtName of [
      "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick",
      "touchstart", "touchend", "wheel", "contextmenu",
      "keydown", "keyup", "keypress"
    ]) {
      el.addEventListener(evtName, e => e.stopPropagation());
    }
    el.addEventListener("focusin", () => {
      // Stop any active BlueMap keyboard movement when focusing an input inside our UI
      window.dispatchEvent(new Event("blur"));
    });
  }

  /**
   * Injects "+ Add Marker" & type selector into BlueMap's block click popup (#bm-marker-bm-popup).
   */
  function decorateBlockPopup(clickedBlock) {
    const popupEl = window.bluemap?.popupMarker?.element;
    if (!popupEl) return;

    const oldBox = popupEl.querySelector(".bm-popup-editor-box");
    if (oldBox) oldBox.remove();

    const box = document.createElement("div");
    box.className = "bm-popup-editor-box";
    stopMapEventPropagation(box);

    if (state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
      const statusRow = document.createElement("div");
      statusRow.className = "bm-popup-picking-status";
      const count = state.points.length;
      const lastPt = state.points[count - 1] || clickedBlock;
      statusRow.innerHTML = `<span>✓ Point #${count} (${lastPt.x}, ${lastPt.y}, ${lastPt.z})</span>`;

      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "bm-popup-mini-btn";
      undoBtn.textContent = "↩ Undo";
      undoBtn.addEventListener("click", e => {
        e.stopPropagation();
        state.points.pop();
        update3DPreview();
        renderLeftPanel();
        window.bluemap?.popupMarker?.close();
      });

      statusRow.appendChild(undoBtn);
      box.appendChild(statusRow);
      popupEl.appendChild(box);
      return;
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.id = "bm-popup-add-marker-btn";
    addBtn.className = "bm-popup-btn";
    addBtn.textContent = "＋ Add Marker";

    const typeGrid = document.createElement("div");
    typeGrid.className = "bm-popup-type-grid";
    typeGrid.hidden = true;

    const types = [
      { id: "shape", label: "⬡ Shape" },
      { id: "extrude", label: "⬢ Extrude" },
      { id: "poi", label: "📍 POI" },
      { id: "line", label: "╱ Line" }
    ];

    types.forEach(t => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bm-popup-type-btn";
      btn.dataset.bmType = t.id;
      btn.textContent = t.label;
      btn.addEventListener("click", e => {
        e.stopPropagation();
        state.setCustomEdited = false;
        state.markerIdCustomEdited = false;
        applySmartDefaultsForType(t.id, false);
        state.points = [];
        state.panelOpen = true;
        state.activeTab = "create";
        state.pickingEnabled = true;
        addBlockPoint(clickedBlock);
        openLeftPanel();
      });
      typeGrid.appendChild(btn);
    });

    addBtn.addEventListener("click", e => {
      e.stopPropagation();
      typeGrid.hidden = !typeGrid.hidden;
      addBtn.textContent = typeGrid.hidden ? "＋ Add Marker" : "▾ Select Marker Type:";
    });

    box.appendChild(addBtn);
    box.appendChild(typeGrid);
    popupEl.appendChild(box);
  }

  /**
   * Builds and updates the Persistent Left Window (#bm-editor-left-panel).
   */
  function ensureLeftPanelExists() {
    let launcher = document.getElementById("bm-editor-launcher-btn");
    if (!launcher) {
      launcher = document.createElement("button");
      launcher.type = "button";
      launcher.id = "bm-editor-launcher-btn";
      launcher.innerHTML = `<span>⬡ Marker Studio</span>`;
      launcher.title = "Open BlueMap Marker Studio";
      launcher.addEventListener("click", () => {
        state.panelOpen = true;
        openLeftPanel();
      });
      document.body.appendChild(launcher);
    }

    let panel = document.getElementById("bm-editor-left-panel");
    if (!panel) {
      panel = document.createElement("aside");
      panel.id = "bm-editor-left-panel";
      panel.hidden = true;
      stopMapEventPropagation(panel);
      document.body.appendChild(panel);
    }
    return { launcher, panel };
  }

  function openLeftPanel() {
    const { launcher, panel } = ensureLeftPanelExists();
    state.panelOpen = true;
    launcher.hidden = true;
    panel.hidden = false;
    refreshServerData();
    update3DPreview();
    renderLeftPanel();
  }

  function closeLeftPanel() {
    const { launcher, panel } = ensureLeftPanelExists();
    state.panelOpen = false;
    panel.hidden = true;
    launcher.hidden = false;
    update3DPreview();
  }

  function renderLeftPanel() {
    const { launcher, panel } = ensureLeftPanelExists();
    launcher.hidden = state.panelOpen;
    panel.hidden = !state.panelOpen;
    if (!state.panelOpen) return;

    const mapId = getActiveMapId();
    state.mapId = mapId;

    const existingSetEntries = Object.entries(state.existingMarkers || {});
    const setOptionsHtml = [
      `<option value="1" ${state.setId === "1" ? "selected" : ""}>Set 1 — ${escapeHtml(state.existingMarkers?.["1"]?.label || "SPAWN")} (POIs)</option>`,
      `<option value="2" ${state.setId === "2" ? "selected" : ""}>Set 2 — ${escapeHtml(state.existingMarkers?.["2"]?.label || "Bases")} (Shapes)</option>`,
      ...existingSetEntries
        .filter(([k]) => k !== "1" && k !== "2")
        .map(([k, v]) => `<option value="${escapeHtml(k)}" ${state.setId === k ? "selected" : ""}>Set ${escapeHtml(k)} — ${escapeHtml(v?.label || k)}</option>`),
      `<option value="__custom__" ${!["1", "2", ...existingSetEntries.map(([k]) => k)].includes(state.setId) ? "selected" : ""}>+ Custom Set ID...</option>`
    ].join("");

    const pointsHtml = state.points.length === 0
      ? `<div style="font-size:0.76rem;color:var(--bm-ed-muted);text-align:center;padding:0.45rem 0;">Left-click any block on the map to add positions.</div>`
      : state.points.map((pt, i) => `
          <div class="bm-ed-point-item" data-pt-index="${i}">
            <span class="bm-ed-point-idx">${i + 1}</span>
            <input type="number" step="0.5" class="bm-ed-pt-x" data-idx="${i}" value="${pt.x}" title="X coordinate">
            <input type="number" step="1" class="bm-ed-pt-y" data-idx="${i}" value="${pt.y}" title="Y coordinate">
            <input type="number" step="0.5" class="bm-ed-pt-z" data-idx="${i}" value="${pt.z}" title="Z coordinate">
            <button type="button" class="bm-ed-point-del" data-del-idx="${i}" title="Remove point #${i + 1}">✕</button>
          </div>
        `).join("");

    let typeSpecificHtml = "";
    if (state.type === "poi") {
      const iconChips = state.availableIcons.map(ic =>
        `<button type="button" class="bm-ed-chip" data-icon-pick="${escapeHtml(ic)}">${escapeHtml(ic)}</button>`
      ).join("");
      typeSpecificHtml = `
        <div class="bm-ed-section">
          <div class="bm-ed-section-title"><span>POI Icon & Anchor</span></div>
          <div class="bm-ed-field">
            <label for="bm-ed-icon-input">Icon Path / URL</label>
            <input id="bm-ed-icon-input" type="text" value="${escapeHtml(state.icon)}" placeholder="spawn.png">
          </div>
          <div class="bm-ed-icon-chips">${iconChips}</div>
          <div class="bm-ed-grid-2">
            <div class="bm-ed-field">
              <label for="bm-ed-anchor-x">Anchor X (px)</label>
              <input id="bm-ed-anchor-x" type="number" value="${state.anchorX}">
            </div>
            <div class="bm-ed-field">
              <label for="bm-ed-anchor-y">Anchor Y (px)</label>
              <input id="bm-ed-anchor-y" type="number" value="${state.anchorY}">
            </div>
          </div>
        </div>
      `;
    } else {
      const heightInputsHtml = state.type === "extrude"
        ? `
          <div class="bm-ed-grid-2">
            <div class="bm-ed-field">
              <label for="bm-ed-min-y">Bottom Y (shapeMinY)</label>
              <input id="bm-ed-min-y" type="number" step="1" value="${state.shapeMinY}">
            </div>
            <div class="bm-ed-field">
              <label for="bm-ed-max-y">Top Y (shapeMaxY)</label>
              <input id="bm-ed-max-y" type="number" step="1" value="${state.shapeMaxY}">
            </div>
          </div>
        `
        : state.type === "shape"
        ? `
          <div class="bm-ed-grid-2">
            <div class="bm-ed-field">
              <label for="bm-ed-shape-y">Height Y (shapeY)</label>
              <input id="bm-ed-shape-y" type="number" step="1" value="${state.shapeY}">
            </div>
            <div class="bm-ed-field">
              <label for="bm-ed-line-width">Line Width (px)</label>
              <input id="bm-ed-line-width" type="number" min="1" max="20" value="${state.lineWidth}">
            </div>
          </div>
        `
        : `
          <div class="bm-ed-field">
            <label for="bm-ed-line-width">Line Width (px)</label>
            <input id="bm-ed-line-width" type="number" min="1" max="20" value="${state.lineWidth}">
          </div>
        `;

      const fillRowHtml = state.type !== "line"
        ? `
          <div class="bm-ed-field">
            <label>Fill Color & Opacity (${Math.round(state.fillOpacity * 100)}%)</label>
            <div class="bm-ed-color-row">
              <input id="bm-ed-fill-color" type="color" value="${state.fillColorHex}">
              <input id="bm-ed-fill-opacity" type="range" min="0" max="1" step="0.05" value="${state.fillOpacity}">
            </div>
          </div>
        `
        : "";

      typeSpecificHtml = `
        <div class="bm-ed-section">
          <div class="bm-ed-section-title"><span>Style & Elevation</span></div>
          ${heightInputsHtml}
          <div class="bm-ed-field">
            <label>Line Color & Opacity (${Math.round(state.lineOpacity * 100)}%)</label>
            <div class="bm-ed-color-row">
              <input id="bm-ed-line-color" type="color" value="${state.lineColorHex}">
              <input id="bm-ed-line-opacity" type="range" min="0" max="1" step="0.05" value="${state.lineOpacity}">
            </div>
          </div>
          ${fillRowHtml}
          <div class="bm-ed-checkbox-row">
            <label class="bm-ed-checkbox-label">
              <input id="bm-ed-depth-test" type="checkbox" ${state.depthTest ? "checked" : ""}>
              <span>3D Depth Test (hide behind terrain)</span>
            </label>
          </div>
        </div>
      `;
    }

    // Saved Markers Tab HTML
    const savedSetsHtml = existingSetEntries.length === 0
      ? `<div style="color:var(--bm-ed-muted);text-align:center;padding:1rem;">No marker sets found on this map.</div>`
      : existingSetEntries.map(([sId, sObj]) => {
          const mEntries = Object.entries(sObj?.markers || {});
          const mListHtml = mEntries.length === 0
            ? `<div style="font-size:0.74rem;color:var(--bm-ed-muted);padding:0.2rem 0.4rem;">Empty set (0 markers)</div>`
            : mEntries.map(([mId, mObj]) => {
                const prot = isProtectedMarker(mapId, sId, mId);
                return `
                  <div class="bm-ed-saved-marker">
                    <div>
                      <strong>#${escapeHtml(mId)} ${escapeHtml(mObj.label || mId)}</strong>
                      <span style="font-size:0.7rem;color:var(--bm-ed-muted);margin-left:0.3rem;">(${escapeHtml(mObj.type || "marker")})</span>
                    </div>
                    <div class="bm-ed-saved-actions">
                      <button type="button" class="bm-popup-mini-btn" data-fly-set="${escapeHtml(sId)}" data-fly-id="${escapeHtml(mId)}" title="Fly to marker">🎯</button>
                      <button type="button" class="bm-popup-mini-btn" data-edit-set="${escapeHtml(sId)}" data-edit-id="${escapeHtml(mId)}" title="Load into editor">✎</button>
                      ${prot
                        ? `<span title="Protected Marker" style="font-size:0.75rem;padding:0 0.25rem;">🔒</span>`
                        : `<button type="button" class="bm-popup-mini-btn" data-del-set="${escapeHtml(sId)}" data-del-id="${escapeHtml(mId)}" title="Delete marker">🗑</button>`
                      }
                    </div>
                  </div>
                `;
              }).join("");
          return `
            <div class="bm-ed-saved-set">
              <div class="bm-ed-section-title">
                <span>Set "${escapeHtml(sId)}" — ${escapeHtml(sObj?.label || sId)}</span>
                <span>${mEntries.length}</span>
              </div>
              ${mListHtml}
            </div>
          `;
        }).join("");

    panel.innerHTML = `
      <div class="bm-ed-header">
        <div class="bm-ed-title-wrap">
          <span>⬡ Marker Studio</span>
          <span class="bm-ed-map-badge">${escapeHtml(mapId)}</span>
        </div>
        <div class="bm-ed-header-actions">
          <button type="button" id="bm-ed-header-check-btn" class="bm-ed-check-btn" title="Save Marker to Server (Green Checkmark)">
            ✓ Save
          </button>
          <button type="button" id="bm-ed-close-btn" class="bm-ed-icon-btn" title="Close Studio">✕</button>
        </div>
      </div>

      <div class="bm-ed-tabs">
        <button type="button" class="bm-ed-tab ${state.activeTab === "create" ? "active" : ""}" data-tab="create">
          ＋ Create / Edit
        </button>
        <button type="button" class="bm-ed-tab ${state.activeTab === "saved" ? "active" : ""}" data-tab="saved">
          📋 Saved Markers
        </button>
      </div>

      <div class="bm-ed-token-bar">
        <div class="bm-ed-token-top">
          <span>🔑 Admin Console Token</span>
          <span id="bm-ed-token-badge" class="bm-ed-token-badge ${!state.tokenRequired || state.tokenVerified ? "verified" : "locked"}">
            ${!state.tokenRequired || state.tokenVerified ? "🔓 Verified" : "🔒 Console Token Required"}
          </span>
        </div>
        <div class="bm-ed-token-input-row">
          <input
            id="bm-ed-admin-token"
            type="${state.showToken ? "text" : "password"}"
            value="${escapeHtml(state.editToken)}"
            placeholder="Paste token from console (bmmweb token)..."
            autocomplete="off"
            spellcheck="false"
          >
          <button type="button" id="bm-ed-toggle-token-vis" class="bm-popup-mini-btn" title="Show/Hide Token">${state.showToken ? "🙈" : "👁"}</button>
          <button type="button" id="bm-ed-verify-token-btn" class="bm-popup-mini-btn" title="Verify Token">Check</button>
        </div>
      </div>

      <!-- CREATE TAB -->
      <div class="bm-ed-body" ${state.activeTab === "create" ? "" : "hidden"}>
        <div class="bm-ed-section">
          <div class="bm-ed-section-title"><span>1. Marker Type</span></div>
          <div class="bm-ed-type-bar">
            <button type="button" class="bm-ed-type-pill ${state.type === "shape" ? "active" : ""}" data-set-type="shape">⬡ Shape</button>
            <button type="button" class="bm-ed-type-pill ${state.type === "extrude" ? "active" : ""}" data-set-type="extrude">⬢ Extrude</button>
            <button type="button" class="bm-ed-type-pill ${state.type === "poi" ? "active" : ""}" data-set-type="poi">📍 POI</button>
            <button type="button" class="bm-ed-type-pill ${state.type === "line" ? "active" : ""}" data-set-type="line">╱ Line</button>
          </div>
        </div>

        <div class="bm-ed-section">
          <div class="bm-ed-section-title"><span>2. ID & Label Variables</span></div>
          <div class="bm-ed-field">
            <label for="bm-ed-set-preset">Preset Marker Set</label>
            <select id="bm-ed-set-preset">${setOptionsHtml}</select>
          </div>
          <div class="bm-ed-grid-2">
            <div class="bm-ed-field">
              <label for="bm-ed-set-id">Set ID (1=POI, 2=Bases)</label>
              <input id="bm-ed-set-id" type="text" value="${escapeHtml(state.setId)}" required>
            </div>
            <div class="bm-ed-field">
              <label for="bm-ed-set-label">Set Label</label>
              <input id="bm-ed-set-label" type="text" value="${escapeHtml(state.setLabel)}" required>
            </div>
          </div>
          <div class="bm-ed-grid-2">
            <div class="bm-ed-field">
              <label for="bm-ed-marker-id">Marker ID</label>
              <input id="bm-ed-marker-id" type="text" value="${escapeHtml(state.markerId)}" required>
            </div>
            <div class="bm-ed-field">
              <label for="bm-ed-marker-label">Marker Label</label>
              <input id="bm-ed-marker-label" type="text" value="${escapeHtml(state.label)}" placeholder="e.g. SPAWN or Base" required>
            </div>
          </div>
          <div class="bm-ed-field">
            <label for="bm-ed-marker-detail">Detail / Popup Description (optional)</label>
            <input id="bm-ed-marker-detail" type="text" value="${escapeHtml(state.detail)}" placeholder="Defaults to Marker Label">
          </div>
        </div>

        <div class="bm-ed-section">
          <div class="bm-ed-section-title">
            <span>3. Picked Positions (${state.points.length})</span>
            <span style="color:#4ade80;">${
              state.type === "poi"
                ? (state.points.length >= 1 ? "✓ Ready" : "Need 1 pt")
                : state.type === "line"
                ? (state.points.length >= 2 ? "✓ Line Ready" : `Need ${2 - state.points.length} more`)
                : (state.points.length >= 3 ? "✓ Shape Ready" : state.points.length === 2 ? "Line → click 1 more for Shape" : `Need ${3 - state.points.length} more`)
            }</span>
          </div>
          <div class="bm-ed-pick-banner">
            <label class="bm-ed-checkbox-label">
              <input id="bm-ed-picking-toggle" type="checkbox" ${state.pickingEnabled ? "checked" : ""}>
              <span>Left-click map blocks to add points</span>
            </label>
            <label class="bm-ed-checkbox-label" title="Center coordinates on block (+0.5)">
              <input id="bm-ed-snap-toggle" type="checkbox" ${state.snapCenter ? "checked" : ""}>
              <span>+0.5</span>
            </label>
          </div>
          <div class="bm-ed-points-list">${pointsHtml}</div>
          <div class="bm-ed-btn-row">
            <button type="button" id="bm-ed-undo-pt-btn" class="bm-ed-btn-secondary">↩ Undo Last</button>
            <button type="button" id="bm-ed-clear-pts-btn" class="bm-ed-btn-secondary">🗑 Clear All</button>
          </div>
        </div>

        ${typeSpecificHtml}

        <div class="bm-ed-section">
          <div class="bm-ed-section-title">
            <span>4. markers.json Export / PC Tool</span>
            <select id="bm-ed-json-mode" style="width:auto;padding:0.15rem 0.35rem;font-size:0.72rem;">
              <option value="full" ${state.jsonMode === "full" ? "selected" : ""}>Full markers.json</option>
              <option value="append" ${state.jsonMode === "append" ? "selected" : ""}>Set Entry (${escapeHtml(state.setId)})</option>
              <option value="single" ${state.jsonMode === "single" ? "selected" : ""}>Marker Only</option>
            </select>
          </div>
          <pre id="bm-ed-json-preview" class="bm-ed-json-pre">${escapeHtml(buildJsonExportText())}</pre>
          <div class="bm-ed-btn-row">
            <button type="button" id="bm-ed-copy-json-btn" class="bm-ed-btn-secondary">📋 Copy JSON</button>
            <button type="button" id="bm-ed-download-json-btn" class="bm-ed-btn-secondary">⬇ Download markers.json</button>
          </div>
        </div>
      </div>

      <!-- SAVED MARKERS TAB -->
      <div class="bm-ed-body" ${state.activeTab === "saved" ? "" : "hidden"}>
        <div class="bm-ed-btn-row">
          <button type="button" id="bm-ed-refresh-saved-btn" class="bm-ed-btn-secondary">↻ Refresh Server Markers</button>
        </div>
        ${savedSetsHtml}
      </div>

      <div class="bm-ed-footer">
        <button type="button" id="bm-editor-submit-btn" class="bm-ed-submit-main">
          <span>✓</span>
          <span>Create & Save to BlueMap Server</span>
        </button>
      </div>
    `;

    bindLeftPanelEvents(panel);
  }

  function updateJsonPreviewBox() {
    const pre = document.getElementById("bm-ed-json-preview");
    if (pre) {
      pre.textContent = buildJsonExportText();
    }
  }

  function bindLeftPanelEvents(panel) {
    panel.querySelector("#bm-ed-close-btn")?.addEventListener("click", closeLeftPanel);
    panel.querySelector("#bm-ed-header-check-btn")?.addEventListener("click", submitMarkerToServer);
    panel.querySelector("#bm-editor-submit-btn")?.addEventListener("click", submitMarkerToServer);

    // Admin Token Controls
    const tokenInput = panel.querySelector("#bm-ed-admin-token");
    if (tokenInput) {
      tokenInput.addEventListener("input", e => {
        state.editToken = e.target.value;
        try {
          localStorage.setItem(TOKEN_STORAGE_KEY, state.editToken.trim());
        } catch (_) {}
      });
      tokenInput.addEventListener("change", () => {
        verifyAdminToken(false);
      });
      tokenInput.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          verifyAdminToken(true);
        }
      });
    }
    panel.querySelector("#bm-ed-toggle-token-vis")?.addEventListener("click", () => {
      state.showToken = !state.showToken;
      if (tokenInput) {
        tokenInput.type = state.showToken ? "text" : "password";
      }
      const visBtn = panel.querySelector("#bm-ed-toggle-token-vis");
      if (visBtn) visBtn.textContent = state.showToken ? "🙈" : "👁";
    });
    panel.querySelector("#bm-ed-verify-token-btn")?.addEventListener("click", () => {
      verifyAdminToken(true);
    });

    // Tabs
    panel.querySelectorAll(".bm-ed-tab").forEach(btn => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.dataset.tab;
        update3DPreview();
        renderLeftPanel();
      });
    });

    // Type switcher
    panel.querySelectorAll("[data-set-type]").forEach(btn => {
      btn.addEventListener("click", () => {
        applySmartDefaultsForType(btn.dataset.setType, true);
        update3DPreview();
        renderLeftPanel();
      });
    });

    // Preset set selector
    panel.querySelector("#bm-ed-set-preset")?.addEventListener("change", e => {
      const val = e.target.value;
      if (val !== "__custom__") {
        state.setId = val;
        state.setCustomEdited = true;
        const existing = state.existingMarkers?.[val];
        state.setLabel = existing?.label || (val === "1" ? "SPAWN" : val === "2" ? "Bases" : val);
        if (!state.markerIdCustomEdited) {
          state.markerId = computeNextMarkerId(state.setId);
        }
        renderLeftPanel();
      }
    });

    // Set ID, Set Label, Marker ID, Marker Label, Detail
    panel.querySelector("#bm-ed-set-id")?.addEventListener("input", e => {
      state.setId = e.target.value;
      state.setCustomEdited = true;
      if (state.existingMarkers?.[state.setId]?.label) {
        state.setLabel = state.existingMarkers[state.setId].label;
        const slInput = panel.querySelector("#bm-ed-set-label");
        if (slInput) slInput.value = state.setLabel;
      }
      if (!state.markerIdCustomEdited) {
        state.markerId = computeNextMarkerId(state.setId);
        const mIdInput = panel.querySelector("#bm-ed-marker-id");
        if (mIdInput) mIdInput.value = state.markerId;
      }
      updateJsonPreviewBox();
    });

    panel.querySelector("#bm-ed-set-label")?.addEventListener("input", e => {
      state.setLabel = e.target.value;
      state.setCustomEdited = true;
      updateJsonPreviewBox();
    });

    panel.querySelector("#bm-ed-marker-id")?.addEventListener("input", e => {
      state.markerId = e.target.value;
      state.markerIdCustomEdited = true;
      updateJsonPreviewBox();
    });

    panel.querySelector("#bm-ed-marker-label")?.addEventListener("input", e => {
      state.label = e.target.value;
      update3DPreview();
      updateJsonPreviewBox();
    });

    panel.querySelector("#bm-ed-marker-detail")?.addEventListener("input", e => {
      state.detail = e.target.value;
      update3DPreview();
      updateJsonPreviewBox();
    });

    // Picking & Snap toggles
    panel.querySelector("#bm-ed-picking-toggle")?.addEventListener("change", e => {
      state.pickingEnabled = e.target.checked;
    });

    panel.querySelector("#bm-ed-snap-toggle")?.addEventListener("change", e => {
      state.snapCenter = e.target.checked;
    });

    // Point coordinates edit & delete
    panel.querySelectorAll(".bm-ed-pt-x").forEach(inp => {
      inp.addEventListener("input", e => {
        const idx = Number(e.target.dataset.idx);
        if (state.points[idx]) {
          state.points[idx].x = Number(e.target.value) || 0;
          update3DPreview();
          updateJsonPreviewBox();
        }
      });
    });
    panel.querySelectorAll(".bm-ed-pt-y").forEach(inp => {
      inp.addEventListener("input", e => {
        const idx = Number(e.target.dataset.idx);
        if (state.points[idx]) {
          state.points[idx].y = Number(e.target.value) || 0;
          update3DPreview();
          updateJsonPreviewBox();
        }
      });
    });
    panel.querySelectorAll(".bm-ed-pt-z").forEach(inp => {
      inp.addEventListener("input", e => {
        const idx = Number(e.target.dataset.idx);
        if (state.points[idx]) {
          state.points[idx].z = Number(e.target.value) || 0;
          update3DPreview();
          updateJsonPreviewBox();
        }
      });
    });
    panel.querySelectorAll("[data-del-idx]").forEach(btn => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.delIdx);
        state.points.splice(idx, 1);
        update3DPreview();
        renderLeftPanel();
      });
    });

    panel.querySelector("#bm-ed-undo-pt-btn")?.addEventListener("click", () => {
      state.points.pop();
      update3DPreview();
      renderLeftPanel();
    });

    panel.querySelector("#bm-ed-clear-pts-btn")?.addEventListener("click", () => {
      state.points = [];
      update3DPreview();
      renderLeftPanel();
    });

    // Shape / Extrude / Line / POI specific inputs
    panel.querySelector("#bm-ed-shape-y")?.addEventListener("input", e => {
      state.shapeY = Number(e.target.value) || 64;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-min-y")?.addEventListener("input", e => {
      state.shapeMinY = Number(e.target.value) || 60;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-max-y")?.addEventListener("input", e => {
      state.shapeMaxY = Number(e.target.value) || 95;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-line-width")?.addEventListener("input", e => {
      state.lineWidth = Number(e.target.value) || 2;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-line-color")?.addEventListener("input", e => {
      state.lineColorHex = e.target.value;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-line-opacity")?.addEventListener("input", e => {
      state.lineOpacity = Number(e.target.value);
      update3DPreview();
      renderLeftPanel();
    });
    panel.querySelector("#bm-ed-fill-color")?.addEventListener("input", e => {
      state.fillColorHex = e.target.value;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-fill-opacity")?.addEventListener("input", e => {
      state.fillOpacity = Number(e.target.value);
      update3DPreview();
      renderLeftPanel();
    });
    panel.querySelector("#bm-ed-depth-test")?.addEventListener("change", e => {
      state.depthTest = e.target.checked;
      update3DPreview();
      updateJsonPreviewBox();
    });

    panel.querySelector("#bm-ed-icon-input")?.addEventListener("input", e => {
      state.icon = e.target.value;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelectorAll("[data-icon-pick]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.icon = btn.dataset.iconPick;
        if (state.icon === "assets/poi.svg") {
          state.anchorX = 25;
          state.anchorY = 45;
        } else if (state.icon === "spawn.png") {
          state.anchorX = 16;
          state.anchorY = 16;
        }
        update3DPreview();
        renderLeftPanel();
      });
    });
    panel.querySelector("#bm-ed-anchor-x")?.addEventListener("input", e => {
      state.anchorX = Number(e.target.value) || 16;
      update3DPreview();
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-anchor-y")?.addEventListener("input", e => {
      state.anchorY = Number(e.target.value) || 16;
      update3DPreview();
      updateJsonPreviewBox();
    });

    // JSON Export Controls
    panel.querySelector("#bm-ed-json-mode")?.addEventListener("change", e => {
      state.jsonMode = e.target.value;
      updateJsonPreviewBox();
    });
    panel.querySelector("#bm-ed-copy-json-btn")?.addEventListener("click", async () => {
      const text = buildJsonExportText();
      try {
        await navigator.clipboard.writeText(text);
        showToast("📋 Copied JSON to clipboard!");
      } catch (_) {
        window.BlueMap?.PopupMarker?.copyToClipboard?.(text);
        showToast("📋 Copied JSON to clipboard!");
      }
    });
    panel.querySelector("#bm-ed-download-json-btn")?.addEventListener("click", () => {
      const text = buildJsonExportText();
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "markers.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("⬇ Downloaded markers.json to your PC!");
    });

    // Saved Markers Tab Actions
    panel.querySelector("#bm-ed-refresh-saved-btn")?.addEventListener("click", refreshServerData);

    panel.querySelectorAll("[data-fly-set]").forEach(btn => {
      btn.addEventListener("click", () => {
        const sId = btn.dataset.flySet;
        const mId = btn.dataset.flyId;
        const mObj = state.existingMarkers?.[sId]?.markers?.[mId];
        if (mObj?.position && window.bluemap?.mapViewer?.controlsManager) {
          const pos = window.bluemap.mapViewer.controlsManager.position;
          pos.set(mObj.position.x || 0, mObj.position.y || 67, mObj.position.z || 0);
          window.bluemap.mapViewer.redraw();
        }
      });
    });

    panel.querySelectorAll("[data-edit-set]").forEach(btn => {
      btn.addEventListener("click", () => {
        const sId = btn.dataset.editSet;
        const mId = btn.dataset.editId;
        const sObj = state.existingMarkers?.[sId];
        const mObj = sObj?.markers?.[mId];
        if (!mObj) return;

        state.setId = sId;
        state.setLabel = sObj?.label || sId;
        state.setCustomEdited = true;
        state.markerId = mId;
        state.markerIdCustomEdited = true;
        state.type = mObj.type || "shape";
        state.label = mObj.label || mId;
        state.detail = mObj.detail || "";
        state.depthTest = !!mObj.depthTest;
        state.lineWidth = mObj.lineWidth ?? 2;
        if (mObj.lineColor) {
          state.lineColorHex = rgbaObjToHex(mObj.lineColor);
          state.lineOpacity = mObj.lineColor.a ?? 1.0;
        }
        if (mObj.fillColor) {
          state.fillColorHex = rgbaObjToHex(mObj.fillColor);
          state.fillOpacity = mObj.fillColor.a ?? 0.35;
        }

        if (mObj.type === "poi") {
          state.icon = mObj.icon || "spawn.png";
          state.anchorX = mObj.anchor?.x ?? 16;
          state.anchorY = mObj.anchor?.y ?? 16;
          state.points = mObj.position ? [{ x: mObj.position.x, y: mObj.position.y, z: mObj.position.z }] : [];
        } else if (mObj.type === "line") {
          state.points = Array.isArray(mObj.line) ? mObj.line.map(p => ({ x: p.x, y: p.y, z: p.z })) : [];
        } else {
          state.shapeY = mObj.shapeY ?? (mObj.position?.y || 67);
          state.shapeMinY = mObj.shapeMinY ?? 60;
          state.shapeMaxY = mObj.shapeMaxY ?? 95;
          const yVal = mObj.type === "extrude" ? state.shapeMinY : state.shapeY;
          state.points = Array.isArray(mObj.shape) ? mObj.shape.map(p => ({ x: p.x, y: yVal, z: p.z })) : [];
        }

        state.activeTab = "create";
        update3DPreview();
        renderLeftPanel();
      });
    });

    panel.querySelectorAll("[data-del-set]").forEach(btn => {
      btn.addEventListener("click", () => {
        deleteSavedMarker(getActiveMapId(), btn.dataset.delSet, btn.dataset.delId);
      });
    });
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /**
   * Global keyboard shield: prevents BlueMap's window keydown/keyup listeners (WASD/Space/Shift/etc.)
   * from calling e.preventDefault() or moving the camera whenever an input/textarea/select is focused.
   */
  for (const keyEvt of ["keydown", "keyup", "keypress"]) {
    document.addEventListener(keyEvt, e => {
      const t = e.target;
      if (!t) return;
      const tag = t.tagName ? t.tagName.toUpperCase() : "";
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        t.isContentEditable ||
        t.closest?.("#bm-editor-left-panel") ||
        t.closest?.(".bm-popup-editor-box")
      ) {
        e.stopPropagation();
      }
    }, false);
  }

  /**
   * Hooks into BlueMap once window.bluemap and window.BlueMap are ready.
   */
  function hookBlueMap() {
    const bm = window.bluemap;
    const BM = window.BlueMap;
    if (!bm || !bm.mapViewer || !bm.popupMarker || !BM) {
      setTimeout(hookBlueMap, 250);
      return;
    }

    // 1. Preserve our preview MarkerSet during NormalMarkerManager auto-updates
    if (BM.NormalMarkerManager && !BM.NormalMarkerManager.__bmEditorPatched) {
      BM.NormalMarkerManager.__bmEditorPatched = true;
      BM.NormalMarkerManager.prototype.updateFromData = function (data) {
        this.root.updateMarkerSetsFromData(data, ["bm-players", "bm-popup-set", PREVIEW_SET_ID]);
        return true;
      };
      BM.NormalMarkerManager.prototype.clear = function () {
        this.root.updateMarkerSetsFromData({}, ["bm-players", "bm-popup-set", PREVIEW_SET_ID]);
      };
    }

    // 2. While picking points in the editor, let clicks pass through existing ObjectMarkers & popup cube
    if (BM.ObjectMarker && !BM.ObjectMarker.__bmEditorPatched) {
      BM.ObjectMarker.__bmEditorPatched = true;
      const origObjectClick = BM.ObjectMarker.prototype.onClick;
      BM.ObjectMarker.prototype.onClick = function (e) {
        if (state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
          return false;
        }
        return origObjectClick.call(this, e);
      };
    }
    if (bm.popupMarker.cube) {
      bm.popupMarker.cube.onClick = () => {
        if (state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
          return false;
        }
        return true;
      };
    }

    // 3. Keep popup open when clicking inside the persistent left panel
    const origRemoveHandler = bm.popupMarker.removeHandler;
    bm.popupMarker.removeHandler = evt => {
      const path = evt.composedPath ? evt.composedPath() : [];
      const leftPanel = document.getElementById("bm-editor-left-panel");
      if (leftPanel && path.includes(leftPanel)) {
        return;
      }
      origRemoveHandler(evt);
    };

    // 4. Wrap popupMarker.onMapInteraction to capture block clicks & inject "+ Add Marker"
    const origOnMapInteraction = bm.popupMarker.onMapInteraction.bind(bm.popupMarker);
    bm.popupMarker.onMapInteraction = evt => {
      origOnMapInteraction(evt);

      const hasHit = !!(evt?.detail?.hiresHit || (evt?.detail?.lowresHits && evt.detail.lowresHits.length > 0));
      if (!hasHit) return;

      const hasY = !!evt.detail.hiresHit;
      const clickedBlock = {
        x: bm.popupMarker.position.x,
        y: hasY ? bm.popupMarker.position.y : Math.round(state.shapeY || 67),
        z: bm.popupMarker.position.z,
        hasY
      };

      if (state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
        addBlockPoint(clickedBlock);
      }

      decorateBlockPopup(clickedBlock);
    };

    ensureLeftPanelExists();
    refreshServerData();
    console.info("[BlueMapWebMarkers] Marker Studio initialized (Admin Mode).");
  }

  hookBlueMap();
})();
