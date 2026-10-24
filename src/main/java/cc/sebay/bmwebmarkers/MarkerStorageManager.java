package cc.sebay.bmwebmarkers;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.reflect.TypeToken;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.gson.MarkerGson;
import de.bluecolored.bluemap.api.markers.Marker;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.common.api.BlueMapAPIImpl;
import de.bluecolored.bluemap.common.plugin.Plugin;
import de.bluecolored.bluemap.common.web.MapRequestHandler;
import de.bluecolored.bluemap.common.web.RoutingRequestHandler;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Type;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Handles reading, merging, saving, and broadcasting BlueMap markers.json data.
 */
public class MarkerStorageManager {

    private static final Type MARKER_SET_MAP_TYPE = new TypeToken<Map<String, MarkerSet>>() {}.getType();

    private final BlueMapWebMarkersPlugin plugin;
    private final File markersDir;
    private final Map<String, Map<String, MarkerSet>> cachedMapSets = new ConcurrentHashMap<>();
    private final Set<String> protectedMarkers = Collections.newSetFromMap(new ConcurrentHashMap<>());

    public MarkerStorageManager(BlueMapWebMarkersPlugin plugin) {
        this.plugin = plugin;
        this.markersDir = new File(plugin.getDataFolder(), "markers");
        if (!this.markersDir.exists()) {
            this.markersDir.mkdirs();
        }
        reloadConfigValues();
    }

    public void reloadConfigValues() {
        protectedMarkers.clear();
        for (String item : plugin.getConfig().getStringList("protected-markers")) {
            if (item != null && !item.isBlank()) {
                protectedMarkers.add(item.trim().toLowerCase());
            }
        }
    }

    public boolean isProtected(String mapId, String setId, String markerId) {
        String key = (mapId + ":" + setId + ":" + markerId).toLowerCase();
        if (protectedMarkers.contains(key)) {
            return true;
        }
        // Always protect world:1:1 (SPAWN example POI) by default
        return "world".equalsIgnoreCase(mapId) && "1".equals(setId) && "1".equals(markerId);
    }

    /**
     * Synchronizes disk storage with BlueMap's in-memory MarkerSets for all maps.
     * Ensures neither BMMarker reloads nor server restarts lose web-created markers,
     * while preserving existing in-game markers such as SPAWN.
     */
    public synchronized void syncWithBlueMap(BlueMapAPI api) {
        for (BlueMapMap map : api.getMaps()) {
            String mapId = map.getId();
            Map<String, MarkerSet> liveSets = map.getMarkerSets();
            Map<String, MarkerSet> storedSets = cachedMapSets.computeIfAbsent(mapId, this::loadStoredSets);

            boolean storedChanged = false;
            boolean liveChanged = false;

            // 1. Import any live sets/markers (e.g. from BMMarker) that aren't in storedSets yet
            for (Map.Entry<String, MarkerSet> liveEntry : liveSets.entrySet()) {
                String setId = liveEntry.getKey();
                MarkerSet liveSet = liveEntry.getValue();
                MarkerSet storedSet = storedSets.get(setId);
                if (storedSet == null) {
                    // Clone via MarkerGson
                    String json = MarkerGson.INSTANCE.toJson(liveSet, MarkerSet.class);
                    storedSet = MarkerGson.INSTANCE.fromJson(json, MarkerSet.class);
                    storedSets.put(setId, storedSet);
                    storedChanged = true;
                } else {
                    for (Map.Entry<String, Marker> mEntry : liveSet.getMarkers().entrySet()) {
                        String mId = mEntry.getKey();
                        if (!storedSet.getMarkers().containsKey(mId)) {
                            String mJson = MarkerGson.INSTANCE.toJson(mEntry.getValue(), Marker.class);
                            Marker cloned = MarkerGson.INSTANCE.fromJson(mJson, Marker.class);
                            storedSet.getMarkers().put(mId, cloned);
                            storedChanged = true;
                        }
                    }
                }
            }

            // 2. Push any stored sets/markers into BlueMap's liveSets if missing
            for (Map.Entry<String, MarkerSet> storedEntry : storedSets.entrySet()) {
                String setId = storedEntry.getKey();
                MarkerSet storedSet = storedEntry.getValue();
                MarkerSet liveSet = liveSets.get(setId);
                if (liveSet == null) {
                    String json = MarkerGson.INSTANCE.toJson(storedSet, MarkerSet.class);
                    liveSet = MarkerGson.INSTANCE.fromJson(json, MarkerSet.class);
                    liveSets.put(setId, liveSet);
                    liveChanged = true;
                } else {
                    if (storedSet.getLabel() != null && !storedSet.getLabel().isEmpty()
                            && (liveSet.getLabel() == null || liveSet.getLabel().equals(setId))) {
                        liveSet.setLabel(storedSet.getLabel());
                        liveChanged = true;
                    }
                    for (Map.Entry<String, Marker> mEntry : storedSet.getMarkers().entrySet()) {
                        String mId = mEntry.getKey();
                        if (!liveSet.getMarkers().containsKey(mId)) {
                            String mJson = MarkerGson.INSTANCE.toJson(mEntry.getValue(), Marker.class);
                            Marker cloned = MarkerGson.INSTANCE.fromJson(mJson, Marker.class);
                            liveSet.getMarkers().put(mId, cloned);
                            liveChanged = true;
                        }
                    }
                }
            }

            cachedMapSets.put(mapId, storedSets);

            if (storedChanged) {
                saveStoredSets(mapId, storedSets);
            }
            if (liveChanged) {
                saveAndBroadcast(api, mapId);
            }
        }
    }

