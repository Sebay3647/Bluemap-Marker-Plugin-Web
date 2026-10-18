package cc.sebay.bmwebmarkers;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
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
import java.util.List;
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

    private final BlueMapWebMarkersPlugin plugin;
    private final MarkerStorageManager storageManager;

    public BlueMapHttpInjector(BlueMapWebMarkersPlugin plugin, MarkerStorageManager storageManager) {
        this.plugin = plugin;
        this.storageManager = storageManager;
    }

    public void attach(BlueMapAPI api) {
        try {
            Path webRoot = api.getWebApp().getWebRoot();
            Path assetsDir = webRoot.resolve("assets");
            Files.createDirectories(assetsDir);

            extractAsset("web/bm-marker-editor.js", webRoot.resolve(SCRIPT_REL_PATH));
            extractAsset("web/bm-marker-editor.css", webRoot.resolve(STYLE_REL_PATH));

            // Register via BlueMap WebApp API
            api.getWebApp().registerScript(SCRIPT_REL_PATH);
            api.getWebApp().registerStyle(STYLE_REL_PATH);

            // Also ensure settings.json, index.html, and admin/index.html reference our script & style immediately
            patchSettingsJson(webRoot);
            patchIndexHtml(webRoot);
            writeAdminIndexHtml(webRoot);

            // Register HTTP routes on BlueMap's internal RoutingRequestHandler
            if (api instanceof BlueMapAPIImpl apiImpl) {
                Plugin bmPlugin = apiImpl.plugin();
                if (bmPlugin != null && bmPlugin.getWebRequestHandler() != null) {
                    RoutingRequestHandler routing = bmPlugin.getWebRequestHandler();
                    // Remove any old routes from previous reload of our plugin
                    routing.getRoutes().removeIf(r -> {
                        String p = r.getRoutePattern().pattern();
                        return p.equals(API_ROUTE_PATTERN.pattern()) || p.equals(ADMIN_ROUTE_PATTERN.pattern());
                    });
                    routing.register(ADMIN_ROUTE_PATTERN, "$0", req -> handleAdminPageRequest(api));
                    routing.register(API_ROUTE_PATTERN, "$0", req -> handleHttpRequest(api, req));
                    plugin.getLogger().info("Registered /admin and /api/bm-editor/* endpoints on BlueMap webserver.");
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
            boolean modified = false;

            JsonArray scripts = obj.has("scripts") && obj.get("scripts").isJsonArray()
                    ? obj.getAsJsonArray("scripts")
                    : new JsonArray();
            if (!containsString(scripts, SCRIPT_REL_PATH)) {
                scripts.add(SCRIPT_REL_PATH);
                obj.add("scripts", scripts);
                modified = true;
            }

            JsonArray styles = obj.has("styles") && obj.get("styles").isJsonArray()
                    ? obj.getAsJsonArray("styles")
                    : new JsonArray();
            if (!containsString(styles, STYLE_REL_PATH)) {
                styles.add(STYLE_REL_PATH);
                obj.add("styles", styles);
                modified = true;
            }

            if (modified) {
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
            String html = Files.readString(indexPath, StandardCharsets.UTF_8);
            if (!html.contains("bm-marker-editor.js")) {
                String injection = "\n      <link rel=\"stylesheet\" href=\"./" + STYLE_REL_PATH + "\">\n"
                        + "      <script type=\"module\" src=\"./" + SCRIPT_REL_PATH + "\"></script>\n    </head>";
                html = html.replace("</head>", injection);
                Files.writeString(indexPath, html, StandardCharsets.UTF_8);
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Could not patch index.html: " + e.getMessage());
        }
    }

    private String buildAdminHtml(Path webRoot) throws IOException {
        Path indexPath = webRoot.resolve("index.html");
        String html = Files.readString(indexPath, StandardCharsets.UTF_8);
        String adminHeadInjection = "<head>\n      <base href=\"/\">\n      <script>window.__BM_ADMIN_MODE = true;</script>";
        html = html.replaceFirst("<head>", adminHeadInjection);
        return html;
    }

    private void writeAdminIndexHtml(Path webRoot) {
        try {
            Path adminDir = webRoot.resolve("admin");
            Files.createDirectories(adminDir);
            Files.writeString(adminDir.resolve("index.html"), buildAdminHtml(webRoot), StandardCharsets.UTF_8);
        } catch (Exception e) {
            plugin.getLogger().warning("Could not write admin/index.html: " + e.getMessage());
        }
    }

    private HttpResponse handleAdminPageRequest(BlueMapAPI api) {
        try {
            String html = buildAdminHtml(api.getWebApp().getWebRoot());
            HttpResponse resp = new HttpResponse(HttpStatusCode.OK);
            applyStandardHeaders(resp);
            resp.setHeader("Content-Type", "text/html; charset=UTF-8");
            resp.setBody(html);
            return resp;
        } catch (Exception e) {
            HttpResponse resp = new HttpResponse(HttpStatusCode.INTERNAL_SERVER_ERROR);
            resp.setBody("Failed to load BlueMap admin view: " + e.getMessage());
            return resp;
        }
    }

    private boolean containsString(JsonArray arr, String target) {
        for (JsonElement el : arr) {
            if (el.isJsonPrimitive() && target.equals(el.getAsString())) {
                return true;
            }
        }
        return false;
    }

    private HttpResponse handleHttpRequest(BlueMapAPI api, HttpRequest req) {
        String method = req.getMethod() != null ? req.getMethod().toUpperCase() : "GET";
        String path = req.getPath() != null ? req.getPath() : "";
        if (path.startsWith("/")) {
            path = path.substring(1);
        }

        if ("OPTIONS".equals(method)) {
            HttpResponse resp = new HttpResponse(HttpStatusCode.NO_CONTENT);
            applyStandardHeaders(resp);
            return resp;
        }

        try {
            boolean hasInlinePayload = (req.getQueryParam("payload") != null && !req.getQueryParam("payload").isBlank())
                    || (req.getQueryParam("b64") != null && !req.getQueryParam("b64").isBlank())
                    || req.getHeader("x-bm-payload") != null;

            if (path.equals("api/bm-editor/status") && "GET".equals(method)) {
                return handleStatus(api, req);
            } else if (path.equals("api/bm-editor/verify")) {
                return handleVerifyToken(req);
            } else if (path.equals("api/bm-editor/upsert") || (path.equals("api/bm-editor/markers") && ("POST".equals(method) || hasInlinePayload))) {
                return handleUpsertMarker(api, req);
            } else if (path.equals("api/bm-editor/markers") && "GET".equals(method)) {
                String mapId = req.getQueryParam("map");
                if (mapId == null || mapId.isBlank()) {
                    mapId = plugin.getConfig().getString("default-map", "world");
                }
                String markersJson = storageManager.getMarkersJson(api, mapId);
                return jsonResponse(HttpStatusCode.OK, markersJson);
            } else if (path.equals("api/bm-editor/delete")) {
                return handleDeleteMarker(api, req);
            } else {
                JsonObject err = new JsonObject();
                err.addProperty("ok", false);
                err.addProperty("error", "Unknown endpoint: " + method + " /" + path);
                return jsonResponse(HttpStatusCode.NOT_FOUND, err.toString());
            }
        } catch (IllegalArgumentException e) {
            JsonObject err = new JsonObject();
            err.addProperty("ok", false);
            err.addProperty("error", e.getMessage());
            return jsonResponse(HttpStatusCode.BAD_REQUEST, err.toString());
        } catch (Exception e) {
            plugin.getLogger().warning("API error on /" + path + ": " + e.getMessage());
            JsonObject err = new JsonObject();
            err.addProperty("ok", false);
            err.addProperty("error", "Internal server error: " + e.getMessage());
            return jsonResponse(HttpStatusCode.INTERNAL_SERVER_ERROR, err.toString());
        }
    }

    private String extractPayloadString(HttpRequest req) {
        String b64Param = req.getQueryParam("b64");
        if (b64Param != null && !b64Param.isBlank()) {
            return new String(java.util.Base64.getDecoder().decode(b64Param.trim()), StandardCharsets.UTF_8);
        }
        String queryPayload = req.getQueryParam("payload");
        if (queryPayload != null && !queryPayload.isBlank()) {
            return queryPayload;
        }
        var hdr = req.getHeader("x-bm-payload");
        if (hdr != null && hdr.getValue() != null && !hdr.getValue().isBlank()) {
            return new String(java.util.Base64.getDecoder().decode(hdr.getValue().trim()), StandardCharsets.UTF_8);
        }
        byte[] body = req.getBody();
        if (body != null && body.length > 0) {
            return new String(body, StandardCharsets.UTF_8);
        }
        throw new IllegalArgumentException("Empty request payload.");
    }

    private HttpResponse handleVerifyToken(HttpRequest req) {
        String supplied = req.getQueryParam("token");
        if (supplied == null || supplied.isBlank()) {
            var hdr = req.getHeader("x-bm-token");
            if (hdr != null) supplied = hdr.getValue();
        }
        String configuredToken = plugin.getAdminToken();
        boolean valid = configuredToken.isBlank() || (supplied != null && configuredToken.equals(supplied.trim()));
        JsonObject res = new JsonObject();
        res.addProperty("ok", valid);
        res.addProperty("authenticated", valid);
        if (!valid) {
            res.addProperty("error", "Invalid admin token. Check server console (or run: bmmweb token).");
        }
        return jsonResponse(HttpStatusCode.OK, res.toString());
    }

    private HttpResponse handleStatus(BlueMapAPI api, HttpRequest req) {
        JsonObject res = new JsonObject();
        res.addProperty("ok", true);
        res.addProperty("version", plugin.getPluginMeta().getVersion());
        res.addProperty("defaultMap", plugin.getConfig().getString("default-map", "world"));

        JsonArray mapsArr = new JsonArray();
        for (BlueMapMap map : api.getMaps()) {
            JsonObject mObj = new JsonObject();
            mObj.addProperty("id", map.getId());
            mObj.addProperty("name", map.getName());
            mapsArr.add(mObj);
        }
        res.add("maps", mapsArr);

        JsonObject defaultSets = new JsonObject();
        for (String type : new String[]{"poi", "shape", "extrude", "line"}) {
            JsonObject sObj = new JsonObject();
            sObj.addProperty("id", plugin.getConfig().getString("default-sets." + type + ".id", "poi".equals(type) ? "1" : "2"));
            sObj.addProperty("label", plugin.getConfig().getString("default-sets." + type + ".label", "poi".equals(type) ? "SPAWN" : "Bases"));
            defaultSets.add(type, sObj);
        }
        res.add("defaultSets", defaultSets);

        JsonArray protectedArr = new JsonArray();
        for (String p : plugin.getConfig().getStringList("protected-markers")) {
            protectedArr.add(p);
        }
        res.add("protectedMarkers", protectedArr);

        JsonArray iconsArr = new JsonArray();
        for (String icon : discoverIcons(api.getWebApp().getWebRoot())) {
            iconsArr.add(icon);
        }
        res.add("icons", iconsArr);

        String configuredToken = plugin.getAdminToken();
        boolean tokenRequired = !configuredToken.isBlank();
        res.addProperty("tokenRequired", tokenRequired);

        String suppliedToken = req.getQueryParam("token");
        boolean tokenValid = !tokenRequired || (suppliedToken != null && configuredToken.equals(suppliedToken.trim()));
        res.addProperty("authenticated", tokenValid);

        return jsonResponse(HttpStatusCode.OK, res.toString());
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
        String bodyStr = extractPayloadString(req);
        JsonObject payload = JsonParser.parseString(bodyStr).getAsJsonObject();

        checkToken(payload);

        String mapId = getString(payload, "mapId", plugin.getConfig().getString("default-map", "world"));
        String setId = getString(payload, "setId", "2");
        String setLabel = getString(payload, "setLabel", null);
        Boolean toggleable = payload.has("toggleable") && !payload.get("toggleable").isJsonNull()
                ? payload.get("toggleable").getAsBoolean() : null;
        Boolean defaultHidden = payload.has("defaultHidden") && !payload.get("defaultHidden").isJsonNull()
                ? payload.get("defaultHidden").getAsBoolean() : null;
        Integer sorting = payload.has("setSorting") && !payload.get("setSorting").isJsonNull()
                ? payload.get("setSorting").getAsInt() : null;
        String markerId = getString(payload, "markerId", null);
        boolean allowOverwriteProtected = payload.has("allowOverwriteProtected")
                && payload.get("allowOverwriteProtected").getAsBoolean();

        if (!payload.has("marker") || !payload.get("marker").isJsonObject()) {
            throw new IllegalArgumentException("Missing 'marker' object in request body.");
        }
        JsonObject markerJson = payload.getAsJsonObject("marker");

        MarkerStorageManager.UpsertResult result = storageManager.upsertMarker(
                api, mapId, setId, setLabel, toggleable, defaultHidden, sorting, markerId, markerJson, allowOverwriteProtected
        );

        JsonObject res = new JsonObject();
        res.addProperty("ok", true);
        res.addProperty("mapId", result.mapId());
        res.addProperty("setId", result.setId());
        res.addProperty("setLabel", result.setLabel());
        res.addProperty("markerId", result.markerId());
        res.add("marker", JsonParser.parseString(result.singleMarkerJson()));
        res.add("markers", JsonParser.parseString(result.fullMarkersJson()));

        plugin.getLogger().info(String.format(
                "Saved web marker [map=%s, set=%s (%s), id=%s, type=%s]",
                result.mapId(), result.setId(), result.setLabel(), result.markerId(),
                 getString(markerJson, "type", "unknown")
        ));

        return jsonResponse(HttpStatusCode.OK, res.toString());
    }

    private HttpResponse handleDeleteMarker(BlueMapAPI api, HttpRequest req) throws IOException {
        String bodyStr = extractPayloadString(req);
        JsonObject payload = JsonParser.parseString(bodyStr).getAsJsonObject();

        checkToken(payload);

        String mapId = getString(payload, "mapId", plugin.getConfig().getString("default-map", "world"));
        String setId = getString(payload, "setId", null);
        String markerId = getString(payload, "markerId", null);

        if (setId == null || markerId == null) {
            throw new IllegalArgumentException("Both 'setId' and 'markerId' are required.");
        }

        String updatedMarkersJson = storageManager.deleteMarker(api, mapId, setId, markerId);

        JsonObject res = new JsonObject();
        res.addProperty("ok", true);
        res.addProperty("mapId", mapId);
        res.addProperty("setId", setId);
        res.addProperty("markerId", markerId);
        res.add("markers", JsonParser.parseString(updatedMarkersJson));

        plugin.getLogger().info(String.format("Deleted web marker [map=%s, set=%s, id=%s]", mapId, setId, markerId));

        return jsonResponse(HttpStatusCode.OK, res.toString());
    }

    private void checkToken(JsonObject payload) {
        String configuredToken = plugin.getAdminToken();
        if (configuredToken != null && !configuredToken.isBlank()) {
            String supplied = getString(payload, "token", "").trim();
            if (!configuredToken.equals(supplied)) {
                throw new IllegalArgumentException("Invalid or missing Admin Token! Enter the token shown in the server console (or run: bmmweb token).");
            }
        }
    }

    private String getString(JsonObject obj, String key, String def) {
        if (obj != null && obj.has(key) && !obj.get(key).isJsonNull()) {
            return obj.get(key).getAsString();
        }
        return def;
    }

    private HttpResponse jsonResponse(HttpStatusCode status, String json) {
        HttpResponse resp = new HttpResponse(status);
        applyStandardHeaders(resp);
        resp.setHeader("Content-Type", "application/json; charset=UTF-8");
        resp.setBody(json);
        return resp;
    }

    private void applyStandardHeaders(HttpResponse resp) {
        resp.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        resp.setHeader("Cloudflare-CDN-Cache-Control", "no-store");
        resp.setHeader("CDN-Cache-Control", "no-store");
        resp.setHeader("Surrogate-Control", "no-store");
        resp.setHeader("Access-Control-Allow-Origin", "*");
        resp.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        resp.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-BM-Payload, X-BM-Token");
    }
}
