/**
 * BlueMap Web Marker Studio (bm-marker-editor.js)
 * Interactive in-map marker creator (Shapes, Extrudes, POIs, Lines) for BlueMap 5.x.
 */
(() => {
  if (window.__BM_MARKER_EDITOR_LOADED__) return;
  window.__BM_MARKER_EDITOR_LOADED__ = true;

  const PREVIEW_SET_ID = "bm-editor-preview-set";
  const TOKEN_STORAGE_KEY = "bm_editor_admin_token";
  const SESSION_STORAGE_KEY = "bm_editor_player_session";
  const MAX_TEXT_LENGTH = 128;

  const url = new URL(window.location.href);
  const usersPage = window.__BM_EDITOR_MODE === "users" || /^\/users(?:\/|$)/.test(url.pathname);
  const adminPage = window.__BM_EDITOR_MODE === "admin" || /^\/admin(?:\/|$)/.test(url.pathname)
    || url.searchParams.has("admin") || url.searchParams.has("token");
  if (!usersPage && !adminPage) return;
  const defaultLoginMode = usersPage ? "guest" : "admin";

  const urlToken = url.searchParams.get("token")?.trim() || "";
  if (url.searchParams.has("token")) {
    url.searchParams.delete("token");
    history.replaceState(history.state, "", url);
  }
  let savedToken = urlToken;
  let savedSession = "";
  try {
    if (usersPage) savedSession = sessionStorage.getItem(SESSION_STORAGE_KEY) || "";
    if (adminPage && !savedToken) savedToken = localStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch (_) {}

  const state = {
    panelOpen: false,
    activeTab: "create", // "create" | "saved"
    pickingEnabled: true,
    snapCenter: true,
    type: "shape", // "shape" | "extrude" | "poi" | "line"
    mapId: "world",
    draftMapId: null,
    setId: "2",
    setLabel: "Bases",
    setCustomEdited: false,
    editing: null,
    pendingCreate: null,
    saving: false,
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
    poiColor: "#3b82f6",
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
    editToken: savedToken,
    adminToken: "",
    session: savedSession,
    role: null,
    username: "",
    defaultColor: "#3b82f6",
    loginName: "",
    loginMode: defaultLoginMode,
    loginError: "",
    signingIn: false,
    // Server data
    existingMarkers: {},
    exportMarkers: {},
    markersMapId: null,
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
  let refreshSequence = 0;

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
      (key === "world:1:1");
  }

  function getSetLabel(setId) {
    const savedSet = state.markersMapId === getActiveMapId() ? state.existingMarkers?.[setId] : null;
    return savedSet?.label
      || Object.values(state.defaultSets).find(set => set.id === setId)?.label
      || (setId === "1" ? "SPAWN" : setId === "2" ? "Bases" : setId);
  }

  function applySmartDefaultsForType(newType, preservePoints = true) {
    state.type = newType;
    if (!state.setCustomEdited) {
      const standard = newType === "poi" ? "1" : "2";
      state.setId = state.role === "admin" ? state.defaultSets[newType]?.id || standard : standard;
      state.setLabel = getSetLabel(state.setId);
    }
    if (newType === "poi") {
      if (state.role === "admin" && !state.editing && (state.label === "Base" || !state.label)) {
        state.label = "SPAWN";
      }
      if (!preservePoints && state.points.length > 1) {
        state.points = [state.points[state.points.length - 1]];
      }
    } else if (state.role === "admin" && !state.editing) {
      if (state.label === "SPAWN" || !state.label) state.label = "Base";
    }
  }

  function startNewMarker(type = "shape") {
    state.editing = null;
    state.pendingCreate = null;
    state.draftMapId = null;
    state.setCustomEdited = false;
    state.points = [];
    state.label = state.role === "guest" ? "" : "Base";
    state.detail = "";
    state.lineColorHex = state.defaultColor;
    state.fillColorHex = state.defaultColor;
    state.poiColor = state.defaultColor;
    state.lineOpacity = 1;
    state.fillOpacity = 0.35;
    state.lineWidth = 2;
    state.depthTest = false;
    state.icon = "spawn.png";
    state.anchorX = 16;
    state.anchorY = 16;
    state.listed = true;
    state.minDistance = 0;
    state.maxDistance = 10000000;
    applySmartDefaultsForType(type, false);
  }

  function usesColorPin() {
    return state.role === "guest" || state.editing?.playerOwned === true;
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
        icon: usesColorPin() ? `api/bm-editor/poi-icon/${state.poiColor.slice(1)}.svg` : (state.icon || "spawn.png").trim(),
        anchor: {
          x: usesColorPin() ? 12 : Math.round(Number(state.anchorX) || 16),
          y: usesColorPin() ? 28 : Math.round(Number(state.anchorY) || 16)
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

  function buildJsonExportText() {
    const sets = state.markersMapId === getActiveMapId() ? state.exportMarkers : {};
    const setId = state.setId;
    if (state.jsonMode === "single") {
      const saved = state.editing;
      const marker = saved && sets[saved.setId]?.markers?.[saved.id];
      return JSON.stringify(marker ? { [saved.id]: marker } : {}, null, 2);
    }
    if (state.jsonMode === "append") {
      return JSON.stringify(sets[setId] ? { [setId]: sets[setId] } : {}, null, 2);
    }
    return JSON.stringify(sets, null, 2);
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

    if (!state.role || !state.panelOpen || state.activeTab !== "create" || state.points.length === 0
        || state.draftMapId !== getActiveMapId()) {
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

  function authHeaders() {
    if (state.role === "admin") return { "X-BM-Token": state.adminToken };
    if (state.session) return { Authorization: `Bearer ${state.session}` };
    return {};
  }

  async function editorRequest(path, { method = "GET", data, headers = authHeaders() } = {}) {
    if (data) {
      // BlueMap 5.29 can consume a coalesced body while reading the request headers.
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      let raw = "";
      for (const byte of bytes) raw += String.fromCharCode(byte);
      headers = { ...headers, "X-BM-Payload": btoa(raw) };
    }
    const response = await fetch(`/api/bm-editor/${path}`, {
      method,
      cache: "no-store",
      headers
    });
    const result = await response.json();
    if (!response.ok || result.ok === false) {
      const error = new Error(result.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.code = result.code;
      throw error;
    }
    return result;
  }

  async function signIn(mode, resume = false) {
    if (state.signingIn) return;
    state.signingIn = true;
    state.loginError = "";
    renderLeftPanel();
    try {
      let identity;
      if (mode === "admin") {
        const token = state.editToken.trim();
        if (!token) throw new Error("Enter your admin token.");
        identity = await editorRequest("verify", { method: "POST", headers: { "X-BM-Token": token } });
        state.adminToken = token;
        state.session = "";
        try {
          if (adminPage) localStorage.setItem(TOKEN_STORAGE_KEY, token);
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        } catch (_) {}
      } else {
        const username = state.loginName.trim();
        if (!resume && !username) throw new Error("Enter your Minecraft name.");
        identity = resume ? await editorRequest("session")
          : await editorRequest("login", { method: "POST", data: { username }, headers: {} });
        state.session = identity.session || state.session;
        try { sessionStorage.setItem(SESSION_STORAGE_KEY, state.session); } catch (_) {}
      }
      state.role = identity.role;
      state.username = identity.username;
      state.defaultColor = identity.defaultColor || "#3b82f6";
      state.activeTab = "create";
      startNewMarker();
      refreshServerData();
    } catch (error) {
      state.loginError = error.message;
      if (resume && (error.status === 401 || error.status === 403)) {
        state.session = "";
        try { sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch (_) {}
      }
    } finally {
      state.signingIn = false;
      renderLeftPanel();
    }
  }

  function clearLogin(message = "") {
    refreshSequence++;
    state.role = null;
    state.adminToken = "";
    state.editToken = "";
    state.session = "";
    state.defaultColor = "#3b82f6";
    state.loginMode = defaultLoginMode;
    state.loginError = message;
    state.existingMarkers = {};
    state.exportMarkers = {};
    state.markersMapId = null;
    try {
      if (adminPage) localStorage.removeItem(TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}
    startNewMarker();
    update3DPreview();
    renderLeftPanel();
  }

  function signOut() {
    if (state.session) editorRequest("logout", { method: "POST" }).catch(() => {});
    clearLogin();
  }

  async function loadEditorSettings() {
    try {
      const data = await editorRequest("status");
      state.mapId = data.defaultMap || state.mapId;
      if (data.defaultSets) state.defaultSets = data.defaultSets;
      if (data.icons?.length) state.availableIcons = data.icons;
      if (data.protectedMarkers) state.protectedMarkers = data.protectedMarkers;
    } catch (error) {
      showToast(`Could not load editor settings: ${error.message}`, "error");
    }
  }

  async function refreshServerData() {
    if (!state.role) return;
    const mapId = getActiveMapId();
    const sequence = ++refreshSequence;
    const query = `?map=${encodeURIComponent(mapId)}`;
    try {
      const [editorData, exportData] = await Promise.all([
        editorRequest(`claims${query}`),
        state.role === "admin" ? editorRequest(`markers${query}`) : Promise.resolve({})
      ]);
      if (sequence !== refreshSequence || mapId !== getActiveMapId()) return;
      state.existingMarkers = editorData.sets;
      state.exportMarkers = exportData;
      state.markersMapId = mapId;
      renderLeftPanel();
    } catch (error) {
      if (sequence !== refreshSequence) return;
      if (error.status === 401) clearLogin(error.message);
      else showToast(`Could not load claims: ${error.message}`, "error");
    }
  }

  async function refreshMapMarkers(mapId) {
    try {
      const response = await fetch(`maps/${encodeURIComponent(mapId)}/live/markers.json`, { cache: "no-store" });
      if (!response.ok) return;
      const markers = await response.json();
      if (mapId !== getActiveMapId()) return;
      window.bluemap?.markerFileManager?.updateFromData(markers);
      window.bluemap?.mapViewer?.redraw();
    } catch (_) {
      // BlueMap also refreshes this marker data through its normal live updates.
    }
  }

  function newRequestId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async function submitMarkerToServer() {
    if (!state.role || state.saving) return;
    const mapId = getActiveMapId();
    if (state.draftMapId && state.draftMapId !== mapId) {
      showToast("Return to the draft's map or start a new marker.", "error");
      return;
    }
    if (!state.label.trim()) {
      showToast("Enter a name for the claim.", "error");
      return;
    }
    const minPoints = state.type === "poi" ? 1 : state.type === "line" ? 2 : 3;
    if (state.points.length < minPoints) {
      showToast(`Select at least ${minPoints} point${minPoints === 1 ? "" : "s"} on the map.`, "error");
      return;
    }

    const marker = buildMarkerObject();
    const payload = {
      mapId, setId: state.setId, marker,
      color: state.type === "poi" ? state.poiColor : state.lineColorHex
    };
    if (state.role === "admin" && state.setLabel.trim()) payload.setLabel = state.setLabel.trim();
    if (state.editing) {
      payload.markerId = state.editing.id;
      if (state.editing.revision == null) payload.legacy = true;
      else payload.revision = state.editing.revision;
    } else {
      const draft = JSON.stringify(payload);
      if (state.pendingCreate?.draft !== draft) {
        state.pendingCreate = { draft, requestId: newRequestId() };
      }
      payload.requestId = state.pendingCreate.requestId;
    }

    state.saving = true;
    renderLeftPanel();
    try {
      const data = await editorRequest("upsert", { method: "POST", data: payload });
      showToast(`Saved “${marker.label}” to BlueMap.`);
      startNewMarker(state.type);
      await Promise.all([refreshMapMarkers(data.mapId), refreshServerData()]);
    } catch (error) {
      handleMutationError("Could not save claim", error);
    } finally {
      state.saving = false;
      update3DPreview();
      renderLeftPanel();
    }
  }

  function handleMutationError(label, error) {
    if (error.status === 401) {
      clearLogin(error.message);
      return;
    }
    showToast(`${label}: ${error.message}`, "error");
    if (error.code === "revision_conflict") refreshServerData();
  }

  async function deleteSavedMarker(mapId, setId, markerId) {
    if (!state.role || state.saving || mapId !== getActiveMapId() || mapId !== state.markersMapId) return;
    const marker = state.existingMarkers[setId]?.markers?.[markerId];
    if (!marker || (!marker.claim && isProtectedMarker(mapId, setId, markerId))) return;
    const data = { mapId, setId, markerId };
    if (marker.claim) data.revision = marker.claim.revision;
    else data.legacy = true;
    state.saving = true;
    renderLeftPanel();
    try {
      await editorRequest("delete", { method: "POST", data });
      if (state.editing?.id === markerId && state.editing.setId === setId) startNewMarker();
      showToast(`Deleted “${marker.label || markerId}”.`);
      await Promise.all([refreshMapMarkers(mapId), refreshServerData()]);
    } catch (error) {
      handleMutationError("Could not delete claim", error);
    } finally {
      state.saving = false;
      update3DPreview();
      renderLeftPanel();
    }
  }

  function addBlockPoint(rawBlock) {
    if (!state.role || state.saving) return;
    const mapId = getActiveMapId();
    if (state.draftMapId && state.draftMapId !== mapId) {
      showToast("Return to the draft's map or start a new marker.", "error");
      return;
    }
    state.draftMapId = mapId;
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
    if (!state.role || state.saving) return;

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
        startNewMarker(t.id);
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

  function renderLogin(panel) {
    const guest = usersPage && state.loginMode === "guest";
    panel.innerHTML = `
      <div class="bm-ed-header">
        <div class="bm-ed-title-wrap"><span>⬡ Marker Studio</span></div>
        <button type="button" class="bm-ed-icon-btn" data-close-editor aria-label="Close Studio">✕</button>
      </div>
      <form class="bm-ed-token-bar" id="bm-ed-login-form">
        <div class="bm-ed-field">
          <label for="bm-ed-sign-in-input">${guest ? "Minecraft name" : "Admin token"}</label>
          <input id="bm-ed-sign-in-input"
            type="${guest ? "text" : "password"}"
            value="${escapeHtml(guest ? state.loginName : state.editToken)}"
            autocomplete="${guest ? "username" : "off"}" ${guest ? 'maxlength="16"' : ""} spellcheck="false" required>
        </div>
        ${state.loginError ? `<p class="bm-ed-login-error" role="alert">${escapeHtml(state.loginError)}</p>` : ""}
        <div class="bm-ed-btn-row">
          <button type="submit" class="bm-ed-btn-secondary" ${state.signingIn ? "disabled" : ""}>Sign in</button>
          ${usersPage
            ? `<button type="button" class="bm-ed-btn-secondary" id="bm-ed-login-mode" ${state.signingIn ? "disabled" : ""}>
                 ${guest ? "Use admin token" : "Use Minecraft name"}
               </button>`
            : `<a class="bm-ed-link" href="/users">Sign in with a Minecraft name</a>`}
        </div>
      </form>
    `;
    const input = panel.querySelector("#bm-ed-sign-in-input");
    input.addEventListener("input", () => {
      if (guest) state.loginName = input.value;
      else state.editToken = input.value;
    });
    panel.querySelector("#bm-ed-login-form").addEventListener("submit", event => {
      event.preventDefault();
      signIn(guest ? "guest" : "admin");
    });
    panel.querySelector("#bm-ed-login-mode")?.addEventListener("click", () => {
      state.loginMode = guest ? "admin" : "guest";
      state.loginError = "";
      renderLeftPanel();
      panel.querySelector("#bm-ed-sign-in-input").focus();
    });
    panel.querySelector("[data-close-editor]").addEventListener("click", closeLeftPanel);
  }

  function renderLeftPanel() {
    const { launcher, panel } = ensureLeftPanelExists();
    launcher.hidden = state.panelOpen;
    panel.hidden = !state.panelOpen;
    if (!state.panelOpen) return;
    if (!state.role) {
      renderLogin(panel);
      return;
    }

    const mapId = getActiveMapId();
    const admin = state.role === "admin";
    const existingSetEntries = state.markersMapId === mapId ? Object.entries(state.existingMarkers) : [];
    const setIds = new Set(["1", "2"]);
    if (admin) {
      existingSetEntries.forEach(([id]) => setIds.add(id));
      Object.values(state.defaultSets).forEach(set => setIds.add(set.id));
    }
    setIds.add(state.setId);
    const setOptionsHtml = Array.from(setIds, id => {
      const label = id === "1" ? "POI" : id === "2" ? "Bases" : getSetLabel(id);
      return `<option value="${escapeHtml(id)}" ${state.setId === id ? "selected" : ""}>
        ${escapeHtml(id)} – ${escapeHtml(label)}</option>`;
    }).join("");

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
    if (state.type === "poi" && usesColorPin()) {
      typeSpecificHtml = `
        <div class="bm-ed-section">
          <div class="bm-ed-field">
            <label for="bm-ed-poi-color">Pin color</label>
            <input id="bm-ed-poi-color" type="color" value="${escapeHtml(state.poiColor)}">
          </div>
        </div>`;
    } else if (state.type === "poi") {
      const iconChips = state.availableIcons.map(ic =>
        `<button type="button" class="bm-ed-chip" data-icon-pick="${escapeHtml(ic)}">${escapeHtml(ic)}</button>`
      ).join("");
      typeSpecificHtml = `
        <div class="bm-ed-section">
          <div class="bm-ed-section-title"><span>POI Icon & Anchor</span></div>
          <div class="bm-ed-field">
            <label for="bm-ed-icon-input">Icon Path / URL</label>
            <input id="bm-ed-icon-input" type="text" maxlength="${MAX_TEXT_LENGTH}" value="${escapeHtml(state.icon)}" placeholder="spawn.png">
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
                const prot = !mObj.claim && isProtectedMarker(mapId, sId, mId);
                const supported = ["poi", "shape", "extrude", "line"].includes(mObj.type);
                return `
                  <div class="bm-ed-saved-marker">
                    <div>
                      <strong>#${escapeHtml(mId)} ${escapeHtml(mObj.label || mId)}</strong>
                      <span style="font-size:0.7rem;color:var(--bm-ed-muted);margin-left:0.3rem;">(${escapeHtml(mObj.type || "marker")})</span>
                      ${admin && mObj.claim ? `<small>${escapeHtml(mObj.claim.username)}</small>` : ""}
                    </div>
                    <div class="bm-ed-saved-actions">
                      <button type="button" class="bm-popup-mini-btn" data-fly-set="${escapeHtml(sId)}" data-fly-id="${escapeHtml(mId)}" title="Fly to marker">🎯</button>
                      ${!prot && supported ? `<button type="button" class="bm-popup-mini-btn" data-edit-set="${escapeHtml(sId)}" data-edit-id="${escapeHtml(mId)}" title="Load into editor">✎</button>` : ""}
                      ${prot
                        ? `<span title="Protected Marker" style="font-size:0.75rem;padding:0 0.25rem;">🔒</span>`
                        : `<button type="button" class="bm-popup-mini-btn" data-del-set="${escapeHtml(sId)}" data-del-id="${escapeHtml(mId)}" title="Delete marker" ${state.saving ? "disabled" : ""}>🗑</button>`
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
          <button type="button" id="bm-ed-header-check-btn" class="bm-ed-check-btn"
            ${state.activeTab !== "create" ? "hidden" : ""} ${state.saving ? "disabled" : ""}>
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
          ${admin ? "Saved markers" : "My claims"}
        </button>
      </div>

      <div class="bm-ed-token-bar bm-ed-token-top">
        <span>${escapeHtml(state.username)}</span>
        <button type="button" id="bm-ed-logout" class="bm-popup-mini-btn" ${state.saving ? "disabled" : ""}>Sign out</button>
      </div>

      <!-- CREATE TAB -->
      <div class="bm-ed-body" ${state.activeTab === "create" ? "" : "hidden"} ${state.saving ? "inert" : ""}>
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
          <div class="bm-ed-section-title">
            <span>${state.editing ? "Edit marker" : "New marker"}</span>
            ${state.editing || (state.draftMapId && state.draftMapId !== mapId)
              ? '<button type="button" id="bm-ed-new-marker" class="bm-popup-mini-btn">New marker</button>' : ""}
          </div>
          <div class="bm-ed-field">
            <label for="bm-ed-set-id">Set ID</label>
            <select id="bm-ed-set-id" ${state.editing && state.editing.revision == null ? "disabled" : ""}>${setOptionsHtml}</select>
          </div>
          ${admin ? `<div class="bm-ed-field">
              <label for="bm-ed-set-label">Set Label</label>
              <input id="bm-ed-set-label" type="text" maxlength="${MAX_TEXT_LENGTH}" value="${escapeHtml(state.setLabel)}">
            </div>` : ""}
            <div class="bm-ed-field">
              <label for="bm-ed-marker-label">Name</label>
              <input id="bm-ed-marker-label" type="text" maxlength="${MAX_TEXT_LENGTH}" value="${escapeHtml(state.label)}" placeholder="e.g. SPAWN or Base" required>
            </div>
          ${admin && state.editing && state.editing.revision == null ? `<div class="bm-ed-field">
            <label for="bm-ed-marker-detail">Detail / Popup Description (optional)</label>
            <input id="bm-ed-marker-detail" type="text" maxlength="${MAX_TEXT_LENGTH}" value="${escapeHtml(state.detail)}" placeholder="Defaults to Marker Label">
          </div>` : ""}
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

        ${admin ? `<div class="bm-ed-section">
          <div class="bm-ed-section-title">
            <span>markers.json export</span>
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
        </div>` : ""}
      </div>

      <!-- SAVED MARKERS TAB -->
      <div class="bm-ed-body" ${state.activeTab === "saved" ? "" : "hidden"}>
        <div class="bm-ed-btn-row">
          <button type="button" id="bm-ed-refresh-saved-btn" class="bm-ed-btn-secondary">↻ Refresh Server Markers</button>
        </div>
        ${savedSetsHtml}
      </div>

      <div class="bm-ed-footer" ${state.activeTab !== "create" ? "hidden" : ""}>
        <button type="button" id="bm-editor-submit-btn" class="bm-ed-submit-main" ${state.saving ? "disabled" : ""}>
          <span>✓</span>
          <span>${state.editing ? "Save changes" : "Create claim"}</span>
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
    panel.querySelector("#bm-ed-logout")?.addEventListener("click", signOut);
    panel.querySelector("#bm-ed-new-marker")?.addEventListener("click", () => {
      startNewMarker(state.type);
      update3DPreview();
      renderLeftPanel();
    });

    // Tabs
    panel.querySelectorAll(".bm-ed-tab").forEach(btn => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.dataset.tab;
        update3DPreview();
        renderLeftPanel();
        if (state.activeTab === "saved") refreshServerData();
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

    panel.querySelector("#bm-ed-set-id")?.addEventListener("change", e => {
      state.setId = e.target.value;
      state.setCustomEdited = true;
      state.setLabel = getSetLabel(state.setId);
      renderLeftPanel();
    });

    panel.querySelector("#bm-ed-set-label")?.addEventListener("input", e => {
      state.setLabel = e.target.value;
      state.setCustomEdited = true;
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
    panel.querySelector("#bm-ed-poi-color")?.addEventListener("input", e => {
      state.poiColor = e.target.value;
      update3DPreview();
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
        if (state.saving || state.markersMapId !== getActiveMapId()) return;
        const sId = btn.dataset.editSet;
        const mId = btn.dataset.editId;
        const sObj = state.existingMarkers?.[sId];
        const mObj = sObj?.markers?.[mId];
        if (!mObj) return;

        state.setId = sId;
        state.setLabel = sObj?.label || sId;
        state.setCustomEdited = true;
        state.editing = { id: mId, setId: sId, revision: mObj.claim?.revision, playerOwned: mObj.claim?.playerOwned };
        state.draftMapId = state.markersMapId;
        state.pendingCreate = null;
        state.type = mObj.type || "shape";
        state.label = mObj.label || mId;
        state.detail = mObj.detail || "";
        state.poiColor = mObj.claim?.color || state.defaultColor;
        state.depthTest = !!mObj.depthTest;
        state.lineWidth = mObj.lineWidth ?? 2;
        state.lineColorHex = state.defaultColor;
        state.fillColorHex = state.defaultColor;
        state.lineOpacity = 1;
        state.fillOpacity = 0.35;
        state.minDistance = mObj.minDistance ?? 0;
        state.maxDistance = mObj.maxDistance ?? 10000000;
        state.listed = mObj.listed ?? true;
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
        if (state.role && !state.saving && state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
          return false;
        }
        return origObjectClick.call(this, e);
      };
    }
    if (bm.popupMarker.cube) {
      bm.popupMarker.cube.onClick = () => {
        if (state.role && !state.saving && state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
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

      if (state.role && state.panelOpen && state.activeTab === "create" && state.pickingEnabled) {
        addBlockPoint(clickedBlock);
      }

      decorateBlockPopup(clickedBlock);
    };

    bm.mapViewer.events?.addEventListener("bluemapMapChanged", () => {
      refreshServerData();
      update3DPreview();
      renderLeftPanel();
    });
    openLeftPanel();
    loadEditorSettings().then(() => {
      if (state.editToken) return signIn("admin", true);
      if (usersPage && state.session) return signIn("guest", true);
    });
  }

  hookBlueMap();
})();
