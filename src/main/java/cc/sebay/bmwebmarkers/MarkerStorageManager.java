package cc.sebay.bmwebmarkers;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.reflect.TypeToken;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.gson.MarkerGson;
import de.bluecolored.bluemap.api.markers.DetailMarker;
import de.bluecolored.bluemap.api.markers.ExtrudeMarker;
import de.bluecolored.bluemap.api.markers.LineMarker;
import de.bluecolored.bluemap.api.markers.Marker;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import de.bluecolored.bluemap.api.markers.POIMarker;
import de.bluecolored.bluemap.api.markers.ShapeMarker;
import de.bluecolored.bluemap.api.math.Shape;
import de.bluecolored.bluemap.common.api.BlueMapAPIImpl;
import de.bluecolored.bluemap.common.plugin.Plugin;
import de.bluecolored.bluemap.common.web.MapRequestHandler;
import de.bluecolored.bluemap.common.web.RoutingRequestHandler;
import de.bluecolored.bluemap.common.web.http.HttpStatusCode;

import java.awt.geom.Area;
import java.awt.geom.Path2D;
import java.awt.geom.PathIterator;
import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Type;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/** Owns the editable marker state and projects it into BlueMap's live marker sets. */
public class MarkerStorageManager {
    private static final Type MARKER_SET_MAP_TYPE = new TypeToken<Map<String, MarkerSet>>() {}.getType();
    private static final Type CLAIM_MAP_TYPE = new TypeToken<Map<String, Claim>>() {}.getType();
    private static final Gson GSON = new Gson();
    private static final Pattern COLOR = Pattern.compile("#[0-9a-fA-F]{6}");
    private static final Set<String> CLAIM_TYPES = Set.of("poi", "shape", "extrude", "line");
    private static final DateTimeFormatter SERVER_TIME = DateTimeFormatter
            .ofPattern("uuuu-MM-dd HH:mm:ss.SSS xxx", Locale.ROOT);
    private static final DateTimeFormatter DISPLAY_TIME = DateTimeFormatter
            .ofPattern("dd.MM.uuuu HH:mm:ss '(UTC'xxx')'", Locale.ROOT);
    private static final long DEFAULT_MAX_REGION_AREA = 1_000_000;
    private static final int MAX_TEXT_LENGTH = 128;
    private static final String DEFAULT_COLOR = "#3b82f6";

    private final BlueMapWebMarkersPlugin plugin;
    private final Path markersDir;
    private final Map<String, MapState> cachedMaps = new HashMap<>();
    private volatile Set<String> protectedMarkers = Set.of();
    private volatile long maxRegionArea;

    public MarkerStorageManager(BlueMapWebMarkersPlugin plugin) {
        this.plugin = plugin;
        this.markersDir = plugin.getDataFolder().toPath().resolve("markers");
        reloadConfigValues();
    }

    public void reloadConfigValues() {
        Set<String> markers = new HashSet<>();
        markers.add("world:1:1");
        for (String item : plugin.getConfig().getStringList("protected-markers")) {
            if (item != null && !item.isBlank()) markers.add(item.trim().toLowerCase(Locale.ROOT));
        }
        protectedMarkers = Set.copyOf(markers);
        long configuredArea = plugin.getConfig().getLong("max-region-area", DEFAULT_MAX_REGION_AREA);
        maxRegionArea = configuredArea > 0 ? configuredArea : DEFAULT_MAX_REGION_AREA;
    }

    public boolean isProtected(String mapId, String setId, String markerId) {
        return protectedMarkers.contains((mapId + ":" + setId + ":" + markerId).toLowerCase(Locale.ROOT));
    }

    public synchronized void syncWithBlueMap(BlueMapAPI api) {
        for (BlueMapMap map : api.getMaps()) {
            try {
                MapState state = loadState(map.getId());
                MapState updated = state.copy();
                boolean imported = false;
                for (var entry : map.getMarkerSets().entrySet()) {
                    String setId = entry.getKey();
                    MarkerSet original = state.sets().get(setId);
                    MarkerSet staged = original;
                    for (var marker : entry.getValue().getMarkers().entrySet()) {
                        String markerId = marker.getKey();
                        if (state.claims().containsKey(markerId)
                                || (original != null && original.getMarkers().containsKey(markerId))) continue;
                        if (staged == original) {
                            staged = cloneSet(original == null ? entry.getValue() : original);
                            if (original == null) staged.getMarkers().clear();
                            updated.sets().put(setId, staged);
                        }
                        staged.getMarkers().put(markerId, cloneMarker(marker.getValue()));
                        imported = true;
                    }
                    if (original == null && staged == null && entry.getValue().getMarkers().isEmpty()) {
                        updated.sets().put(setId, cloneSet(entry.getValue()));
                        imported = true;
                    }
                }
                if (imported) persist(map.getId(), updated);
                if (publish(map, updated)) saveAndBroadcast(api, map.getId());
            } catch (IOException | RuntimeException e) {
                plugin.getLogger().warning("Failed to sync markers for " + map.getId() + ": " + e.getMessage());
            }
        }
    }

