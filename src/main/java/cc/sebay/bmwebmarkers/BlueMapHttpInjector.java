package cc.sebay.bmwebmarkers;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.common.api.BlueMapAPIImpl;
import de.bluecolored.bluemap.common.plugin.Plugin;
import de.bluecolored.bluemap.common.web.RoutingRequestHandler;
import de.bluecolored.bluemap.common.web.http.HttpRequest;
import de.bluecolored.bluemap.common.web.http.HttpResponse;
import de.bluecolored.bluemap.common.web.http.HttpStatusCode;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Injects the web editor assets (JS/CSS) into BlueMap's webroot and registers
 * the /api/bm-editor/* HTTP endpoints on BlueMap's integrated web server.
 */
public class BlueMapHttpInjector {

    private static final String SCRIPT_REL_PATH = "assets/bm-marker-editor.js";
    private static final String STYLE_REL_PATH = "assets/bm-marker-editor.css";
    private static final Pattern API_ROUTE_PATTERN = Pattern.compile("^api/bm-editor(?:/.*)?$");
    private static final Pattern ADMIN_ROUTE_PATTERN = Pattern.compile("^admin(?:/.*)?$");
    private static final Pattern USERS_ROUTE_PATTERN = Pattern.compile("^users(?:/.*)?$");
    private static final Pattern POI_ICON_PATTERN = Pattern.compile("^api/bm-editor/poi-icon/([0-9a-f]{6})\\.svg$");

    private final BlueMapWebMarkersPlugin plugin;
    private final MarkerStorageManager storageManager;
    private final EditorAccess access;

    public BlueMapHttpInjector(BlueMapWebMarkersPlugin plugin, MarkerStorageManager storageManager) {
        this.plugin = plugin;
        this.storageManager = storageManager;
        this.access = new EditorAccess(plugin);
    }

    public void attach(BlueMapAPI api) {
        try {
            Path webRoot = api.getWebApp().getWebRoot();
            Path assetsDir = webRoot.resolve("assets");
            Files.createDirectories(assetsDir);

            extractAsset("web/bm-marker-editor.js", webRoot.resolve(SCRIPT_REL_PATH));
            extractAsset("web/bm-marker-editor.css", webRoot.resolve(STYLE_REL_PATH));

            // Register via BlueMap WebApp API
            api.getWebApp().registerScript(assetUrl(SCRIPT_REL_PATH));
            api.getWebApp().registerStyle(assetUrl(STYLE_REL_PATH));

            // Make the same BlueMap viewer available at each editor entry point.
            patchSettingsJson(webRoot);
            patchIndexHtml(webRoot);
            writeEditorIndexHtml(webRoot, "admin");
            writeEditorIndexHtml(webRoot, "users");

            // Register HTTP routes on BlueMap's internal RoutingRequestHandler
            if (api instanceof BlueMapAPIImpl apiImpl) {
                Plugin bmPlugin = apiImpl.plugin();
                if (bmPlugin != null && bmPlugin.getWebRequestHandler() != null) {
                    RoutingRequestHandler routing = bmPlugin.getWebRequestHandler();
                    // Remove any old routes from previous reload of our plugin
                    routing.getRoutes().removeIf(r -> {
                        String p = r.getRoutePattern().pattern();
                        return p.equals(API_ROUTE_PATTERN.pattern()) || p.equals(ADMIN_ROUTE_PATTERN.pattern())
                                || p.equals(USERS_ROUTE_PATTERN.pattern());
                    });
                    routing.register(ADMIN_ROUTE_PATTERN, "$0", req -> handleEditorPageRequest(api, "admin"));
                    routing.register(USERS_ROUTE_PATTERN, "$0", req -> handleEditorPageRequest(api, "users"));
                    routing.register(API_ROUTE_PATTERN, "$0", req -> handleHttpRequest(api, req));
                    plugin.getLogger().info("Registered /admin, /users and /api/bm-editor/* on BlueMap webserver.");
                }
            }
        } catch (Exception e) {
            plugin.getLogger().severe("Failed to attach BlueMapWebMarkers HTTP injector: " + e.getMessage());
        }
    }

