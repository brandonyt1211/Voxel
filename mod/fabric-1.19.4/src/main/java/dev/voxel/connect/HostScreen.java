package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.client.gui.DrawableHelper;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.tooltip.Tooltip;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.client.gui.widget.TextFieldWidget;
import net.minecraft.client.network.ServerInfo;
import net.minecraft.server.integrated.IntegratedServer;
import net.minecraft.text.Text;
import net.minecraft.client.util.NetworkUtils;
import net.minecraft.world.GameMode;

import java.util.*;

/**
 * Hostear tu mundo: nombre, modo, trucos y quién puede entrar (todos tus amigos o solo invitados),
 * y a la derecha tus amigos de VOXEL para invitarlos. En un servidor, solo la lista para invitar.
 */
public class HostScreen extends Screen {
    private static final int ROW = 24, TOP = 58;
    private static final GameMode[] MODES = {GameMode.SURVIVAL, GameMode.CREATIVE, GameMode.ADVENTURE, GameMode.SPECTATOR};
    // lo último que elegiste (para no volver a elegirlo cada vez)
    private static int modeIdx = 0; private static boolean cheats = false, invitedOnly = false; private static String worldName = null;
    private static final Set<String> invited = new HashSet<>();
    private static String invitedFor = "";

    private final Screen parent;
    private final List<JsonObject> friends = new ArrayList<>();
    private String status = "", friendsStatus = "Cargando amigos…";
    private int statusColor = VoxelMenu.MUTED, scroll = 0, ticks = 0, waitTicks = -1;
    private TextFieldWidget nameField;

    public HostScreen(Screen parent) { super(Text.literal("Hostear mundo")); this.parent = parent; }