    /**
     * Adds or updates a marker inside the target map and marker set, persists it to disk,
     * and broadcasts the update to all BlueMap web viewers immediately.
     */
    public synchronized UpsertResult upsertMarker(
            BlueMapAPI api,
            String mapId,
            String setId,
            String setLabel,
            Boolean toggleable,
            Boolean defaultHidden,
            Integer setSorting,
            String markerId,
            JsonObject markerJson,
            boolean allowOverwriteProtected
    ) throws IOException {
        Optional<BlueMapMap> optMap = api.getMap(mapId);
        if (optMap.isEmpty()) {
            throw new IllegalArgumentException("Unknown BlueMap map ID: " + mapId);
        }
        BlueMapMap map = optMap.get();
        Map<String, MarkerSet> liveSets = map.getMarkerSets();
        Map<String, MarkerSet> storedSets = cachedMapSets.computeIfAbsent(mapId, this::loadStoredSets);

        MarkerSet liveSet = liveSets.get(setId);
        if (liveSet == null) {
            String finalSetLabel = (setLabel != null && !setLabel.isBlank()) ? setLabel.trim() : defaultSetLabelFor(setId);
            liveSet = MarkerSet.builder()
                    .label(finalSetLabel)
                    .toggleable(toggleable != null ? toggleable : true)
                    .defaultHidden(defaultHidden != null ? defaultHidden : false)
                    .sorting(setSorting != null ? setSorting : 0)
                    .build();
            liveSets.put(setId, liveSet);
        } else {
            if (setLabel != null && !setLabel.isBlank()) {
                liveSet.setLabel(setLabel.trim());
            }
            if (toggleable != null) {
                liveSet.setToggleable(toggleable);
            }
            if (defaultHidden != null) {
                liveSet.setDefaultHidden(defaultHidden);
            }
            if (setSorting != null) {
                liveSet.setSorting(setSorting);
            }
        }

        // Protect existing SPAWN marker (world:1:1) from accidental overwrite by auto-incrementing ID
        String finalMarkerId = (markerId != null && !markerId.isBlank()) ? markerId.trim() : nextAvailableMarkerId(liveSet);
        if (!allowOverwriteProtected && isProtected(mapId, setId, finalMarkerId) && liveSet.getMarkers().containsKey(finalMarkerId)) {
            finalMarkerId = nextAvailableMarkerId(liveSet);
        }

        Marker marker = MarkerGson.INSTANCE.fromJson(markerJson, Marker.class);
        if (marker == null) {
            throw new IllegalArgumentException("Failed to deserialize marker JSON");
        }

        // For ShapeMarker, ExtrudeMarker, LineMarker: ensure center position is calculated if missing
        ensureMarkerPosition(marker, markerJson);

        liveSet.getMarkers().put(finalMarkerId, marker);

        // Mirror into storedSets
        String liveSetSerialized = MarkerGson.INSTANCE.toJson(liveSet, MarkerSet.class);
        MarkerSet clonedSet = MarkerGson.INSTANCE.fromJson(liveSetSerialized, MarkerSet.class);
        storedSets.put(setId, clonedSet);

        saveStoredSets(mapId, storedSets);
        saveAndBroadcast(api, mapId);

        String fullMarkersJson = MarkerGson.INSTANCE.toJson(liveSets, MARKER_SET_MAP_TYPE);
        String singleMarkerJson = MarkerGson.INSTANCE.toJson(marker, Marker.class);
        return new UpsertResult(mapId, setId, liveSet.getLabel(), finalMarkerId, singleMarkerJson, fullMarkersJson);
    }