    synchronized JsonObject listMarkers(BlueMapAPI api, EditorAccess.Identity actor, String mapId) throws IOException {
        BlueMapMap map = requireMap(api, mapId);
        MapState state = loadState(mapId);
        JsonObject sets = new JsonObject();
        if (actor.admin()) {
            for (var entry : map.getMarkerSets().entrySet()) {
                JsonObject set = editorSet(sets, entry.getKey(), entry.getValue().getLabel());
                for (var marker : entry.getValue().getMarkers().entrySet()) {
                    if (!state.claims().containsKey(marker.getKey())) {
                        set.getAsJsonObject("markers").add(marker.getKey(), markerJson(marker.getValue()));
                    }
                }
            }
        }
        for (var entry : state.claims().entrySet()) {
            Claim claim = entry.getValue();
            if (claim.deleted() || !canEdit(actor, claim)) continue;
            MarkerSet set = state.sets().get(claim.setId());
            editorSet(sets, claim.setId(), set.getLabel()).getAsJsonObject("markers")
                    .add(entry.getKey(), claimJson(set.getMarkers().get(entry.getKey()), claim));
        }
        return sets;
    }

    synchronized JsonObject saveClaim(BlueMapAPI api, EditorAccess.Identity actor, String mapId, String setId,
                                      String markerId, Long revision, UUID requestId, JsonObject input,
                                      String color, String setLabel) throws IOException {
        BlueMapMap map = requireMap(api, mapId);
        MapState state = loadState(mapId);
        Claim previous = null;
        if (markerId == null) {
            if (revision != null || requestId == null) {
                throw new IllegalArgumentException("A new claim requires a request ID.");
            }
            for (var entry : state.claims().entrySet()) {
                Claim claim = entry.getValue();
                if (requestId.equals(claim.requestId()) && Objects.equals(actor.playerId(), claim.owner())) {
                    if (claim.deleted()) throw revisionConflict();
                    publishAndBroadcast(api, map, state);
                    return result(mapId, entry.getKey(), state, claim);
                }
            }
            do {
                markerId = "claim-" + UUID.randomUUID();
            } while (state.claims().containsKey(markerId) || hasMarker(state.sets(), markerId)
                    || hasMarker(map.getMarkerSets(), markerId) || isProtected(mapId, setId, markerId));
        } else {
            previous = requireClaim(state, actor, markerId, revision);
        }
        validateSet(map, state, actor, setId, previous);
        if (isProtected(mapId, setId, markerId)
                && (previous == null || !setId.equals(previous.setId()))) {
            throw new IllegalArgumentException("This marker location is protected.");
        }

        UUID owner = previous == null ? actor.playerId() : previous.owner();
        String username = previous == null || !actor.admin() ? actor.username() : previous.username();
        String name = requiredName(input, previous);
        String chosenColor = color == null
                ? (previous == null ? Objects.requireNonNullElse(actor.defaultColor(), DEFAULT_COLOR) : previous.color())
                : color;
        if (!COLOR.matcher(chosenColor).matches()) throw new IllegalArgumentException("Invalid plot color.");
        chosenColor = chosenColor.toLowerCase(Locale.ROOT);
        String time = OffsetDateTime.now().format(SERVER_TIME);
        Claim claim = new Claim(setId, owner, username, previous == null ? 1 : previous.revision() + 1,
                time, name, chosenColor, previous == null ? requestId : previous.requestId(), false);

        Marker marker = buildClaimMarker(input, claim, !actor.admin());
        Marker previousMarker = previous == null ? null : state.sets().get(previous.setId()).getMarkers().get(markerId);
        validateRegionArea(marker, previousMarker, input);
        validateIconLength(marker, previousMarker);
        MapState updated = state.copy();
        if (previous != null && !previous.setId().equals(setId)) {
            MarkerSet oldSet = cloneSet(state.sets().get(previous.setId()));
            oldSet.getMarkers().remove(markerId);
            updated.sets().put(previous.setId(), oldSet);
        }
        MarkerSet target = copyTargetSet(map, state, setId, actor.admin() ? setLabel : null);
        target.getMarkers().put(markerId, marker);
        updated.sets().put(setId, target);
        updated.claims().put(markerId, claim);
        persist(mapId, updated);
        MarkerSet liveTarget = map.getMarkerSets().get(setId);
        if (actor.admin() && liveTarget != null && setLabel != null) liveTarget.setLabel(target.getLabel());
        publishAndBroadcast(api, map, updated);
        return result(mapId, markerId, updated, claim);
    }