    private IntegratedServer srv() { return client != null && client.isInSingleplayer() ? client.getServer() : null; }
    private boolean single() { return srv() != null; }
    private boolean open() { return single() && srv().isRemote(); }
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
        String here = single() ? "single:" + srv().getSaveProperties().getLevelName() : String.valueOf(client.getCurrentServerEntry() != null ? client.getCurrentServerEntry().address : "");
        if (!here.equals(invitedFor)) { invited.clear(); invitedFor = here; }
        if (single() && worldName == null) worldName = srv().getSaveProperties().getLevelName();
        int l = L(), lw = LW();
        if (single()) {
            int y = TOP + 12;
            nameField = new TextFieldWidget(textRenderer, l, y, lw, 18, Text.literal("Nombre del mundo"));
            nameField.setMaxLength(40); nameField.setText(worldName); nameField.setChangedListener(v -> worldName = v);
            addDrawableChild(nameField);
            y += 26;
            addDrawableChild(ButtonWidget.builder(Text.literal("Modo: ").append(MODES[modeIdx].getTranslatableName()), b -> { modeIdx = (modeIdx + 1) % MODES.length; clearAndInit(); })
                    .dimensions(l, y, lw, 20).tooltip(Tooltip.of(Text.literal("Modo de juego de tus amigos al entrar"))).build());
            y += 24;
            addDrawableChild(ButtonWidget.builder(Text.literal("Trucos (comandos): " + (cheats ? "Sí" : "No")), b -> { cheats = !cheats; clearAndInit(); }).dimensions(l, y, lw, 20).build());
            y += 24;
            addDrawableChild(ButtonWidget.builder(Text.literal("Pueden entrar: " + (invitedOnly ? "Solo invitados" : "Todos mis amigos")), b -> { invitedOnly = !invitedOnly; clearAndInit(); })
                    .dimensions(l, y, lw, 20).tooltip(Tooltip.of(Text.literal(invitedOnly ? "Solo lo ven y entran los amigos que invites desde aquí" : "Lo ven todos tus amigos de VOXEL en «Mundos de amigos»"))).build());
            y += 30;
            addDrawableChild(ButtonWidget.builder(Text.literal(open() ? "Guardar cambios" : "▶ Abrir a mis amigos").styled(st -> st.withBold(!open())), b -> host())
                    .dimensions(l, y, lw, 24).build());
        }
        // amigos para invitar
        int rx = RX(), rw = RW(), y = TOP + 12;
        boolean canInvite = !single() || open();
        for (int i = scroll; i < Math.min(friends.size(), scroll + rowsFit()); i++) {
            JsonObject f = friends.get(i);
            String name = s(f, "name"); boolean done = invited.contains(name);
            ButtonWidget b = addDrawableChild(ButtonWidget.builder(Text.literal(done ? "✔ Invitado" : "Invitar"), x -> invite(name)).dimensions(rx + rw - 76, y + 1, 72, 20).build());
            b.active = canInvite && !done;
            if (!canInvite) b.setTooltip(Tooltip.of(Text.literal("Primero abre tu mundo a tus amigos")));
            y += ROW;
        }
        addDrawableChild(ButtonWidget.builder(Text.literal("Listo"), b -> close()).dimensions(width / 2 - 60, height - 28, 120, 20).build());
        if (friends.isEmpty() && ticks == 0) loadFriends();
        if (status.isEmpty()) status();
    }

    private void status() {
        if (!single()) { ServerInfo si = client.getCurrentServerEntry(); setStatus("Invita a tus amigos a " + (si != null ? si.name : "este servidor"), VoxelMenu.MUTED); return; }
        JsonObject mine = VoxelMenu.mineRoom;
        if (!open()) setStatus("Tu mundo es solo tuyo por ahora.", VoxelMenu.MUTED);
        else if (mine != null) setStatus("✔ Abierto a tus amigos · " + s(mine, "players") + " jugando · " + ("invited".equals(s(mine, "access")) ? "solo invitados" : "todos tus amigos"), VoxelMenu.GREEN);
        else setStatus("Abierto en esta PC. Esperando al launcher VOXEL…", 0xFFB547);
    }
    private void setStatus(String s, int c) { status = s; statusColor = c; }

    private void loadFriends() {
        if (!Config.get().linked()) { friendsStatus = "Vincula tu cuenta: /voxel vincular"; return; }
        Api.get("/friends").thenAccept(r -> client.execute(() -> {
            friends.clear();
            for (JsonElement e : r.getAsJsonArray("friends")) friends.add(e.getAsJsonObject());
            friends.sort(Comparator.comparing((JsonObject o) -> !online(o)).thenComparing(o -> s(o, "name").toLowerCase()));
            long on = friends.stream().filter(HostScreen::online).count();
            friendsStatus = friends.isEmpty() ? "Aún no tienes amigos en VOXEL." : friends.size() + " amigos · " + on + " en línea";
            if (client.currentScreen == this) clearAndInit();
        })).exceptionally(e -> { client.execute(() -> friendsStatus = Api.message(e)); return null; });
    }

    private void host() {
        IntegratedServer srv = srv(); if (srv == null) return;
        GameMode gm = MODES[modeIdx]; boolean ch = cheats;
        String name = worldName == null || worldName.isBlank() ? srv.getSaveProperties().getLevelName() : worldName.trim();
        JsonObject b = new JsonObject(); b.addProperty("access", invitedOnly ? "invited" : "friends"); b.addProperty("name", name);
        setStatus("Guardando…", VoxelMenu.MUTED);
        // primero los ajustes (así el launcher abre la sala con tu nombre y tu privacidad)
        Api.post("/rooms/prefs", b).whenComplete((r, t) -> client.execute(() -> {
            if (!srv.isRemote()) {
                boolean ok = srv.openToLan(gm, ch, NetworkUtils.findLocalPort());
                if (!ok) { setStatus("No se pudo abrir el mundo. Prueba otra vez.", 0xFF8F7A); return; }
            } else {
                srv.setDefaultGameMode(gm);
                srv.getPlayerManager().setCheatsAllowed(ch);
            }
            setStatus("Abierto en esta PC. Esperando al launcher VOXEL…", 0xFFB547);
            waitTicks = 0; VoxelMenu.refresh();
            if (client.currentScreen == this) clearAndInit();
        }));
    }

    private void invite(String name) { invited.add(name); VoxelConnect.invite(name); clearAndInit(); }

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
    @Override public boolean mouseScrolled(double mx, double my, double v) { scroll = Math.max(0, Math.min(Math.max(0, friends.size() - rowsFit()), scroll - (int) Math.signum(v))); clearAndInit(); return true; }

    @Override
    public void render(MatrixStack ctx, int mx, int my, float d) {
        renderBackground(ctx);
        super.render(ctx, mx, my, d);
        int l = L(), w = W();
        textRenderer.drawWithShadow(ctx, Text.literal("◆ VOXEL").styled(st -> st.withBold(true)), l, 14, VoxelMenu.GREEN);
        textRenderer.drawWithShadow(ctx, Text.literal(single() ? "Hostear mundo" : "Invitar amigos").styled(st -> st.withBold(true)), l + 56, 14, 0xFFFFFF);
        textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(status, w)), l, 30, statusColor);
        if (single()) {
            int lw = LW();
            DrawableHelper.fill(ctx, l - 4, TOP - 6, l + lw + 4, height - 36, 0x50000000);
            textRenderer.drawWithShadow(ctx, Text.literal("Nombre del mundo"), l, TOP + 1, VoxelMenu.MUTED);
            if (height - 66 > TOP + 150) VoxelMenu.wrap(ctx, textRenderer, Text.literal("Tus amigos entran desde su casa con el launcher VOXEL abierto, sin abrir puertos."), l, height - 66, lw, VoxelMenu.DIM);
        }
        int rx = RX(), rw = RW(), y = TOP + 12;
        DrawableHelper.fill(ctx, rx - 4, TOP - 6, rx + rw + 4, height - 36, 0x50000000);
        textRenderer.drawWithShadow(ctx, Text.literal(friendsStatus), rx, TOP + 1, VoxelMenu.MUTED);
        for (int i = scroll; i < Math.min(friends.size(), scroll + rowsFit()); i++) {
            JsonObject f = friends.get(i); boolean on = online(f);
            DrawableHelper.fill(ctx, rx + 2, y + 8, rx + 8, y + 14, on ? 0xFF8CFF6E : 0xFF4A5650);
            textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(s(f, "name"), rw - 100)), rx + 13, y + 2, on ? 0xFFFFFF : 0x9AA39E);
            String sub = on ? (s(f, "status").isEmpty() ? "En línea" : s(f, "status")) : "Desconectado (le llega al conectarse)";
            textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(sub, rw - 100)), rx + 13, y + 12, 0x7E8883);
            y += ROW;
        }
    }

    @Override public void close() { client.setScreen(parent); }
    @Override public boolean shouldPause() { return false; }
}
