package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.Tooltip;
import net.minecraft.client.gui.screens.PauseScreen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.network.chat.Component;
import java.util.ArrayList;
import java.util.List;

/**
 * Menú de VOXEL dentro de Minecraft (pausa y pantalla de inicio): una columna a la derecha con
 * Hostear mundo, Invitar, Social, Mundos de amigos y Ajustes, y abajo a la izquierda tus amigos en línea.
 * Los amigos y los mundos son los mismos del launcher VOXEL (misma cuenta).
 */
final class VoxelMenu {
    static final int GREEN = 0xFF8CFF6E, MUTED = 0xFFA0A8A3, DIM = 0xFF6F7A74;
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
    static void wrap(GuiGraphics ctx, net.minecraft.client.gui.Font tr, net.minecraft.network.chat.FormattedText t, int x, int y, int w, int color) {
        for (net.minecraft.util.FormattedCharSequence line : tr.split(t, w)) { ctx.drawString(tr, line, x, y, color); y += 10; }
    }
    static String s(JsonObject o, String k) { return o != null && o.has(k) && !o.get(k).isJsonNull() ? o.get(k).getAsString() : ""; }

    private static final java.util.Map<net.minecraft.client.gui.screens.Screen, java.util.function.Consumer<GuiGraphics>> OVERLAYS = java.util.Collections.synchronizedMap(new java.util.WeakHashMap<>());
    static void install() {
        net.neoforged.neoforge.common.NeoForge.EVENT_BUS.addListener((net.neoforged.neoforge.client.event.ScreenEvent.Render.Post ev) -> { var o = OVERLAYS.get(ev.getScreen()); if (o != null) o.accept(ev.getGuiGraphics()); });
        net.neoforged.neoforge.common.NeoForge.EVENT_BUS.addListener((net.neoforged.neoforge.client.event.ScreenEvent.Init.Post ev) -> {
            Minecraft client = Minecraft.getInstance(); net.minecraft.client.gui.screens.Screen screen = ev.getScreen(); int w = screen.width, h = screen.height;
            boolean pause = screen instanceof PauseScreen gm && gm.showsPauseMenu();
            boolean title = screen instanceof TitleScreen;
            if (!pause && !title) return;
            if (System.currentTimeMillis() - lastRefresh > 15000) refresh();
            int unread = VoxelConnect.unreadMessages();
            // la columna va a la derecha de los botones del juego; si no cabe, un solo botón arriba
            int bw = Math.min(120, w - (w / 2 + 108) - 6);
            if (bw < 92) {
                ev.addListener(Button.builder(Component.literal("◆ VOXEL" + (unread > 0 ? " · " + unread : "")), b -> client.setScreen(new SocialScreen(screen, null)))
                        .bounds(w - 106, 6, 100, 20).tooltip(Tooltip.create(Component.literal("Amigos, mensajes y mundos (tecla O)"))).build());
                return;
            }
            boolean single = pause && client.isLocalServer() && client.getSingleplayerServer() != null;
            boolean onServer = pause && !single && client.getCurrentServer() != null;
            int x = w - bw - 6, y = pause ? h / 4 + 8 : h / 4 + 48;
            List<Button> bs = new ArrayList<>();
            if (single) {
                boolean open = client.getSingleplayerServer().isPublished();
                bs.add(Button.builder(Component.literal(open ? "✔ Mundo abierto" : "Hostear mundo"), b -> client.setScreen(new HostScreen(screen)))
                        .tooltip(Tooltip.create(Component.literal(open ? "Tu mundo está abierto a tus amigos de VOXEL. Toca para cambiar quién entra o invitar." : "Abre este mundo a tus amigos de VOXEL: entran desde su casa, sin abrir puertos."))).build());
            }
            if (single || onServer)
                bs.add(Button.builder(Component.literal("Invitar amigos"), b -> client.setScreen(new HostScreen(screen)))
                        .tooltip(Tooltip.create(Component.literal(single ? "Elige a quién invitar a tu mundo" : "Invita a tus amigos a este servidor"))).build());
            bs.add(Button.builder(Component.literal("Social" + (unread > 0 ? "  ✉ " + unread : "")), b -> client.setScreen(new SocialScreen(screen, null)))
                    .tooltip(Tooltip.create(Component.literal("Amigos y mensajes (tecla O). Son los mismos del launcher."))).build());
            bs.add(Button.builder(Component.literal((bw < 115 ? "Mundos amigos" : "Mundos de amigos") + (worldsCount > 0 ? " · " + worldsCount : "")), b -> client.setScreen(new WorldsScreen(screen)))
                    .tooltip(Tooltip.create(Component.literal("Mundos que tus amigos abrieron: entra con un clic"))).build());
            bs.add(Button.builder(Component.literal(bw < 115 ? "Ajustes" : "Ajustes de VOXEL"), b -> client.setScreen(new SocialScreen.SettingsScreen(screen))).build());
            for (Button b : bs) { b.setWidth(bw); b.setX(x); b.setY(y); ev.addListener(b); y += 24; }

            int hx = x, hy = (pause ? h / 4 + 8 : h / 4 + 48) - 22;
            OVERLAYS.put(screen, (ctx) -> drawOverlay(client, ctx, hx, hy, w, h, title));
        });
    }

    private static void drawOverlay(Minecraft client, GuiGraphics ctx, int x, int y, int w, int h, boolean title) {
        var tr = client.font;
        ctx.drawString(tr, Component.literal("◆ VOXEL").withStyle(st -> st.withBold(true)), x, y, GREEN);
        if (!Config.get().linked()) { ctx.drawString(tr, Component.literal("Sin vincular"), x + 54, y, DIM); return; }
        JsonObject mine = title ? null : mineRoom;
        String sub = mine != null ? "✔ Abierto · " + s(mine, "players") : online.size() + " en línea";
        ctx.drawString(tr, Component.literal(tr.plainSubstrByWidth(sub, Math.max(20, w - x - 58))), x + 54, y, mine != null ? GREEN : MUTED);

        // abajo a la izquierda: amigos en línea (como en el launcher)
        List<String[]> on = online;
        int max = Math.min(4, on.size()), lines = Math.max(1, max) + 1 + (on.size() > max ? 1 : 0);
        // a la izquierda de los botones del juego; si no cabe, no se dibuja
        int pw = Math.min(150, w / 2 - (title ? 130 : 108) - 8);
        if (pw < 90) return;
        int px = 6, py = h - (title ? 22 : 8) - lines * 11;
        ctx.fill(px - 3, py - 3, px + pw, py + lines * 11, 0x70000000);
        ctx.drawString(tr, Component.literal("● ").withStyle(st -> st.withColor(GREEN & 0xFFFFFF)).append(Component.literal(on.isEmpty() ? "Ningún amigo en línea" : on.size() + " amigo" + (on.size() > 1 ? "s" : "") + " en línea")), px, py, 0xFFFFFFFF);
        for (int i = 0; i < max; i++) {
            String[] f = on.get(i);
            String line = f[0] + (f[1].isEmpty() ? "" : " · " + f[1]);
            ctx.drawString(tr, Component.literal(tr.plainSubstrByWidth(line, pw - 8)), px + 8, py + 11 * (i + 1), i == 0 ? 0xFFE9F0EB : 0xFFC9D3CE);
        }
        if (on.size() > max) ctx.drawString(tr, Component.literal("y " + (on.size() - max) + " más · Social"), px + 8, py + 11 * (max + 1), DIM);
    }
}