    synchronized void deleteClaim(BlueMapAPI api, EditorAccess.Identity actor, String mapId,
                                  String markerId, Long revision) throws IOException {
        BlueMapMap map = requireMap(api, mapId);
        MapState state = loadState(mapId);
        Claim claim = requireClaim(state, actor, markerId, revision);
        MapState updated = state.copy();
        MarkerSet target = cloneSet(state.sets().get(claim.setId()));
        target.getMarkers().remove(markerId);
        updated.sets().put(claim.setId(), target);
        updated.claims().put(markerId, claim.asDeleted());
        persist(mapId, updated);
        publishAndBroadcast(api, map, updated);
    }

    synchronized JsonObject saveLegacyMarker(BlueMapAPI api, String mapId, String setId, String markerId,
                                             String setLabel, JsonObject input) throws IOException {
        BlueMapMap map = requireMap(api, mapId);
        MapState state = loadState(mapId);
        Marker previous = requireLegacy(map, state, setId, markerId);
        JsonObject merged = markerJson(previous);
        if (!Objects.equals(previous.getType(), input.get("type").getAsString())) {
            merged = new JsonObject();
        }
        for (var entry : input.entrySet()) merged.add(entry.getKey(), entry.getValue());
        Marker marker = readMarker(merged);
        validateRegionArea(marker, previous, merged);
        validateTextLength(marker.getLabel(), previous.getLabel(), "The marker name");
        if (marker instanceof DetailMarker detail) {
            validateTextLength(detail.getDetail(), previous instanceof DetailMarker old ? old.getDetail() : null,
                    "The marker description");
        }
        validateIconLength(marker, previous);

        MapState updated = state.copy();
        MarkerSet target = copyTargetSet(map, state, setId, setLabel);
        target.getMarkers().put(markerId, marker);
        updated.sets().put(setId, target);
        persist(mapId, updated);

        MarkerSet live = map.getMarkerSets().get(setId);
        if (live != null) {
            live.setLabel(target.getLabel());
            live.getMarkers().put(markerId, cloneMarker(marker));
        }
        publishAndBroadcast(api, map, updated);
        JsonObject result = new JsonObject();
        result.addProperty("mapId", mapId);
        result.addProperty("setId", setId);
        result.addProperty("markerId", markerId);
        result.add("marker", markerJson(marker));
        return result;
    }

    synchronized void deleteLegacyMarker(BlueMapAPI api, String mapId, String setId, String markerId) throws IOException {
        BlueMapMap map = requireMap(api, mapId);
        MapState state = loadState(mapId);
        requireLegacy(map, state, setId, markerId);
        MapState updated = state.copy();
        MarkerSet target = copyTargetSet(map, state, setId, null);
        target.getMarkers().remove(markerId);
        updated.sets().put(setId, target);
        persist(mapId, updated);
        MarkerSet live = map.getMarkerSets().get(setId);
        if (live != null) live.getMarkers().remove(markerId);
        publishAndBroadcast(api, map, updated);
    }

    synchronized JsonObject exportMarkers(BlueMapAPI api, String mapId) {
        return MarkerGson.INSTANCE.toJsonTree(requireMap(api, mapId).getMarkerSets(), MARKER_SET_MAP_TYPE).getAsJsonObject();
    }

    private Marker requireLegacy(BlueMapMap map, MapState state, String setId, String markerId) {
        if (state.claims().containsKey(markerId)) throw revisionConflict();
        if (isProtected(map.getId(), setId, markerId)) {
            throw new EditorRequestException(HttpStatusCode.FORBIDDEN, "protected_marker", "This marker is protected.");
        }
        MarkerSet set = map.getMarkerSets().get(setId);
        Marker marker = set == null ? null : set.getMarkers().get(markerId);
        if (marker == null) throw new EditorRequestException(HttpStatusCode.NOT_FOUND, "marker_missing", "Marker not found.");
        return marker;
    }

