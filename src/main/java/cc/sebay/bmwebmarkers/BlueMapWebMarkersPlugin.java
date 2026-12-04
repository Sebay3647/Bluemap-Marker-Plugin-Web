package cc.sebay.bmwebmarkers;

import de.bluecolored.bluemap.api.BlueMapAPI;
import org.bukkit.Bukkit;
import org.bukkit.command.PluginCommand;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

public class BlueMapWebMarkersPlugin extends JavaPlugin {

    private MarkerStorageManager storageManager;
    private BlueMapHttpInjector httpInjector;
    private ScheduledExecutorService syncScheduler;
    private volatile String adminToken = "";

    private final Consumer<BlueMapAPI> onBlueMapEnable = api -> {
        getLogger().info("BlueMap API enabled — attaching BlueMapWebMarkers web editor & syncing markers...");
        // Run initial sync slightly delayed so BMMarker finishes loading its sets first
        this.syncScheduler.schedule(() -> {
            try {
                storageManager.syncWithBlueMap(api);
                httpInjector.attach(api);
            } catch (Exception e) {
                getLogger().warning("Error during initial BlueMap sync: " + e.getMessage());
            }
        }, 500, TimeUnit.MILLISECONDS);
    };

    private final Consumer<BlueMapAPI> onBlueMapDisable = api -> {
        getLogger().info("BlueMap API disabling — saving web marker states...");
        try {
            storageManager.syncWithBlueMap(api);
        } catch (Exception ignored) {
        }
    };

    @Override
    public void onEnable() {
        saveDefaultConfig();
        ensureAdminToken();

        this.storageManager = new MarkerStorageManager(this);
        this.httpInjector = new BlueMapHttpInjector(this, this.storageManager);
        this.syncScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "BlueMapWebMarkers-Sync");
            t.setDaemon(true);
            return t;
        });

        PluginCommand cmd = getCommand("bmwebmarkers");
        if (cmd != null) {
            BMWebMarkersCommand executor = new BMWebMarkersCommand(this);
            cmd.setExecutor(executor);
            cmd.setTabCompleter(executor);
        }

        BlueMapAPI.onEnable(onBlueMapEnable);
        BlueMapAPI.onDisable(onBlueMapDisable);

        // Periodic lightweight sync so even if /bmarker reload is executed in-game, web markers stay intact
        this.syncScheduler.scheduleWithFixedDelay(() -> {
            BlueMapAPI.getInstance().ifPresent(api -> {
                try {
                    storageManager.syncWithBlueMap(api);
                } catch (Exception ignored) {
                }
            });
        }, 5, 5, TimeUnit.SECONDS);

        getLogger().info("BlueMapWebMarkers v" + getPluginMeta().getVersion() + " enabled.");
        logAdminAccessInfo();
    }

    @Override
    public void onDisable() {
        BlueMapAPI.unregisterListener(onBlueMapEnable);
        BlueMapAPI.unregisterListener(onBlueMapDisable);

        if (this.syncScheduler != null) {
            this.syncScheduler.shutdownNow();
        }
        if (this.httpInjector != null) {
            this.httpInjector.clearSessions();
        }
    }

    public void ensureAdminToken() {
        String token = getConfig().getString("edit-token", "");
        if (token == null || token.isBlank()) {
            token = generateRandomToken();
            getConfig().set("edit-token", token);
            saveConfig();
        }
        adminToken = token.trim();
    }

    public String generateRandomToken() {
        String chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
        java.security.SecureRandom rnd = new java.security.SecureRandom();
        StringBuilder sb = new StringBuilder("bm-");
        for (int i = 0; i < 10; i++) {
            sb.append(chars.charAt(rnd.nextInt(chars.length())));
        }
        return sb.toString();
    }

    public String getAdminToken() {
        return adminToken;
    }

    public void setAdminToken(String newToken) {
        String token = newToken.trim();
        getConfig().set("edit-token", token);
        saveConfig();
        adminToken = token;
        logAdminAccessInfo();
    }

    public void logAdminAccessInfo() {
        String token = getAdminToken();
        getLogger().info("========================================================");
        getLogger().info(" BlueMap Marker Studio — Admin Protection Active");
        getLogger().info(" Admin URL:   /admin  (e.g. https://map.sebay.cc/admin)");
        getLogger().info(" Player URL:  /users");
        getLogger().info(" Admin Token: " + token);
        getLogger().info(" Change token anytime in console: bmmweb token <new-token>");
        getLogger().info("========================================================");
    }

    public MarkerStorageManager getStorageManager() {
        return storageManager;
    }

    public BlueMapHttpInjector getHttpInjector() {
        return httpInjector;
    }
}
