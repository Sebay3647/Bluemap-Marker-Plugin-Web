package cc.sebay.bmwebmarkers;

import de.bluecolored.bluemap.api.BlueMapAPI;
import de.bluecolored.bluemap.api.BlueMapMap;
import de.bluecolored.bluemap.api.markers.Marker;
import de.bluecolored.bluemap.api.markers.MarkerSet;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.jetbrains.annotations.NotNull;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

public class BMWebMarkersCommand implements CommandExecutor, TabCompleter {

    private final BlueMapWebMarkersPlugin plugin;

    public BMWebMarkersCommand(BlueMapWebMarkersPlugin plugin) {
        this.plugin = plugin;
    }

    @Override
    public boolean onCommand(@NotNull CommandSender sender, @NotNull Command command, @NotNull String label, @NotNull String[] args) {
        String sub = args.length > 0 ? args[0].toLowerCase() : "status";

        if ("token".equals(sub)) {
            if (args.length == 1) {
                String currentToken = plugin.getAdminToken();
                sender.sendMessage(Component.text("=== BlueMapWebMarkers Admin Access ===", NamedTextColor.AQUA));
                sender.sendMessage(Component.text("Admin Subpath: ", NamedTextColor.GRAY)
                        .append(Component.text("/admin (e.g. https://map.sebay.cc/admin)", NamedTextColor.GREEN)));
                sender.sendMessage(Component.text("Current Token: ", NamedTextColor.GRAY)
                        .append(Component.text(currentToken, NamedTextColor.YELLOW)));
                sender.sendMessage(Component.text("To change token: /" + label + " token <new-token|regen>", NamedTextColor.GOLD));
                return true;
            }
            String arg1 = args[1].trim();
            String newToken = "regen".equalsIgnoreCase(arg1) ? plugin.generateRandomToken() : arg1;
            plugin.setAdminToken(newToken);
            sender.sendMessage(Component.text("[BMWebMarkers] Admin token updated to: ", NamedTextColor.GREEN)
                    .append(Component.text(newToken, NamedTextColor.YELLOW)));
            return true;
        }

        Optional<BlueMapAPI> optApi = BlueMapAPI.getInstance();
        if (optApi.isEmpty()) {
            sender.sendMessage(Component.text("[BMWebMarkers] BlueMap API is not currently active.", NamedTextColor.RED));
            return true;
        }
        BlueMapAPI api = optApi.get();

        switch (sub) {
            case "reload", "sync" -> {
                plugin.reloadConfig();
                plugin.ensureAdminToken();
                plugin.getStorageManager().reloadConfigValues();
                plugin.getStorageManager().syncWithBlueMap(api);
                plugin.getHttpInjector().attach(api);
                sender.sendMessage(Component.text("[BMWebMarkers] Reloaded config, synced marker sets, and re-attached web assets.", NamedTextColor.GREEN));
            }
            case "list", "status" -> {
                sender.sendMessage(Component.text("=== BlueMapWebMarkers Status ===", NamedTextColor.AQUA));
                sender.sendMessage(Component.text("Admin URL: /admin | Token: " + plugin.getAdminToken(), NamedTextColor.GOLD));
                for (BlueMapMap map : api.getMaps()) {
                    sender.sendMessage(Component.text("Map: " + map.getId() + " (" + map.getName() + ")", NamedTextColor.YELLOW));
                    for (Map.Entry<String, MarkerSet> setEntry : map.getMarkerSets().entrySet()) {
                        MarkerSet set = setEntry.getValue();
                        sender.sendMessage(Component.text("  Set [" + setEntry.getKey() + "] \"" + set.getLabel() + "\": " + set.getMarkers().size() + " markers", NamedTextColor.GRAY));
                        for (Map.Entry<String, Marker> mEntry : set.getMarkers().entrySet()) {
                            Marker m = mEntry.getValue();
                            sender.sendMessage(Component.text("    - [" + mEntry.getKey() + "] " + m.getLabel() + " (" + m.getType() + ")", NamedTextColor.WHITE));
                        }
                    }
                }
            }
            default -> {
                sender.sendMessage(Component.text("Usage: /" + label + " <status|list|token|reload|sync>", NamedTextColor.GOLD));
            }
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(@NotNull CommandSender sender, @NotNull Command command, @NotNull String alias, @NotNull String[] args) {
        if (args.length == 1) {
            return List.of("status", "list", "token", "reload", "sync");
        }
        if (args.length == 2 && "token".equalsIgnoreCase(args[0])) {
            return List.of("regen");
        }
        return new ArrayList<>();
    }
}