    private Claim requireClaim(MapState state, EditorAccess.Identity actor, String markerId, Long revision) {
        Claim claim = state.claims().get(markerId);
        if (claim == null || claim.deleted()) throw revisionConflict();
        if (!canEdit(actor, claim)) {
            throw new EditorRequestException(HttpStatusCode.FORBIDDEN, "not_owner", "This claim belongs to another player.");
        }
        if (revision == null || revision != claim.revision()) throw revisionConflict();
        return claim;
    }

    private static boolean canEdit(EditorAccess.Identity actor, Claim claim) {
        return actor.admin() || Objects.equals(actor.playerId(), claim.owner());
    }

    private EditorRequestException revisionConflict() {
        // BlueMap 5.29's internal HTTP status enum has no 409.
        return new EditorRequestException(HttpStatusCode.BAD_REQUEST, "revision_conflict",
                "This claim changed or was deleted. Reload the claim list.");
    }

    private void validateSet(BlueMapMap map, MapState state, EditorAccess.Identity actor, String setId, Claim previous) {
        if ("1".equals(setId) || "2".equals(setId)) return;
        if (previous != null && previous.setId().equals(setId)) return;
        if (actor.admin() && (map.getMarkerSets().containsKey(setId) || state.sets().containsKey(setId)
                || CLAIM_TYPES.stream().anyMatch(type -> setId.equals(plugin.getConfig().getString("default-sets." + type + ".id"))))) {
            return;
        }
        throw new IllegalArgumentException("Unknown or unavailable marker set.");
    }

    private MarkerSet copyTargetSet(BlueMapMap map, MapState state, String setId, String setLabel) {
        MarkerSet original = state.sets().get(setId);
        if (original == null) original = map.getMarkerSets().get(setId);
        MarkerSet result = original == null ? MarkerSet.builder().label(defaultSetLabel(setId)).build() : cloneSet(original);
        if (setLabel != null && !setLabel.isBlank()) {
            String label = setLabel.trim();
            validateTextLength(label, result.getLabel(), "The marker set label");
            result.setLabel(label);
        }
        return result;
    }

    private String defaultSetLabel(String setId) {
        if ("1".equals(setId)) return plugin.getConfig().getString("default-sets.poi.label", "SPAWN");
        if ("2".equals(setId)) return plugin.getConfig().getString("default-sets.shape.label", "Bases");
        for (String type : new String[]{"poi", "shape", "extrude", "line"}) {
            if (setId.equals(plugin.getConfig().getString("default-sets." + type + ".id"))) {
                return plugin.getConfig().getString("default-sets." + type + ".label", setId);
            }
        }
        return setId;
    }

    private static BlueMapMap requireMap(BlueMapAPI api, String mapId) {
        return api.getMap(mapId).orElseThrow(() -> new IllegalArgumentException("Unknown BlueMap map ID."));
    }

    private static boolean hasMarker(Map<String, MarkerSet> sets, String markerId) {
        return sets.values().stream().anyMatch(set -> set.getMarkers().containsKey(markerId));
    }

    private static String requiredName(JsonObject marker, Claim previous) {
        JsonElement element = marker.get("label");
        if (element == null || !element.isJsonPrimitive() || !element.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("A plot name is required.");
        }
        String name = element.getAsString().trim();
        validateTextLength(name, previous == null ? null : previous.name(), "The plot name");
        if (name.isBlank() || name.codePoints().anyMatch(cp -> Character.isISOControl(cp)
                || Character.getType(cp) == Character.LINE_SEPARATOR || Character.getType(cp) == Character.PARAGRAPH_SEPARATOR)) {
            throw new IllegalArgumentException("Enter a plot name on a single line.");
        }
        return name;
    }

    private static void validateTextLength(String text, String previous, String field) {
        if (text != null && text.length() > MAX_TEXT_LENGTH && !text.equals(previous)) {
            throw new IllegalArgumentException(field + " must be at most " + MAX_TEXT_LENGTH + " characters long.");
        }
    }

