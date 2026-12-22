package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.*;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.Tooltip;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.network.chat.Component;
import net.minecraft.util.HttpUtil;
import net.minecraft.world.level.GameType;

/**
 * Hostear tu mundo: nombre, modo, trucos y quién puede entrar (todos tus amigos o solo invitados),
 * y a la derecha tus amigos de VOXEL para invitarlos. En un servidor, solo la lista para invitar.
 */
public class HostScreen extends Screen {
    private static final int ROW = 24, TOP = 58;
    private static final GameType[] MODES = {GameType.SURVIVAL, GameType.CREATIVE, GameType.ADVENTURE, GameType.SPECTATOR};
    // lo último que elegiste (para no volver a elegirlo cada vez)
    private static int modeIdx = 0; private static boolean cheats = false, invitedOnly = false; private static String worldName = null;
    private static final Set<String> invited = new HashSet<>();
    private static String invitedFor = "";

    private final Screen parent;
    private final List<JsonObject> friends = new ArrayList<>();
    private String status = "", friendsStatus = "Cargando amigos…";
    private int statusColor = VoxelMenu.MUTED, scroll = 0, ticks = 0, waitTicks = -1;
    private EditBox nameField;

    public HostScreen(Screen parent) { super(Component.literal("Hostear mundo")); this.parent = parent; }

    private IntegratedServer srv() { return minecraft != null && minecraft.isLocalServer() ? minecraft.getSingleplayerServer() : null; }
    private boolean single() { return srv() != null; }
    private boolean open() { return single() && srv().isPublished(); }
    private int W() { return Math.min(580, width - 20); }
    private int L() { return (width - W()) / 2; }
    private int LW() { return single() ? Math.min(230, W() / 2 - 6) : 0; }
    private int RX() { return L() + (single() ? LW() + 12 : 0); }
    private int RW() { return W() - (single() ? LW() + 12 : 0); }
    private int rowsFit() { return Math.max(1, (height - TOP - 44) / ROW); }
    private static String s(JsonObject o, String k) { return VoxelMenu.s(o, k); }
    private static boolean online(JsonObject f) { return f.has("online") && f.get("online").getAsBoolean(); }

    @Override
    protected void init() {
        // las invitaciones marcadas son de este mundo/servidor
        String here = single() ? "single:" + srv().getWorldData().getLevelName() : String.valueOf(minecraft.getCurrentServer() != null ? minecraft.getCurrentServer().ip : "");
        if (!here.equals(invitedFor)) { invited.clear(); invitedFor = here; }
        if (single() && worldName == null) worldName = srv().getWorldData().getLevelName();
        int l = L(), lw = LW();
        if (single()) {
            int y = TOP + 12;
            nameField = new EditBox(font, l, y, lw, 18, Component.literal("Nombre del mundo"));
            nameField.setMaxLength(40); nameField.setValue(worldName); nameField.setResponder(v -> worldName = v);
            addRenderableWidget(nameField);
            y += 26;
            addRenderableWidget(Button.builder(Component.literal("Modo: ").append(MODES[modeIdx].getLongDisplayName()), b -> { modeIdx = (modeIdx + 1) % MODES.length; rebuildWidgets(); })
                    .bounds(l, y, lw, 20).tooltip(Tooltip.create(Component.literal("Modo de juego de tus amigos al entrar"))).build());
            y += 24;
            addRenderableWidget(Button.builder(Component.literal("Trucos (comandos): " + (cheats ? "Sí" : "No")), b -> { cheats = !cheats; rebuildWidgets(); }).bounds(l, y, lw, 20).build());
            y += 24;
            addRenderableWidget(Button.builder(Component.literal("Pueden entrar: " + (invitedOnly ? "Solo invitados" : "Todos mis amigos")), b -> { invitedOnly = !invitedOnly; rebuildWidgets(); })
                    .bounds(l, y, lw, 20).tooltip(Tooltip.create(Component.literal(invitedOnly ? "Solo lo ven y entran los amigos que invites desde aquí" : "Lo ven todos tus amigos de VOXEL en «Mundos de amigos»"))).build());
            y += 30;
            addRenderableWidget(Button.builder(Component.literal(open() ? "Guardar cambios" : "▶ Abrir a mis amigos").withStyle(st -> st.withBold(!open())), b -> host())
                    .bounds(l, y, lw, 24).build());
        }
        // amigos para invitar
        int rx = RX(), rw = RW(), y = TOP + 12;
        boolean canInvite = !single() || open();
        for (int i = scroll; i < Math.min(friends.size(), scroll + rowsFit()); i++) {
            JsonObject f = friends.get(i);
            String name = s(f, "name"); boolean done = invited.contains(name);
            Button b = addRenderableWidget(Button.builder(Component.literal(done ? "✔ Invitado" : "Invitar"), x -> invite(name)).bounds(rx + rw - 76, y + 1, 72, 20).build());
            b.active = canInvite && !done;
            if (!canInvite) b.setTooltip(Tooltip.create(Component.literal("Primero abre tu mundo a tus amigos")));
            y += ROW;
        }
        addRenderableWidget(Button.builder(Component.literal("Listo"), b -> onClose()).bounds(width / 2 - 60, height - 28, 120, 20).build());
        if (friends.isEmpty() && ticks == 0) loadFriends();
        if (status.isEmpty()) status();
    }

