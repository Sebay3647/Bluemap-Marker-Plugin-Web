package cc.sebay.bmwebmarkers;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import de.bluecolored.bluemap.common.web.http.HttpRequest;
import de.bluecolored.bluemap.common.web.http.HttpStatusCode;
import org.bukkit.OfflinePlayer;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Predicate;
import java.util.regex.Pattern;

final class EditorAccess {
    private static final Pattern USERNAME = Pattern.compile("[A-Za-z0-9_]{1,16}");
    private static final Duration SESSION_DURATION = Duration.ofHours(12);
    private static final Identity ADMIN = new Identity(true, null, "Admin", null);

    private final BlueMapWebMarkersPlugin plugin;
    private final Path colorsFile;
    private final SecureRandom random = new SecureRandom();
    private final ConcurrentHashMap<String, Session> sessions = new ConcurrentHashMap<>();
    private JsonObject colors;

    EditorAccess(BlueMapWebMarkersPlugin plugin) {
        this.plugin = plugin;
        this.colorsFile = plugin.getDataFolder().toPath().resolve("player-colors.json");
    }

    boolean verifyAdmin(HttpRequest request) {
        String supplied = header(request, "X-BM-Token");
        String configured = plugin.getAdminToken();
        return supplied != null && !configured.isBlank() && MessageDigest.isEqual(
                configured.getBytes(StandardCharsets.UTF_8), supplied.trim().getBytes(StandardCharsets.UTF_8));
    }

    Identity authenticate(HttpRequest request) {
        if (header(request, "X-BM-Token") != null) {
            if (verifyAdmin(request)) return ADMIN;
            throw unauthorized();
        }

        String key = sessionKey(request);
        Session session = key == null ? null : sessions.get(key);
        if (session == null) throw unauthorized();
        if (!session.expiresAt().isAfter(Instant.now())) {
            sessions.remove(key);
            throw unauthorized();
        }

        Identity identity = session.identity();
        Player player = findWhitelisted(entry -> identity.playerId().equals(entry.getUniqueId()));
        if (player == null) {
            sessions.remove(key);
            throw unauthorized();
        }
        return new Identity(false, player.id(), player.name(), identity.defaultColor());
    }

    Login login(String name) throws IOException {
        String username = name == null ? "" : name.trim();
        if (!USERNAME.matcher(username).matches()) {
            throw new IllegalArgumentException("Enter a valid Minecraft username.");
        }
        Player player = findWhitelisted(entry -> username.equalsIgnoreCase(entry.getName()));
        if (player == null) {
            throw new EditorRequestException(HttpStatusCode.FORBIDDEN, "not_whitelisted",
                    "This Minecraft username is not on the server whitelist.");
        }
        Identity identity = new Identity(false, player.id(), player.name(), colorFor(player.id()));
        Instant now = Instant.now();
        sessions.values().removeIf(session -> !session.expiresAt().isAfter(now));
        byte[] bytes = new byte[32];
        String key;
        do {
            random.nextBytes(bytes);
            key = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        } while (sessions.putIfAbsent(key, new Session(identity, now.plus(SESSION_DURATION))) != null);
        return new Login(key, identity);
    }

    void logout(HttpRequest request) {
        String key = sessionKey(request);
        if (key != null) sessions.remove(key);
    }

    void clearSessions() {
        sessions.clear();
    }

    private Player findWhitelisted(Predicate<OfflinePlayer> matches) {
        CompletableFuture<Player> result = new CompletableFuture<>();
        try {
            plugin.getServer().getGlobalRegionScheduler().execute(plugin, () -> {
                if (result.isDone()) return;
                try {
                    for (OfflinePlayer player : plugin.getServer().getWhitelistedPlayers()) {
                        String name = player.getName();
                        if (name != null && matches.test(player)) {
                            result.complete(new Player(player.getUniqueId(), name));
                            return;
                        }
                    }
                    result.complete(null);
                } catch (RuntimeException e) {
                    result.completeExceptionally(e);
                }
            });
            return result.get(3, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException | IllegalStateException e) {
            plugin.getLogger().warning("Could not check the Minecraft whitelist: " + e);
        } finally {
            result.cancel(false);
        }
        throw new EditorRequestException(HttpStatusCode.SERVICE_UNAVAILABLE, "whitelist_unavailable",
                "The Minecraft whitelist is temporarily unavailable.");
    }

    private synchronized String colorFor(UUID id) throws IOException {
        if (colors == null) {
            colors = Files.exists(colorsFile)
                    ? JsonParser.parseString(Files.readString(colorsFile)).getAsJsonObject()
                    : new JsonObject();
        }
        if (colors.has(id.toString())) return colors.get(id.toString()).getAsString();

        String color;
        do {
            int rgb = java.awt.Color.HSBtoRGB(random.nextFloat(), random.nextFloat(0.55f, 0.9f),
                    random.nextFloat(0.72f, 1f)) & 0xFFFFFF;
            color = String.format(Locale.ROOT, "#%06x", rgb);
        } while (colors.asMap().containsValue(new com.google.gson.JsonPrimitive(color)));

        JsonObject updated = colors.deepCopy();
        updated.addProperty(id.toString(), color);
        MarkerStorageManager.writeAtomically(colorsFile, updated.toString());
        colors = updated;
        return color;
    }

    static String header(HttpRequest request, String name) {
        var value = request.getHeader(name.toLowerCase(Locale.ROOT));
        return value == null ? null : value.getValue();
    }

    private String sessionKey(HttpRequest request) {
        String authorization = header(request, "Authorization");
        return authorization != null && authorization.startsWith("Bearer ") ? authorization.substring(7) : null;
    }

    private static EditorRequestException unauthorized() {
        return new EditorRequestException(HttpStatusCode.UNAUTHORIZED, "authentication_required",
                "Please sign in with an admin token or a whitelisted Minecraft name.");
    }

    record Identity(boolean admin, UUID playerId, String username, String defaultColor) {}
    record Login(String session, Identity identity) {}
    private record Session(Identity identity, Instant expiresAt) {}
    private record Player(UUID id, String name) {}
}
