package dev.voxel.connect;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.client.gui.DrawableHelper;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.client.gui.widget.TextFieldWidget;
import net.minecraft.text.OrderedText;
import net.minecraft.text.Text;
import org.lwjgl.glfw.GLFW;

import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;

/** Menú social de VOXEL (tecla O): amigos a la izquierda, chat privado a la derecha. Los amigos son los mismos del launcher. */
public class SocialScreen extends Screen {
    private static final int ROW = 26, TOP = 64;
    private static final DateTimeFormatter HM = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault());
    private static SocialScreen open;
    private final Screen parent;
    private final List<JsonObject> incoming = new ArrayList<>(), friends = new ArrayList<>();
    private final Map<String, Integer> unread = new HashMap<>();
    private final List<JsonObject> chat = new ArrayList<>();
    private String status = "Cargando…", selected, addText = "", msgText = "";
    private int listScroll = 0, chatScroll = 0, ticks = 0;
    private boolean sending = false;
    private TextFieldWidget addField, msgField;

    public SocialScreen(Screen parent, String selectFriendName) {
        super(Text.literal("VOXEL"));
        this.parent = parent;
        this.wantName = selectFriendName;
    }
    private String wantName;

    static boolean isOpenWith(String friendId) { return open != null && MinecraftClient.getInstance().currentScreen == open && friendId.equals(open.selected); }
    static void refreshIfOpen() { MinecraftClient.getInstance().execute(() -> { if (open != null && MinecraftClient.getInstance().currentScreen == open) open.loadFriends(); }); }

    // ---------- medidas ----------
    private int W() { return Math.min(640, width - 16); }
    private int L() { return (width - W()) / 2; }
    private int LW() { return Math.min(200, W() / 3); }
    private int RX() { return L() + LW() + 8; }
    private int RW() { return W() - LW() - 8; }
    private int listRows() { return Math.max(1, (height - TOP - 40) / ROW); }
    private JsonObject sel() { for (JsonObject f : friends) if (f.get("id").getAsString().equals(selected)) return f; return null; }
    private static boolean online(JsonObject f) { return f.has("online") && f.get("online").getAsBoolean(); }
    private static String s(JsonObject o, String k) { return o.has(k) && !o.get(k).isJsonNull() ? o.get(k).getAsString() : ""; }

    @Override
    protected void init() {
        open = this;
        int l = L(), lw = LW();
        addField = new TextFieldWidget(textRenderer, l, 38, lw - 24, 18, Text.literal("Agregar amigo"));
        addField.setMaxLength(40); addField.setText(addText); addField.setPlaceholder(Text.literal("Código VX-… o nombre"));
        addField.setChangedListener(v -> addText = v);
        addDrawableChild(addField);
        addDrawableChild(ButtonWidget.builder(Text.literal("+"), b -> addFriend()).dimensions(l + lw - 20, 37, 20, 20).build());

        // solicitudes: aceptar / rechazar
        int y = TOP;
        List<JsonObject> rows = rows();
        for (int i = listScroll; i < Math.min(rows.size(), listScroll + listRows()); i++) {
            JsonObject f = rows.get(i);
            if (i < incoming.size()) {
                String name = s(f, "name");
                addDrawableChild(ButtonWidget.builder(Text.literal("✔"), b -> VoxelConnect.respondFriend(name, true)).dimensions(l + lw - 44, y + 2, 20, 20).build());
                addDrawableChild(ButtonWidget.builder(Text.literal("✕"), b -> VoxelConnect.respondFriend(name, false)).dimensions(l + lw - 22, y + 2, 20, 20).build());
            }
            y += ROW;
        }

        // chat
        JsonObject f = sel();
        int rx = RX(), rw = RW();
        if (f != null) {
            msgField = new TextFieldWidget(textRenderer, rx, height - 58, rw - 66, 20, Text.literal("Mensaje"));
            msgField.setMaxLength(500); msgField.setText(msgText); msgField.setPlaceholder(Text.literal("Escribe a " + s(f, "name") + "…"));
            msgField.setChangedListener(v -> msgText = v);
            addDrawableChild(msgField);
            setInitialFocus(msgField);
            addDrawableChild(ButtonWidget.builder(Text.literal("Enviar"), b -> send()).dimensions(rx + rw - 62, height - 58, 62, 20).build());
            if (online(f) && VoxelConnect.inviteAddress() != null) {
                String name = s(f, "name");
                addDrawableChild(ButtonWidget.builder(Text.literal("Invitar"), b -> { VoxelConnect.invite(name); b.active = false; b.setMessage(Text.literal("Enviada")); })
                        .dimensions(rx + rw - 64, TOP - 2, 64, 20).build());
            }
        } else msgField = null;

        // barra de abajo
        int by = height - 28, cx = width / 2, bw = Math.min(124, (W() - 12) / 4);
        boolean single = client != null && client.isInSingleplayer() && client.getServer() != null;
        ButtonWidget host = addDrawableChild(ButtonWidget.builder(Text.literal(single && client.getServer().isRemote() ? "✔ Mundo abierto" : "Abrir mi mundo"), b -> { VoxelConnect.hostWorld(); clearAndInit(); })
                .dimensions(cx - bw * 2 - 6, by, bw, 20).tooltip(net.minecraft.client.gui.tooltip.Tooltip.of(Text.literal("Abre tu mundo a tus amigos de VOXEL (necesita el launcher VOXEL abierto)"))).build());
        host.active = single && !client.getServer().isRemote();
        addDrawableChild(ButtonWidget.builder(Text.literal("Ajustes"), b -> client.setScreen(new SettingsScreen(this))).dimensions(cx - bw - 2, by, bw, 20).build());
        addDrawableChild(ButtonWidget.builder(Text.literal(VoxelConnect.isPremium() ? "✔ Premium" : "Verificar premium"), b -> { VoxelConnect.verifyPremium(true); close(); })
                .dimensions(cx + 2, by, bw, 20).build()).active = !VoxelConnect.isPremium();
        addDrawableChild(ButtonWidget.builder(Text.literal("Cerrar"), b -> close()).dimensions(cx + bw + 6, by, bw, 20).build());

        if (friends.isEmpty() && incoming.isEmpty() && "Cargando…".equals(status)) loadFriends();
    }

    private List<JsonObject> rows() { List<JsonObject> r = new ArrayList<>(incoming); r.addAll(friends); return r; }

    // ---------- datos ----------
    void loadFriends() {
        if (!Config.get().linked()) { status = "Vincula tu cuenta: /voxel vincular"; return; }
        Api.get("/friends").thenCombine(Api.get("/messages/threads"), (r, t) -> new JsonObject[]{r, t}).thenAccept(rt -> client.execute(() -> {
            JsonObject r = rt[0], t = rt[1];
            incoming.clear(); friends.clear(); unread.clear();
            for (JsonElement e : t.getAsJsonArray("threads")) { JsonObject th = e.getAsJsonObject(); unread.put(s(th, "with"), th.get("unread").getAsInt()); }
            for (JsonElement e : r.getAsJsonArray("incoming")) incoming.add(e.getAsJsonObject());
            for (JsonElement e : r.getAsJsonArray("friends")) friends.add(e.getAsJsonObject());
            // primero los que te escribieron, luego en línea, luego el resto
            friends.sort(Comparator.comparing((JsonObject o) -> -unread.getOrDefault(s(o, "id"), 0)).thenComparing(o -> !online(o)).thenComparing(o -> s(o, "name").toLowerCase()));
            long on = friends.stream().filter(SocialScreen::online).count();
            status = friends.size() + " amigos · " + on + " en línea" + (incoming.isEmpty() ? "" : " · " + incoming.size() + " solicitud(es)");
            if (wantName != null) { for (JsonObject f : friends) if (s(f, "name").equalsIgnoreCase(wantName)) { selected = s(f, "id"); chat.clear(); loadChat(); } wantName = null; }
            if (selected == null && !friends.isEmpty()) { selected = s(friends.get(0), "id"); loadChat(); }
            if (client.currentScreen == this) clearAndInit();
        })).exceptionally(e -> { client.execute(() -> { status = Api.message(e); if (client.currentScreen == this) clearAndInit(); }); return null; });
    }
    void loadChat() {
        String id = selected; if (id == null) return;
        Api.get("/messages/with/" + id).thenAccept(r -> client.execute(() -> {
            if (!id.equals(selected)) return;
            int before = chat.size();
            chat.clear();
            for (JsonElement e : r.getAsJsonArray("messages")) chat.add(e.getAsJsonObject());
            if (chat.size() != before) chatScroll = 0;
            unread.put(id, 0);
        })).exceptionally(e -> null);
    }
    private void send() {
        String t = msgText.trim(); JsonObject f = sel();
        if (t.isEmpty() || f == null || sending) return;
        sending = true;
        JsonObject b = new JsonObject(); b.addProperty("to", s(f, "id")); b.addProperty("text", t);
        msgText = ""; if (msgField != null) msgField.setText("");
        Api.post("/messages", b).thenAccept(r -> client.execute(() -> { sending = false; chat.add(r.getAsJsonObject("message")); chatScroll = 0; }))
           .exceptionally(e -> { client.execute(() -> { sending = false; msgText = t; if (msgField != null) msgField.setText(t); status = Api.message(e); }); return null; });
    }
    private void addFriend() { if (addText.isBlank()) return; VoxelConnect.addFriend(addText); addText = ""; addField.setText(""); }

    @Override
    public void tick() {
        super.tick();
        ticks++;
        if (selected != null && ticks % 50 == 0) loadChat();          // ~2,5 s
        if (ticks % 300 == 0) loadFriends();                          // ~15 s
    }

    // ---------- entrada ----------
    @Override
    public boolean keyPressed(int key, int scan, int mods) {
        if ((key == GLFW.GLFW_KEY_ENTER || key == GLFW.GLFW_KEY_KP_ENTER)) {
            if (msgField != null && msgField.isFocused()) { send(); return true; }
            if (addField != null && addField.isFocused()) { addFriend(); return true; }
        }
        return super.keyPressed(key, scan, mods);
    }
    @Override
    public boolean mouseClicked(double mx, double my, int button) {
        if (super.mouseClicked(mx, my, button)) return true;
        int l = L(), lw = LW();
        if (mx >= l && mx < l + lw && my >= TOP) {
            int i = listScroll + (int) ((my - TOP) / ROW);
            List<JsonObject> rows = rows();
            if (i >= incoming.size() && i < rows.size()) {
                String id = s(rows.get(i), "id");
                if (!id.equals(selected)) { selected = id; chat.clear(); msgText = ""; chatScroll = 0; loadChat(); clearAndInit(); }
                return true;
            }
        }
        return false;
    }
    @Override
    public boolean mouseScrolled(double mx, double my, double v) {
        if (mx < RX()) { listScroll = Math.max(0, Math.min(Math.max(0, rows().size() - listRows()), listScroll - (int) Math.signum(v))); clearAndInit(); }
        else chatScroll = Math.max(0, chatScroll + (int) Math.signum(v) * 2);
        return true;
    }

    // ---------- dibujo ----------
    @Override
    public void render(MatrixStack ctx, int mx, int my, float delta) {
        renderBackground(ctx);
        super.render(ctx, mx, my, delta);
        int l = L(), lw = LW(), rx = RX(), rw = RW();
        textRenderer.drawWithShadow(ctx, Text.literal("VOXEL").styled(st -> st.withBold(true)), l, 12, 0x8CFF6E);
        textRenderer.drawWithShadow(ctx, Text.literal(status), l + 40, 12, 0xA0A8A3);
        textRenderer.drawWithShadow(ctx, Text.literal(Config.get().name.isEmpty() ? "" : "Conectado como " + Config.get().name), l, 24, 0x6F7A74);

        // lista de amigos
        DrawableHelper.fill(ctx, l - 2, TOP - 4, l + lw + 2, height - 34, 0x50000000);
        List<JsonObject> rows = rows();
        int y = TOP;
        if (rows.isEmpty() && !status.startsWith("Cargando")) VoxelMenu.wrap(ctx, textRenderer, Text.literal("Aún no tienes amigos. Agrega a alguien con su código de VOXEL."), l + 4, y + 4, lw - 8, 0xA0A8A3);
        for (int i = listScroll; i < Math.min(rows.size(), listScroll + listRows()); i++) {
            JsonObject f = rows.get(i);
            boolean req = i < incoming.size(), on = online(f), isSel = s(f, "id").equals(selected);
            if (isSel) DrawableHelper.fill(ctx, l, y, l + lw, y + ROW - 2, 0x408CFF6E);
            else if (mx >= l && mx < l + lw && my >= y && my < y + ROW - 2) DrawableHelper.fill(ctx, l, y, l + lw, y + ROW - 2, 0x20FFFFFF);
            DrawableHelper.fill(ctx, l + 4, y + 9, l + 10, y + 15, req ? 0xFFFFB547 : on ? 0xFF8CFF6E : 0xFF4A5650);
            int maxName = lw - (req ? 64 : 34);
            textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(s(f, "name"), maxName)), l + 15, y + 3, on || req ? 0xFFFFFF : 0x9AA39E);
            String sub = req ? "Quiere ser tu amigo" : on ? (s(f, "status").isEmpty() ? "En línea" : s(f, "status")) : "Desconectado";
            textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(sub, lw - 22)), l + 15, y + 13, 0x7E8883);
            int u = unread.getOrDefault(s(f, "id"), 0);
            if (u > 0 && !req) { String n = u > 9 ? "9+" : String.valueOf(u); int bw = textRenderer.getWidth(n) + 8; DrawableHelper.fill(ctx, l + lw - bw - 4, y + 5, l + lw - 4, y + 17, 0xFFFF6B5E); textRenderer.draw(ctx, n, l + lw - bw, y + 7, 0xFFFFFF); }
            y += ROW;
        }

        // conversación
        DrawableHelper.fill(ctx, rx - 2, TOP - 4, rx + rw + 2, height - 34, 0x50000000);
        JsonObject f = sel();
        if (f == null) {
            DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, Text.literal("Elige un amigo para escribirle"), rx + rw / 2, height / 2 - 10, 0xA0A8A3);
            DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, Text.literal("Los mensajes también llegan al launcher VOXEL"), rx + rw / 2, height / 2 + 4, 0x6F7A74);
            return;
        }
        textRenderer.drawWithShadow(ctx, Text.literal(s(f, "name")).styled(st -> st.withBold(true)), rx + 4, TOP + 1, 0xFFFFFF);
        textRenderer.drawWithShadow(ctx, Text.literal(online(f) ? (s(f, "status").isEmpty() ? "En línea" : s(f, "status")) : "Desconectado"), rx + 4, TOP + 11, online(f) ? 0x8CFF6E : 0x7E8883);
        int top = TOP + 26, bottom = height - 64;
        // líneas de abajo hacia arriba
        List<Object[]> lines = new ArrayList<>();
        String me = Config.get().name;
        for (JsonObject m : chat) {
            boolean mine = !s(m, "from").equals(selected);
            String hdr = (mine ? (me.isEmpty() ? "Tú" : me) : s(f, "name")) + "  " + HM.format(Instant.ofEpochMilli(m.get("at").getAsLong()));
            lines.add(new Object[]{Text.literal(hdr).asOrderedText(), mine ? 0x8CFF6E : 0x6EC8FF});
            for (OrderedText t : textRenderer.wrapLines(Text.literal(s(m, "text")), rw - 12)) lines.add(new Object[]{t, 0xE9F0EB});
            lines.add(null);
        }
        int lh = 10, maxLines = (bottom - top) / lh;
        int end = Math.max(0, lines.size() - chatScroll), start = Math.max(0, end - maxLines);
        chatScroll = Math.max(0, Math.min(chatScroll, Math.max(0, lines.size() - maxLines)));
        int yy = bottom - (end - start) * lh;
        for (int i = start; i < end; i++) { Object[] ln = lines.get(i); if (ln != null) textRenderer.draw(ctx, (OrderedText) ln[0], rx + 6, yy, (Integer) ln[1]); yy += lh; }
        if (chat.isEmpty()) DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, Text.literal("Sin mensajes todavía. ¡Saluda!"), rx + rw / 2, (top + bottom) / 2, 0x7E8883);
    }

    @Override public void close() { open = null; client.setScreen(parent); }
    @Override public boolean shouldPause() { return false; }

    /** Ajustes de VOXEL Connect: avisos y estado. */
    static class SettingsScreen extends Screen {
        private final Screen parent;
        SettingsScreen(Screen parent) { super(Text.literal("Ajustes de VOXEL")); this.parent = parent; }
        @Override protected void init() {
            Config c = Config.get(); int cx = width / 2, y = 50;
            Object[][] opts = {
                {"Avisos de mensajes", c.notifyMessages, (Runnable) () -> c.notifyMessages = !c.notifyMessages},
                {"Avisar cuando un amigo se conecta", c.notifyOnline, (Runnable) () -> c.notifyOnline = !c.notifyOnline},
                {"Avisos de invitaciones", c.notifyInvites, (Runnable) () -> c.notifyInvites = !c.notifyInvites},
                {"Mostrar a mis amigos qué juego", c.showStatus, (Runnable) () -> c.showStatus = !c.showStatus}};
            for (Object[] o : opts) {
                Runnable r = (Runnable) o[2];
                addDrawableChild(ButtonWidget.builder(Text.literal(o[0] + ": " + ((Boolean) o[1] ? "Sí" : "No")), b -> { r.run(); Config.save(); clearAndInit(); }).dimensions(cx - 130, y, 260, 20).build());
                y += 24;
            }
            addDrawableChild(ButtonWidget.builder(Text.literal(c.linked() ? "Desvincular esta PC" : "Vincular cuenta"), b -> { client.setScreen(null); client.player.networkHandler.sendChatCommand(c.linked() ? "voxel desvincular" : "voxel vincular"); })
                    .dimensions(cx - 130, y + 10, 260, 20).build()).active = client.player != null;
            addDrawableChild(ButtonWidget.builder(Text.literal("Listo"), b -> close()).dimensions(cx - 60, height - 30, 120, 20).build());
        }
        @Override public void render(MatrixStack ctx, int mx, int my, float d) { renderBackground(ctx); super.render(ctx, mx, my, d); DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, title, width / 2, 20, 0x8CFF6E); }
        @Override public void close() { client.setScreen(parent); }
    }
}