    private void status() {
        if (!single()) { ServerData si = minecraft.getCurrentServer(); setStatus("Invita a tus amigos a " + (si != null ? si.name : "este servidor"), VoxelMenu.MUTED); return; }
        JsonObject mine = VoxelMenu.mineRoom;
        if (!open()) setStatus("Tu mundo es solo tuyo por ahora.", VoxelMenu.MUTED);
        else if (mine != null) setStatus("✔ Abierto a tus amigos · " + s(mine, "players") + " jugando · " + ("invited".equals(s(mine, "access")) ? "solo invitados" : "todos tus amigos"), VoxelMenu.GREEN);
        else setStatus("Abierto en esta PC. Esperando al launcher VOXEL…", 0xFFB547);
    }
    private void setStatus(String s, int c) { status = s; statusColor = c; }

    private void loadFriends() {
        if (!Config.get().linked()) { friendsStatus = "Vincula tu cuenta: /voxel vincular"; return; }
        Api.get("/friends").thenAccept(r -> minecraft.execute(() -> {
            friends.clear();
            for (JsonElement e : r.getAsJsonArray("friends")) friends.add(e.getAsJsonObject());
            friends.sort(Comparator.comparing((JsonObject o) -> !online(o)).thenComparing(o -> s(o, "name").toLowerCase()));
            long on = friends.stream().filter(HostScreen::online).count();
            friendsStatus = friends.isEmpty() ? "Aún no tienes amigos en VOXEL." : friends.size() + " amigos · " + on + " en línea";
            if (minecraft.screen == this) rebuildWidgets();
        })).exceptionally(e -> { minecraft.execute(() -> friendsStatus = Api.message(e)); return null; });
    }

    private void host() {
        IntegratedServer srv = srv(); if (srv == null) return;
        GameType gm = MODES[modeIdx]; boolean ch = cheats;
        String name = worldName == null || worldName.isBlank() ? srv.getWorldData().getLevelName() : worldName.trim();
        JsonObject b = new JsonObject(); b.addProperty("access", invitedOnly ? "invited" : "friends"); b.addProperty("name", name);
        setStatus("Guardando…", VoxelMenu.MUTED);
        // primero los ajustes (así el launcher abre la sala con tu nombre y tu privacidad)
        Api.post("/rooms/prefs", b).whenComplete((r, t) -> minecraft.execute(() -> {
            if (!srv.isPublished()) {
                boolean ok = srv.publishServer(gm, ch, HttpUtil.getAvailablePort());
                if (!ok) { setStatus("No se pudo abrir el mundo. Prueba otra vez.", 0xFF8F7A); return; }
            } else {
                srv.setDefaultGameType(gm);
                srv.getPlayerList().setAllowCheatsForAllPlayers(ch);
            }
            setStatus("Abierto en esta PC. Esperando al launcher VOXEL…", 0xFFB547);
            waitTicks = 0; VoxelMenu.refresh();
            if (minecraft.screen == this) rebuildWidgets();
        }));
    }