    private void extractAsset(String resourcePath, Path targetPath) throws IOException {
        try (InputStream in = plugin.getResource(resourcePath)) {
            if (in != null) {
                Files.copy(in, targetPath, StandardCopyOption.REPLACE_EXISTING);
            }
        }
    }

    private void patchSettingsJson(Path webRoot) {
        Path settingsPath = webRoot.resolve("settings.json");
        if (!Files.exists(settingsPath)) return;
        try {
            String raw = Files.readString(settingsPath, StandardCharsets.UTF_8);
            JsonObject obj = JsonParser.parseString(raw).getAsJsonObject();
            boolean scriptsChanged = updateAssetList(obj, "scripts", SCRIPT_REL_PATH);
            boolean stylesChanged = updateAssetList(obj, "styles", STYLE_REL_PATH);
            if (scriptsChanged || stylesChanged) {
                Files.writeString(settingsPath, obj.toString(), StandardCharsets.UTF_8);
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Could not patch settings.json: " + e.getMessage());
        }
    }

    private void patchIndexHtml(Path webRoot) {
        Path indexPath = webRoot.resolve("index.html");
        if (!Files.exists(indexPath)) return;
        try {
            String original = Files.readString(indexPath, StandardCharsets.UTF_8);
            String html = versionAssetReference(versionAssetReference(original, SCRIPT_REL_PATH), STYLE_REL_PATH);
            StringBuilder injection = new StringBuilder();
            if (!html.contains(assetUrl(STYLE_REL_PATH))) {
                injection.append("\n      <link rel=\"stylesheet\" href=\"./").append(assetUrl(STYLE_REL_PATH)).append("\">");
            }
            if (!html.contains(assetUrl(SCRIPT_REL_PATH))) {
                injection.append("\n      <script type=\"module\" src=\"./").append(assetUrl(SCRIPT_REL_PATH)).append("\"></script>");
            }
            if (!injection.isEmpty()) html = html.replace("</head>", injection + "\n    </head>");
            if (!html.equals(original)) {
                Files.writeString(indexPath, html, StandardCharsets.UTF_8);
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Could not patch index.html: " + e.getMessage());
        }
    }

    void clearSessions() {
        access.clearSessions();
    }

    private String buildEditorHtml(Path webRoot, String mode) throws IOException {
        Path indexPath = webRoot.resolve("index.html");
        String html = Files.readString(indexPath, StandardCharsets.UTF_8);
        return html.replaceFirst("<head>", "<head>\n      <base href=\"/\">\n"
                + "      <script>window.__BM_EDITOR_MODE = '" + mode + "';</script>");
    }

    private void writeEditorIndexHtml(Path webRoot, String mode) {
        try {
            Path directory = webRoot.resolve(mode);
            Files.createDirectories(directory);
            Files.writeString(directory.resolve("index.html"), buildEditorHtml(webRoot, mode), StandardCharsets.UTF_8);
        } catch (Exception e) {
            plugin.getLogger().warning("Could not write " + mode + "/index.html: " + e.getMessage());
        }
    }

    private HttpResponse handleEditorPageRequest(BlueMapAPI api, String mode) {
        try {
            String html = buildEditorHtml(api.getWebApp().getWebRoot(), mode);
            HttpResponse resp = new HttpResponse(HttpStatusCode.OK);
            applyStandardHeaders(resp);
            resp.setHeader("Content-Type", "text/html; charset=UTF-8");
            resp.setBody(html);
            return resp;
        } catch (Exception e) {
            HttpResponse resp = new HttpResponse(HttpStatusCode.INTERNAL_SERVER_ERROR);
            resp.setBody("Failed to load the BlueMap editor.");
            return resp;
        }
    }

    private String assetUrl(String path) {
        return path + "?v=" + plugin.getPluginMeta().getVersion();
    }

    private String versionAssetReference(String html, String path) {
        String pattern = "(?<=[\"'])(?:\\./)?" + Pattern.quote(path) + "(?:\\?[^\"']*)?(?=[\"'])";
        return html.replaceAll(pattern, Matcher.quoteReplacement("./" + assetUrl(path)));
    }

    private boolean updateAssetList(JsonObject settings, String key, String path) {
        JsonArray original = settings.has(key) && settings.get(key).isJsonArray()
                ? settings.getAsJsonArray(key) : new JsonArray();
        JsonArray updated = new JsonArray();
        Pattern sameAsset = Pattern.compile("^(?:\\./)?" + Pattern.quote(path) + "(?:\\?.*)?$");
        for (JsonElement element : original) {
            if (element.isJsonPrimitive() && sameAsset.matcher(element.getAsString()).matches()) continue;
            updated.add(element);
        }
        updated.add(assetUrl(path));
        if (updated.equals(original)) return false;
        settings.add(key, updated);
        return true;
    }

    private HttpResponse handleHttpRequest(BlueMapAPI api, HttpRequest req) {
        if (!plugin.isEnabled()) {
            return error(HttpStatusCode.SERVICE_UNAVAILABLE, "editor_unavailable", "The marker editor is unavailable.");
        }
        String method = req.getMethod();
        String path = req.getPath().replaceFirst("^/", "");
        try {
            if ("GET".equals(method)) {
                if (path.equals("api/bm-editor/status")) return handleStatus(api);
                if (path.equals("api/bm-editor/session")) return success(identity(access.authenticate(req)));
                var pin = POI_ICON_PATTERN.matcher(path);
                if (pin.matches()) return handlePoiIcon(pin.group(1));
                if (path.equals("api/bm-editor/claims")) {
                    EditorAccess.Identity actor = access.authenticate(req);
                    String mapId = requestMap(req);
                    JsonObject result = new JsonObject();
                    result.addProperty("mapId", mapId);
                    result.add("sets", storageManager.listMarkers(api, actor, mapId));
                    return success(result);
                }
                if (path.equals("api/bm-editor/markers")) {
                    requireAdmin(access.authenticate(req));
                    return jsonResponse(HttpStatusCode.OK, storageManager.exportMarkers(api, requestMap(req)));
                }
            } else if ("POST".equals(method)) {
                switch (path) {
                    case "api/bm-editor/verify":
                        if (!access.verifyAdmin(req)) {
                            return error(HttpStatusCode.UNAUTHORIZED, "invalid_token", "Invalid admin token.");
                        }
                        return success(identity(access.authenticate(req)));
                    case "api/bm-editor/login":
                        EditorAccess.Login login = access.login(requiredString(readPayload(req), "username"));
                        JsonObject session = identity(login.identity());
                        session.addProperty("session", login.session());
                        return success(session);
                    case "api/bm-editor/logout":
                        access.logout(req);
                        return success(new JsonObject());
                    case "api/bm-editor/upsert":
                        return handleUpsertMarker(api, req);
                    case "api/bm-editor/delete":
                        return handleDeleteMarker(api, req);
                    default:
                        break;
                }
            }
            return error(HttpStatusCode.NOT_FOUND, "unknown_endpoint", "Unknown editor endpoint or HTTP method.");
        } catch (EditorRequestException e) {
            return error(e.status, e.code, e.getMessage());
        } catch (IllegalArgumentException | IllegalStateException | JsonParseException e) {
            return error(HttpStatusCode.BAD_REQUEST, "invalid_request", e.getMessage());
        } catch (Exception e) {
            plugin.getLogger().warning("Editor API error on /" + path + ": " + e);
            return error(HttpStatusCode.INTERNAL_SERVER_ERROR, "internal_error", "Could not read or save marker data.");
        }
    }

    private HttpResponse handleStatus(BlueMapAPI api) {
        JsonObject res = new JsonObject();
        res.addProperty("version", plugin.getPluginMeta().getVersion());
        res.addProperty("defaultMap", defaultMap());

        JsonArray maps = new JsonArray();
        for (BlueMapMap map : api.getMaps()) {
            JsonObject entry = new JsonObject();
            entry.addProperty("id", map.getId());
            entry.addProperty("name", map.getName());
            maps.add(entry);
        }
        res.add("maps", maps);

        JsonObject defaultSets = new JsonObject();
        for (String type : new String[]{"poi", "shape", "extrude", "line"}) {
            boolean poi = "poi".equals(type);
            JsonObject set = new JsonObject();
            set.addProperty("id", plugin.getConfig().getString("default-sets." + type + ".id", poi ? "1" : "2"));
            set.addProperty("label", plugin.getConfig().getString("default-sets." + type + ".label", poi ? "SPAWN" : "Bases"));
            defaultSets.add(type, set);
        }
        res.add("defaultSets", defaultSets);
        JsonArray protectedMarkers = new JsonArray();
        plugin.getConfig().getStringList("protected-markers").forEach(protectedMarkers::add);
        res.add("protectedMarkers", protectedMarkers);
        JsonArray icons = new JsonArray();
        discoverIcons(api.getWebApp().getWebRoot()).forEach(icons::add);
        res.add("icons", icons);
        return success(res);
    }

    private List<String> discoverIcons(Path webRoot) {
        List<String> icons = new ArrayList<>();
        try (Stream<Path> rootFiles = Files.list(webRoot)) {
            rootFiles.filter(Files::isRegularFile).forEach(p -> {
                String name = p.getFileName().toString();
                if (name.endsWith(".png") || name.endsWith(".svg") || name.endsWith(".jpg") || name.endsWith(".webp")) {
                    icons.add(name);
                }
            });
        } catch (IOException ignored) {
        }
        if (!icons.contains("spawn.png")) icons.add(0, "spawn.png");
        if (!icons.contains("assets/poi.svg")) icons.add("assets/poi.svg");
        return icons;
    }

    private HttpResponse handleUpsertMarker(BlueMapAPI api, HttpRequest req) throws IOException {
        EditorAccess.Identity actor = access.authenticate(req);
        JsonObject payload = readPayload(req);
        String mapId = requiredString(payload, "mapId");
        String setId = requiredString(payload, "setId");
        String markerId = optionalString(payload, "markerId");
        String setLabel = optionalString(payload, "setLabel");
        if (!payload.has("marker") || !payload.get("marker").isJsonObject()) {
            throw new IllegalArgumentException("A marker object is required.");
        }
        JsonObject marker = payload.getAsJsonObject("marker");
        requiredString(marker, "type");

        JsonObject result;
        if (isLegacy(payload)) {
            requireAdmin(actor);
            result = storageManager.saveLegacyMarker(api, mapId, setId, requiredString(payload, "markerId"), setLabel, marker);
        } else {
            String requestId = optionalString(payload, "requestId");
            result = storageManager.saveClaim(api, actor, mapId, setId, markerId, revision(payload),
                    requestId == null ? null : UUID.fromString(requestId), marker, optionalString(payload, "color"), setLabel);
        }
        return success(result);
    }

    private HttpResponse handleDeleteMarker(BlueMapAPI api, HttpRequest req) throws IOException {
        EditorAccess.Identity actor = access.authenticate(req);
        JsonObject payload = readPayload(req);
        String mapId = requiredString(payload, "mapId");
        String markerId = requiredString(payload, "markerId");
        if (isLegacy(payload)) {
            requireAdmin(actor);
            storageManager.deleteLegacyMarker(api, mapId, requiredString(payload, "setId"), markerId);
        } else {
            storageManager.deleteClaim(api, actor, mapId, markerId, revision(payload));
        }
        return success(new JsonObject());
    }

    private HttpResponse handlePoiIcon(String color) {
        HttpResponse response = new HttpResponse(HttpStatusCode.OK);
        response.setHeader("Content-Type", "image/svg+xml; charset=UTF-8");
        response.setHeader("Cache-Control", "public, max-age=86400");
        response.setBody("""
                <svg xmlns="http://www.w3.org/2000/svg" width="24" height="28" viewBox="0 0 24 28">
                  <path fill="#%s" stroke="#fff" stroke-width="2"
                    d="M12 1C6 1 1 5 1 11c0 6 6 12 11 16 5-4 11-10 11-16C23 5 18 1 12 1Z"/>
                  <circle cx="12" cy="11" r="3" fill="#fff"/>
                </svg>
                """.formatted(color));
        return response;
    }

    private static void requireAdmin(EditorAccess.Identity actor) {
        if (!actor.admin()) {
            throw new EditorRequestException(HttpStatusCode.FORBIDDEN, "admin_required", "Admin access is required.");
        }
    }

    private static JsonObject identity(EditorAccess.Identity actor) {
        JsonObject info = new JsonObject();
        info.addProperty("role", actor.admin() ? "admin" : "guest");
        info.addProperty("username", actor.username());
        info.addProperty("defaultColor", actor.defaultColor());
        return info;
    }

    private static JsonObject readPayload(HttpRequest req) {
        byte[] body = req.getBody();
        // On BlueMap 5.29 the HTTP header reader can buffer the body before it is read.
        // The studio sends its JSON in a header with an empty POST body on that server.
        if (body == null || body.length == 0) {
            String encoded = EditorAccess.header(req, "X-BM-Payload");
            if (encoded != null) body = Base64.getDecoder().decode(encoded);
        }
        if (body == null || body.length == 0) throw new IllegalArgumentException("A JSON request body is required.");
        JsonElement json = JsonParser.parseString(new String(body, StandardCharsets.UTF_8));
        if (!json.isJsonObject()) throw new IllegalArgumentException("Expected a JSON object.");
        return json.getAsJsonObject();
    }

    private static boolean isLegacy(JsonObject payload) {
        JsonElement legacy = payload.get("legacy");
        return legacy != null && legacy.isJsonPrimitive() && legacy.getAsJsonPrimitive().isBoolean() && legacy.getAsBoolean();
    }

    private static Long revision(JsonObject payload) {
        JsonElement revision = payload.get("revision");
        if (revision == null || revision.isJsonNull()) return null;
        if (!revision.isJsonPrimitive() || !revision.getAsJsonPrimitive().isNumber()) {
            throw new IllegalArgumentException("The revision must be an integer.");
        }
        return Long.parseLong(revision.getAsString());
    }

    private static String optionalString(JsonObject payload, String key) {
        JsonElement value = payload.get(key);
        if (value == null || value.isJsonNull()) return null;
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) {
            throw new IllegalArgumentException("Expected a string for " + key + ".");
        }
        String text = value.getAsString().trim();
        if (text.isEmpty()) throw new IllegalArgumentException("Empty " + key + ".");
        return text;
    }

    private static String requiredString(JsonObject payload, String key) {
        String value = optionalString(payload, key);
        if (value == null) throw new IllegalArgumentException("Missing " + key + ".");
        return value;
    }

    private String defaultMap() {
        return plugin.getConfig().getString("default-map", "world");
    }

    private String requestMap(HttpRequest req) {
        String map = req.getQueryParam("map");
        return map == null || map.isBlank() ? defaultMap() : map;
    }

    private HttpResponse success(JsonObject json) {
        json.addProperty("ok", true);
        return jsonResponse(HttpStatusCode.OK, json);
    }

    private HttpResponse error(HttpStatusCode status, String code, String message) {
        JsonObject error = new JsonObject();
        error.addProperty("ok", false);
        error.addProperty("code", code);
        error.addProperty("error", message);
        return jsonResponse(status, error);
    }

    private HttpResponse jsonResponse(HttpStatusCode status, JsonObject json) {
        HttpResponse resp = new HttpResponse(status);
        applyStandardHeaders(resp);
        resp.setHeader("Content-Type", "application/json; charset=UTF-8");
        resp.setBody(json.toString());
        return resp;
    }

    private void applyStandardHeaders(HttpResponse resp) {
        resp.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        resp.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
        resp.setHeader("CDN-Cache-Control", "no-store");
        resp.setHeader("Surrogate-Control", "no-store");
        resp.setHeader("Referrer-Policy", "no-referrer");
    }
}