    private static void validateIconLength(Marker marker, Marker previous) {
        if (marker instanceof POIMarker poi) {
            validateTextLength(poi.getIconAddress(), previous instanceof POIMarker old ? old.getIconAddress() : null,
                    "The icon path or URL");
        }
    }

    private void validateRegionArea(Marker marker, Marker previous, JsonObject input) {
        Shape shape = regionShape(marker);
        if (shape == null || shape.equals(regionShape(previous))) return;

        long limit = maxRegionArea;
        if (regionAreaExceeds(input.getAsJsonArray("shape"), limit)) {
            throw new EditorRequestException(HttpStatusCode.BAD_REQUEST, "region_too_large",
                    "The selected area exceeds the limit of " + limit + " square blocks.");
        }
    }

    private static Shape regionShape(Marker marker) {
        return switch (marker) {
            case ShapeMarker shape -> shape.getShape();
            case ExtrudeMarker extrude -> extrude.getShape();
            case null, default -> null;
        };
    }

    private static boolean regionAreaExceeds(JsonArray points, long limit) {
        JsonObject first = points.get(0).getAsJsonObject();
        double originX = first.get("x").getAsDouble();
        double originZ = first.get("z").getAsDouble();
        Path2D.Double outline = new Path2D.Double(Path2D.WIND_NON_ZERO, points.size());
        outline.moveTo(0, 0);
        for (int i = 1; i < points.size(); i++) {
            JsonObject point = points.get(i).getAsJsonObject();
            outline.lineTo(point.get("x").getAsDouble() - originX, point.get("z").getAsDouble() - originZ);
        }
        outline.closePath();
        var bounds = outline.getBounds2D();
        double boundsArea = bounds.getWidth() * bounds.getHeight();
        if (!Double.isFinite(boundsArea)) return true;
        if (boundsArea <= limit) return false;

        // Normalize crossed edges, then sum each contour relative to its starting point.
        double twiceArea = 0;
        double startX = 0, startZ = 0, previousX = 0, previousZ = 0;
        double[] point = new double[2];
        for (var contour = new Area(outline).getPathIterator(null); !contour.isDone(); contour.next()) {
            switch (contour.currentSegment(point)) {
                case PathIterator.SEG_MOVETO -> {
                    startX = previousX = point[0];
                    startZ = previousZ = point[1];
                }
                case PathIterator.SEG_LINETO -> {
                    twiceArea += (previousX - startX) * (point[1] - startZ)
                            - (point[0] - startX) * (previousZ - startZ);
                    previousX = point[0];
                    previousZ = point[1];
                }
            }
        }
        return !Double.isFinite(twiceArea) || Math.abs(twiceArea) / 2 > limit;
    }

    private static Marker buildClaimMarker(JsonObject input, Claim claim, boolean guest) {
        JsonObject marker = input.deepCopy();
        String type = marker.get("type").getAsString();
        if (!CLAIM_TYPES.contains(type)) throw new IllegalArgumentException("Unsupported marker type.");
        if ("poi".equals(type)) {
            if (claim.owner() != null) {
                marker.addProperty("icon", "api/bm-editor/poi-icon/" + claim.color().substring(1) + ".svg");
                JsonObject anchor = new JsonObject();
                anchor.addProperty("x", 12);
                anchor.addProperty("y", 28);
                marker.add("anchor", anchor);
            }
            if (guest) marker.remove("classes");
        } else {
            marker.remove("link");
            marker.addProperty("newTab", false);
            if (!marker.has("lineColor") || marker.get("lineColor").isJsonNull()) {
                marker.add("lineColor", rgba(claim.color(), 1));
            }
            if (!"line".equals(type) && (!marker.has("fillColor") || marker.get("fillColor").isJsonNull())) {
                marker.add("fillColor", rgba(claim.color(), 0.35));
            }
        }

        marker.addProperty("label", claim.name());
        marker.addProperty("detail", claimDetail(claim));
        Marker result = readMarker(marker);
        if (!(result instanceof DetailMarker)) throw new IllegalArgumentException("Unsupported marker type.");
        return result;
    }

    private static String claimDetail(Claim claim) {
        String created = claim.created();
        try {
            created = OffsetDateTime.parse(created, SERVER_TIME).format(DISPLAY_TIME);
        } catch (DateTimeParseException ignored) {
            // Keep the original value if it uses an unknown timestamp format.
        }
        return "Name: &quot;" + escapeHtml(claim.name()) + "&quot;<br>User: "
                + escapeHtml(claim.username()) + "<br>Created: " + escapeHtml(created);
    }