    /**
     * Deletes a marker by mapId, setId, and markerId (unless protected).
     */
    public synchronized String deleteMarker(BlueMapAPI api, String mapId, String setId, String markerId) throws IOException {
        if (isProtected(mapId, setId, markerId)) {
            throw new IllegalArgumentException("Marker '" + markerId + "' in set '" + setId + "' is protected and cannot be deleted.");
        }

        Optional<BlueMapMap> optMap = api.getMap(mapId);
        if (optMap.isEmpty()) {
            throw new IllegalArgumentException("Unknown BlueMap map ID: " + mapId);
        }
        BlueMapMap map = optMap.get();
        Map<String, MarkerSet> liveSets = map.getMarkerSets();
        Map<String, MarkerSet> storedSets = cachedMapSets.computeIfAbsent(mapId, this::loadStoredSets);

        MarkerSet liveSet = liveSets.get(setId);
        if (liveSet != null) {
            liveSet.getMarkers().remove(markerId);
        }
        MarkerSet storedSet = storedSets.get(setId);
        if (storedSet != null) {
            storedSet.getMarkers().remove(markerId);
        }

        saveStoredSets(mapId, storedSets);
        saveAndBroadcast(api, mapId);

        return MarkerGson.INSTANCE.toJson(liveSets, MARKER_SET_MAP_TYPE);
    }

    public synchronized String getMarkersJson(BlueMapAPI api, String mapId) {
        Optional<BlueMapMap> optMap = api.getMap(mapId);
        if (optMap.isEmpty()) {
            return "{}";
        }
        return MarkerGson.INSTANCE.toJson(optMap.get().getMarkerSets(), MARKER_SET_MAP_TYPE);
    }

    private void ensureMarkerPosition(Marker marker, JsonObject markerJson) {
        if (markerJson != null && markerJson.has("position") && markerJson.get("position").isJsonObject()) {
            return;
        }
        try {
            if (marker instanceof de.bluecolored.bluemap.api.markers.ShapeMarker sm) {
                sm.centerPosition();
            } else if (marker instanceof de.bluecolored.bluemap.api.markers.ExtrudeMarker em) {
                em.centerPosition();
            } else if (marker instanceof de.bluecolored.bluemap.api.markers.LineMarker lm) {
                lm.centerPosition();
            }
        } catch (Exception ignored) {
        }
    }

    private String nextAvailableMarkerId(MarkerSet set) {
        int i = 1;
        while (set.getMarkers().containsKey(String.valueOf(i))) {
            i++;
        }
        return String.valueOf(i);
    }