    private void invite(String name) { invited.add(name); VoxelConnect.invite(name); rebuildWidgets(); }

    @Override
    public void tick() {
        super.tick(); ticks++;
        if (ticks % 300 == 0) loadFriends();
        // tras abrir: espera a que el launcher VOXEL abra la sala (hasta ~20 s)
        if (waitTicks >= 0) {
            waitTicks++;
            if (waitTicks % 40 == 0) VoxelMenu.refresh();
            if (VoxelMenu.mineRoom != null) { waitTicks = -1; status(); }
            else if (waitTicks > 400) { waitTicks = -1; setStatus("⚠ El launcher VOXEL no respondió: ábrelo para que tus amigos puedan entrar.", 0xFF8F7A); }
        } else if (ticks % 100 == 0) { VoxelMenu.refresh(); status(); }
    }
    @Override public boolean mouseScrolled(double mx, double my, double v) { scroll = Math.max(0, Math.min(Math.max(0, friends.size() - rowsFit()), scroll - (int) Math.signum(v))); rebuildWidgets(); return true; }

    @Override
    public void render(GuiGraphics ctx, int mx, int my, float d) {
        renderBackground(ctx);
        super.render(ctx, mx, my, d);
        int l = L(), w = W();
        ctx.drawString(font, Component.literal("◆ VOXEL").withStyle(st -> st.withBold(true)), l, 14, VoxelMenu.GREEN);
        ctx.drawString(font, Component.literal(single() ? "Hostear mundo" : "Invitar amigos").withStyle(st -> st.withBold(true)), l + 56, 14, 0xFFFFFF);
        ctx.drawString(font, Component.literal(font.plainSubstrByWidth(status, w)), l, 30, statusColor);
        if (single()) {
            int lw = LW();
            ctx.fill(l - 4, TOP - 6, l + lw + 4, height - 36, 0x50000000);
            ctx.drawString(font, Component.literal("Nombre del mundo"), l, TOP + 1, VoxelMenu.MUTED);
            if (height - 66 > TOP + 150) VoxelMenu.wrap(ctx, font, Component.literal("Tus amigos entran desde su casa con el launcher VOXEL abierto, sin abrir puertos."), l, height - 66, lw, VoxelMenu.DIM);
        }
        int rx = RX(), rw = RW(), y = TOP + 12;
        ctx.fill(rx - 4, TOP - 6, rx + rw + 4, height - 36, 0x50000000);
        ctx.drawString(font, Component.literal(friendsStatus), rx, TOP + 1, VoxelMenu.MUTED);
        for (int i = scroll; i < Math.min(friends.size(), scroll + rowsFit()); i++) {
            JsonObject f = friends.get(i); boolean on = online(f);
            ctx.fill(rx + 2, y + 8, rx + 8, y + 14, on ? 0xFF8CFF6E : 0xFF4A5650);
            ctx.drawString(font, Component.literal(font.plainSubstrByWidth(s(f, "name"), rw - 100)), rx + 13, y + 2, on ? 0xFFFFFF : 0x9AA39E);
            String sub = on ? (s(f, "status").isEmpty() ? "En línea" : s(f, "status")) : "Desconectado (le llega al conectarse)";
            ctx.drawString(font, Component.literal(font.plainSubstrByWidth(sub, rw - 100)), rx + 13, y + 12, 0x7E8883);
            y += ROW;
        }
    }

    @Override public void onClose() { minecraft.setScreen(parent); }
    @Override public boolean isPauseScreen() { return false; }
}