    private static JsonObject rgba(String hex, double alpha) {
        int value = Integer.parseInt(hex.substring(1), 16);
        JsonObject rgba = new JsonObject();
        rgba.addProperty("r", value >> 16);
        rgba.addProperty("g", (value >> 8) & 255);
        rgba.addProperty("b", value & 255);
        rgba.addProperty("a", alpha);
        return rgba;
    }

    private static Marker readMarker(JsonObject json) {
        String type = json.get("type").getAsString();
        if (CLAIM_TYPES.contains(type)) {
            String pointsKey = "line".equals(type) ? "line" : "shape";
            if (json.has("position") && !json.get("position").isJsonNull()) {
                validateCoordinates(json.getAsJsonObject("position"), "x", "y", "z");
            } else if ("poi".equals(type)) {
                throw new IllegalArgumentException("A POI requires a position.");
            }
            if (!"poi".equals(type)) {
                int minimum = "line".equals(type) ? 2 : 3;
                if (!json.has(pointsKey) || json.getAsJsonArray(pointsKey).size() < minimum) {
                    throw new IllegalArgumentException("Add at least " + minimum + " points.");
                }
                for (JsonElement point : json.getAsJsonArray(pointsKey)) {
                    if ("line".equals(type)) validateCoordinates(point.getAsJsonObject(), "x", "y", "z");
                    else validateCoordinates(point.getAsJsonObject(), "x", "z");
                }
            }
            if ("shape".equals(type)) validateCoordinates(json, "shapeY");
            if ("extrude".equals(type)) validateCoordinates(json, "shapeMinY", "shapeMaxY");
        }
        Marker marker = MarkerGson.INSTANCE.fromJson(json, Marker.class);
        if (marker == null) throw new IllegalArgumentException("Invalid marker.");
        if (!json.has("position") || !json.get("position").isJsonObject()) {
            if (marker instanceof ShapeMarker shape) shape.centerPosition();
            if (marker instanceof ExtrudeMarker extrude) extrude.centerPosition();
            if (marker instanceof LineMarker line) line.centerPosition();
        }
        if (marker instanceof ExtrudeMarker extrude && extrude.getShapeMinY() > extrude.getShapeMaxY()) {
            throw new IllegalArgumentException("The upper height must be at least the lower height.");
        }
        return marker;
    }