    private String defaultSetLabelFor(String setId) {
        if ("1".equals(setId)) return plugin.getConfig().getString("default-sets.poi.label", "SPAWN");
        if ("2".equals(setId)) return plugin.getConfig().getString("default-sets.shape.label", "Bases");
        return setId;
    }

    private Map<String, MarkerSet> loadStoredSets(String mapId) {
        File file = new File(markersDir, mapId + ".json");
        if (!file.exists()) {
            return new ConcurrentHashMap<>();
        }
        try {
            String content = Files.readString(file.toPath(), StandardCharsets.UTF_8);
            Map<String, MarkerSet> parsed = MarkerGson.INSTANCE.fromJson(content, MARKER_SET_MAP_TYPE);
            if (parsed != null) {
                return new ConcurrentHashMap<>(parsed);
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Failed to read stored markers for " + mapId + ": " + e.getMessage());
        }
        return new ConcurrentHashMap<>();
    }

    private void saveStoredSets(String mapId, Map<String, MarkerSet> sets) {
        File file = new File(markersDir, mapId + ".json");
        try {
            String json = MarkerGson.INSTANCE.toJson(sets, MARKER_SET_MAP_TYPE);
            Files.writeString(file.toPath(), json, StandardCharsets.UTF_8);
        } catch (IOException e) {
            plugin.getLogger().warning("Failed to save markers for " + mapId + ": " + e.getMessage());
        }
    }

    /**
     * Triggers BlueMap's saveMarkerStates() and flushes the LiveDataSupplierBroadcaster cache
     * so both the disk file (bluemap/web/maps/<map>/live/markers.json) and live HTTP/SSE endpoints
     * reflect the changes immediately.
     */
    public void saveAndBroadcast(BlueMapAPI api, String mapId) {
        try {
            if (api instanceof BlueMapAPIImpl apiImpl) {
                Plugin bmPlugin = apiImpl.plugin();
                if (bmPlugin != null) {
                    bmPlugin.saveMarkerStates();
                    flushBroadcasterCache(bmPlugin);
                }
            }
            // Also write directly to webroot/maps/<mapId>/live/markers.json if present
            Optional<BlueMapMap> optMap = api.getMap(mapId);
            if (optMap.isPresent()) {
                Path liveMarkersPath = api.getWebApp().getWebRoot().resolve("maps").resolve(mapId).resolve("live").resolve("markers.json");
                if (Files.exists(liveMarkersPath.getParent())) {
                    String json = MarkerGson.INSTANCE.toJson(optMap.get().getMarkerSets(), MARKER_SET_MAP_TYPE);
                    Files.writeString(liveMarkersPath, json, StandardCharsets.UTF_8);
                }
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Error while broadcasting marker state for " + mapId + ": " + e.getMessage());
        }
    }

    private void flushBroadcasterCache(Plugin bmPlugin) {
        try {
            RoutingRequestHandler routing = bmPlugin.getWebRequestHandler();
            if (routing == null) return;
            for (RoutingRequestHandler.Route route : routing.getRoutes()) {
                if (route.getHandler() instanceof MapRequestHandler mapHandler) {
                    Field broadcasterField = MapRequestHandler.class.getDeclaredField("markerDataBroadcaster");
                    broadcasterField.setAccessible(true);
                    Object broadcaster = broadcasterField.get(mapHandler);
                    if (broadcaster != null) {
                        Field lastUpdateField = broadcaster.getClass().getDeclaredField("lastUpdate");
                        lastUpdateField.setAccessible(true);
                        lastUpdateField.setLong(broadcaster, -1L);

                        Method updateMethod = broadcaster.getClass().getDeclaredMethod("update");
                        updateMethod.setAccessible(true);
                        updateMethod.invoke(broadcaster);
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    public record UpsertResult(
            String mapId,
            String setId,
            String setLabel,
            String markerId,
            String singleMarkerJson,
            String fullMarkersJson
    ) {}
}
