package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.fabricmc.fabric.api.client.screen.v1.ScreenEvents;
import net.fabricmc.fabric.api.client.screen.v1.Screens;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.client.gui.DrawableHelper;
import net.minecraft.client.gui.screen.GameMenuScreen;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.TitleScreen;
import net.minecraft.client.gui.tooltip.Tooltip;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.text.Text;

import java.util.ArrayList;
import java.util.List;

/**
 * Menú de VOXEL dentro de Minecraft (pausa y pantalla de inicio): una columna a la derecha con
 * Hostear mundo, Invitar, Social, Mundos de amigos y Ajustes, y abajo a la izquierda tus amigos en línea.
 * Los amigos y los mundos son los mismos del launcher VOXEL (misma cuenta).
 */
final class VoxelMenu {
    static final int GREEN = 0x8CFF6E, MUTED = 0xA0A8A3, DIM = 0x6F7A74;
    // datos compartidos (se actualizan cada ~20 s)
    static volatile List<String[]> online = new ArrayList<>();   // [nombre, estado]
    static volatile int friendsCount = 0, worldsCount = 0;
    static volatile JsonObject mineRoom = null;
    static volatile long lastRefresh = 0;

    private VoxelMenu() {}

    static void refresh() {
        if (!Config.get().linked()) return;
        lastRefresh = System.currentTimeMillis();
        Api.get("/friends").thenAccept(r -> {
            List<String[]> on = new ArrayList<>(); int n = 0;
            for (JsonElement e : r.getAsJsonArray("friends")) {
                JsonObject f = e.getAsJsonObject(); n++;
                if (f.has("online") && f.get("online").getAsBoolean()) on.add(new String[]{s(f, "name"), s(f, "status")});
            }
            online = on; friendsCount = n;
        }).exceptionally(t -> null);
        Api.get("/rooms/friends").thenAccept(r -> {
            worldsCount = r.getAsJsonArray("rooms").size();
            mineRoom = r.has("mineRoom") && r.get("mineRoom").isJsonObject() ? r.getAsJsonObject("mineRoom") : null;
        }).exceptionally(t -> null);
    }
    // texto en varias líneas (sin depender de métodos que cambian entre versiones)
    static void wrap(MatrixStack ctx, net.minecraft.client.font.TextRenderer tr, net.minecraft.text.StringVisitable t, int x, int y, int w, int color) {
        for (net.minecraft.text.OrderedText line : tr.wrapLines(t, w)) { tr.drawWithShadow(ctx, line, x, y, color); y += 10; }
    }
    static String s(JsonObject o, String k) { return o != null && o.has(k) && !o.get(k).isJsonNull() ? o.get(k).getAsString() : ""; }