    private static void validateCoordinates(JsonObject point, String... axes) {
        for (String axis : axes) {
            JsonElement value = point.get(axis);
            if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()
                    || !Double.isFinite(value.getAsDouble())) {
                throw new IllegalArgumentException("Coordinate " + axis + " must be a finite number.");
            }
        }
    }

    private static String escapeHtml(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&#39;");
    }

    private static JsonObject editorSet(JsonObject sets, String id, String label) {
        if (!sets.has(id)) {
            JsonObject entry = new JsonObject();
            entry.addProperty("label", label);
            entry.add("markers", new JsonObject());
            sets.add(id, entry);
        }
        return sets.getAsJsonObject(id);
    }

    private static JsonObject result(String mapId, String markerId, MapState state, Claim claim) {
        MarkerSet set = state.sets().get(claim.setId());
        JsonObject result = new JsonObject();
        result.addProperty("mapId", mapId);
        result.addProperty("setId", claim.setId());
        result.addProperty("markerId", markerId);
        result.add("marker", claimJson(set.getMarkers().get(markerId), claim));
        return result;
    }

    private static JsonObject claimJson(Marker marker, Claim claim) {
        JsonObject json = markerJson(marker);
        JsonObject details = new JsonObject();
        details.addProperty("revision", claim.revision());
        details.addProperty("username", claim.username());
        details.addProperty("created", claim.created());
        details.addProperty("color", claim.color());
        details.addProperty("playerOwned", claim.owner() != null);
        json.add("claim", details);
        return json;
    }

    private static JsonObject markerJson(Marker marker) {
        return MarkerGson.INSTANCE.toJsonTree(marker, Marker.class).getAsJsonObject();
    }

    private static Marker cloneMarker(Marker marker) {
        return MarkerGson.INSTANCE.fromJson(markerJson(marker), Marker.class);
    }

    private static MarkerSet cloneSet(MarkerSet set) {
        return MarkerGson.INSTANCE.fromJson(MarkerGson.INSTANCE.toJsonTree(set, MarkerSet.class), MarkerSet.class);
    }

    private MapState loadState(String mapId) throws IOException {
        MapState cached = cachedMaps.get(mapId);
        if (cached != null) return cached;
        Path file = markersDir.resolve(mapId + ".json");
        MapState state = new MapState(new LinkedHashMap<>(), new LinkedHashMap<>());
        if (Files.exists(file)) {
            try {
                JsonObject root = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
                if (root.has("format") && root.get("format").isJsonPrimitive()) {
                    if (root.get("format").getAsInt() != 1) throw new IllegalArgumentException("Unknown marker file format.");
                    state.sets().putAll(MarkerGson.INSTANCE.fromJson(root.get("sets"), MARKER_SET_MAP_TYPE));
                    state.claims().putAll(GSON.fromJson(root.get("claims"), CLAIM_MAP_TYPE));
                    for (var entry : state.claims().entrySet()) {
                        Claim claim = entry.getValue();
                        MarkerSet set = state.sets().get(claim.setId());
                        if (!claim.deleted() && set != null && set.getMarkers().get(entry.getKey()) instanceof DetailMarker marker) {
                            marker.setDetail(claimDetail(claim));
                        }
                    }
                } else {
                    state.sets().putAll(MarkerGson.INSTANCE.fromJson(root, MARKER_SET_MAP_TYPE));
                }
            } catch (RuntimeException e) {
                throw new IOException("Cannot read marker state for " + mapId, e);
            }
        }
        cachedMaps.put(mapId, state);
        return state;
    }

    private void persist(String mapId, MapState state) throws IOException {
        JsonObject root = new JsonObject();
        root.addProperty("format", 1);
        root.add("sets", MarkerGson.INSTANCE.toJsonTree(state.sets(), MARKER_SET_MAP_TYPE));
        root.add("claims", GSON.toJsonTree(state.claims(), CLAIM_MAP_TYPE));
        writeAtomically(markersDir.resolve(mapId + ".json"), root.toString());
        cachedMaps.put(mapId, state);
    }

    static void writeAtomically(Path file, String json) throws IOException {
        Files.createDirectories(file.getParent());
        Path temporary = Files.createTempFile(file.getParent(), "bm-markers-", ".tmp");
        try {
            Files.writeString(temporary, json, StandardCharsets.UTF_8);
            Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    private void publishAndBroadcast(BlueMapAPI api, BlueMapMap map, MapState state) {
        publish(map, state);
        saveAndBroadcast(api, map.getId());
    }

    private boolean publish(BlueMapMap map, MapState state) {
        boolean changed = false;
        Map<String, MarkerSet> liveSets = map.getMarkerSets();
        for (var entry : liveSets.entrySet()) {
            for (String markerId : new ArrayList<>(entry.getValue().getMarkers().keySet())) {
                Claim claim = state.claims().get(markerId);
                if (claim != null && (claim.deleted() || !claim.setId().equals(entry.getKey()))) {
                    entry.getValue().getMarkers().remove(markerId);
                    changed = true;
                }
            }
        }
        for (var entry : state.sets().entrySet()) {
            String setId = entry.getKey();
            MarkerSet stored = entry.getValue();
            MarkerSet live = liveSets.get(setId);
            if (live == null) {
                liveSets.put(setId, cloneSet(stored));
                changed = true;
                continue;
            }
            for (var marker : stored.getMarkers().entrySet()) {
                Marker existing = live.getMarkers().get(marker.getKey());
                if (existing == null || (state.claims().containsKey(marker.getKey()) && !marker.getValue().equals(existing))) {
                    live.getMarkers().put(marker.getKey(), cloneMarker(marker.getValue()));
                    changed = true;
                }
            }
            if ((live.getLabel() == null || live.getLabel().equals(setId)) && !Objects.equals(stored.getLabel(), live.getLabel())) {
                live.setLabel(stored.getLabel());
                changed = true;
            }
        }
        return changed;
    }

    private record MapState(Map<String, MarkerSet> sets, Map<String, Claim> claims) {
        MapState copy() {
            return new MapState(new LinkedHashMap<>(sets), new LinkedHashMap<>(claims));
        }
    }

    private record Claim(String setId, UUID owner, String username, long revision, String created, String name,
                         String color, UUID requestId, boolean deleted) {
        Claim asDeleted() {
            return new Claim(setId, owner, username, revision + 1, created, name, color, requestId, true);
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

}