    static void install() {
        ScreenEvents.AFTER_INIT.register((client, screen, w, h) -> {
            boolean pause = screen instanceof GameMenuScreen && !Screens.getButtons(screen).isEmpty();
            boolean title = screen instanceof TitleScreen;
            if (!pause && !title) return;
            if (System.currentTimeMillis() - lastRefresh > 15000) refresh();
            int unread = VoxelConnect.unreadMessages();
            // la columna va a la derecha de los botones del juego; si no cabe, un solo botón arriba
            int bw = Math.min(120, w - (w / 2 + 108) - 6);
            if (bw < 92) {
                Screens.getButtons(screen).add(ButtonWidget.builder(Text.literal("◆ VOXEL" + (unread > 0 ? " · " + unread : "")), b -> client.setScreen(new SocialScreen(screen, null)))
                        .dimensions(w - 106, 6, 100, 20).tooltip(Tooltip.of(Text.literal("Amigos, mensajes y mundos (tecla O)"))).build());
                return;
            }
            boolean single = pause && client.isInSingleplayer() && client.getServer() != null;
            boolean onServer = pause && !single && client.getCurrentServerEntry() != null;
            int x = w - bw - 6, y = pause ? h / 4 + 8 : h / 4 + 48;
            List<ButtonWidget> bs = new ArrayList<>();
            if (single) {
                boolean open = client.getServer().isRemote();
                bs.add(ButtonWidget.builder(Text.literal(open ? "✔ Mundo abierto" : "Hostear mundo"), b -> client.setScreen(new HostScreen(screen)))
                        .tooltip(Tooltip.of(Text.literal(open ? "Tu mundo está abierto a tus amigos de VOXEL. Toca para cambiar quién entra o invitar." : "Abre este mundo a tus amigos de VOXEL: entran desde su casa, sin abrir puertos."))).build());
            }
            if (single || onServer)
                bs.add(ButtonWidget.builder(Text.literal("Invitar amigos"), b -> client.setScreen(new HostScreen(screen)))
                        .tooltip(Tooltip.of(Text.literal(single ? "Elige a quién invitar a tu mundo" : "Invita a tus amigos a este servidor"))).build());
            bs.add(ButtonWidget.builder(Text.literal("Social" + (unread > 0 ? "  ✉ " + unread : "")), b -> client.setScreen(new SocialScreen(screen, null)))
                    .tooltip(Tooltip.of(Text.literal("Amigos y mensajes (tecla O). Son los mismos del launcher."))).build());
            bs.add(ButtonWidget.builder(Text.literal((bw < 115 ? "Mundos amigos" : "Mundos de amigos") + (worldsCount > 0 ? " · " + worldsCount : "")), b -> client.setScreen(new WorldsScreen(screen)))
                    .tooltip(Tooltip.of(Text.literal("Mundos que tus amigos abrieron: entra con un clic"))).build());
            bs.add(ButtonWidget.builder(Text.literal(bw < 115 ? "Ajustes" : "Ajustes de VOXEL"), b -> client.setScreen(new SocialScreen.SettingsScreen(screen))).build());
            for (ButtonWidget b : bs) { b.setWidth(bw); b.setX(x); b.setY(y); Screens.getButtons(screen).add(b); y += 24; }

            int hx = x, hy = (pause ? h / 4 + 8 : h / 4 + 48) - 22;
            ScreenEvents.afterRender(screen).register((scr, ctx, mx, my, d) -> drawOverlay(client, ctx, hx, hy, w, h, title));
        });
    }

    private static void drawOverlay(MinecraftClient client, MatrixStack ctx, int x, int y, int w, int h, boolean title) {
        var tr = client.textRenderer;
        tr.drawWithShadow(ctx, Text.literal("◆ VOXEL").styled(st -> st.withBold(true)), x, y, GREEN);
        if (!Config.get().linked()) { tr.drawWithShadow(ctx, Text.literal("Sin vincular"), x + 54, y, DIM); return; }
        JsonObject mine = title ? null : mineRoom;
        String sub = mine != null ? "✔ Abierto · " + s(mine, "players") : online.size() + " en línea";
        tr.drawWithShadow(ctx, Text.literal(tr.trimToWidth(sub, Math.max(20, w - x - 58))), x + 54, y, mine != null ? GREEN : MUTED);

        // abajo a la izquierda: amigos en línea (como en el launcher)
        List<String[]> on = online;
        int max = Math.min(4, on.size()), lines = Math.max(1, max) + 1 + (on.size() > max ? 1 : 0);
        // a la izquierda de los botones del juego; si no cabe, no se dibuja
        int pw = Math.min(150, w / 2 - (title ? 130 : 108) - 8);
        if (pw < 90) return;
        int px = 6, py = h - (title ? 22 : 8) - lines * 11;
        DrawableHelper.fill(ctx, px - 3, py - 3, px + pw, py + lines * 11, 0x70000000);
        tr.drawWithShadow(ctx, Text.literal("● ").styled(st -> st.withColor(GREEN)).append(Text.literal(on.isEmpty() ? "Ningún amigo en línea" : on.size() + " amigo" + (on.size() > 1 ? "s" : "") + " en línea")), px, py, 0xFFFFFF);
        for (int i = 0; i < max; i++) {
            String[] f = on.get(i);
            String line = f[0] + (f[1].isEmpty() ? "" : " · " + f[1]);
            tr.drawWithShadow(ctx, Text.literal(tr.trimToWidth(line, pw - 8)), px + 8, py + 11 * (i + 1), i == 0 ? 0xE9F0EB : 0xC9D3CE);
        }
        if (on.size() > max) tr.drawWithShadow(ctx, Text.literal("y " + (on.size() - max) + " más · Social"), px + 8, py + 11 * (max + 1), DIM);
    }
}
