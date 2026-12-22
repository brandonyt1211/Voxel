package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.SharedConstants;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.Component;
import java.util.ArrayList;
import java.util.List;

/** Mundos que tus amigos de VOXEL abrieron (LAN con túnel o servidor del launcher): entra con un clic. */
public class WorldsScreen extends Screen {
    private static final int ROW = 34, TOP = 56;
    private final Screen parent;
    private final List<JsonObject> rooms = new ArrayList<>();
    private String status = "Buscando mundos de tus amigos…", joining = "";
    private boolean statusBad = false;
    private int scroll = 0, ticks = 0;

    public WorldsScreen(Screen parent) { super(Component.literal("Mundos de amigos")); this.parent = parent; }

    private int W() { return Math.min(460, width - 20); }
    private int L() { return (width - W()) / 2; }
    private int rowsFit() { return Math.max(1, (height - TOP - 50) / ROW); }
    private static String s(JsonObject o, String k) { return VoxelMenu.s(o, k); }

    @Override
    protected void init() {
        int l = L(), w = W(), y = TOP;
        String mc = SharedConstants.getCurrentVersion().getName();
        for (int i = scroll; i < Math.min(rooms.size(), scroll + rowsFit()); i++) {
            JsonObject r = rooms.get(i);
            String id = s(r, "id"), name = s(r, "name");
            boolean same = s(r, "version").isEmpty() || s(r, "version").equals(mc);
            Button b = addRenderableWidget(Button.builder(Component.literal(id.equals(joining) ? "Conectando…" : "Unirme"), x -> join(r))
                    .bounds(l + w - 78, y + 7, 72, 20).build());
            b.active = joining.isEmpty();
            if (!same) b.setTooltip(net.minecraft.client.gui.components.Tooltip.create(Component.literal("Ese mundo es de Minecraft " + s(r, "version") + " y tú estás en " + mc + ". Usa un perfil de esa versión en el launcher.")));
            y += ROW;
        }
        addRenderableWidget(Button.builder(Component.literal("Actualizar"), b -> load()).bounds(width / 2 - 124, height - 28, 120, 20).build());
        addRenderableWidget(Button.builder(Component.literal("Listo"), b -> onClose()).bounds(width / 2 + 4, height - 28, 120, 20).build());
        if (rooms.isEmpty() && ticks == 0) load();
    }

    private void load() {
        if (!Config.get().linked()) { status = "Vincula tu cuenta: /voxel vincular"; statusBad = true; return; }
        Api.get("/rooms/friends").thenAccept(r -> minecraft.execute(() -> {
            rooms.clear();
            for (JsonElement e : r.getAsJsonArray("rooms")) rooms.add(e.getAsJsonObject());
            VoxelMenu.worldsCount = rooms.size();
            if (joining.isEmpty()) { status = rooms.isEmpty() ? "Ningún amigo tiene un mundo abierto ahora." : rooms.size() + " mundo" + (rooms.size() > 1 ? "s" : "") + " abierto" + (rooms.size() > 1 ? "s" : ""); statusBad = false; }
            rebuildWidgets();
        })).exceptionally(e -> { minecraft.execute(() -> { status = Api.message(e); statusBad = true; }); return null; });
    }

    private void join(JsonObject r) {
        String id = s(r, "id"), name = s(r, "name");
        joining = id; status = "Pidiéndole al launcher VOXEL que te conecte…"; statusBad = false; rebuildWidgets();
        Api.post("/rooms/" + id + "/join", null).thenAccept(x -> LanJoin.start(name, 40, m -> minecraft.execute(() -> {
            statusBad = m.startsWith("!"); status = statusBad ? m.substring(1) : m;
            if (statusBad) joining = "";
            if (minecraft.screen == this) rebuildWidgets();
        }))).exceptionally(e -> { minecraft.execute(() -> { joining = ""; status = Api.message(e); statusBad = true; rebuildWidgets(); }); return null; });
    }

    @Override public void tick() { super.tick(); if (++ticks % 200 == 0 && joining.isEmpty()) load(); }
    @Override public boolean mouseScrolled(double mx, double my, double v) { scroll = Math.max(0, Math.min(Math.max(0, rooms.size() - rowsFit()), scroll - (int) Math.signum(v))); rebuildWidgets(); return true; }

    @Override
    public void render(GuiGraphics ctx, int mx, int my, float d) {
        renderBackground(ctx);
        super.render(ctx, mx, my, d);
        int l = L(), w = W();
        ctx.drawString(font, Component.literal("◆ VOXEL").withStyle(st -> st.withBold(true)), l, 14, VoxelMenu.GREEN);
        ctx.drawString(font, Component.literal("Mundos de amigos").withStyle(st -> st.withBold(true)), l + 56, 14, 0xFFFFFF);
        ctx.drawString(font, Component.literal(font.plainSubstrByWidth(status, w)), l, 30, statusBad ? 0xFF8F7A : VoxelMenu.MUTED);
        ctx.fill(l - 4, TOP - 6, l + w + 4, height - 36, 0x50000000);
        String mc = SharedConstants.getCurrentVersion().getName();
        int y = TOP;
        if (rooms.isEmpty()) {
            ctx.drawCenteredString(font, Component.literal("Cuando un amigo abra su mundo, aparece aquí."), l + w / 2, TOP + 30, VoxelMenu.MUTED);
            ctx.drawCenteredString(font, Component.literal("Tú también puedes abrir el tuyo: Esc → Hostear mundo."), l + w / 2, TOP + 44, VoxelMenu.DIM);
        }
        for (int i = scroll; i < Math.min(rooms.size(), scroll + rowsFit()); i++) {
            JsonObject r = rooms.get(i);
            if (mx >= l && mx < l + w && my >= y && my < y + ROW - 2) ctx.fill(l, y, l + w, y + ROW - 2, 0x20FFFFFF);
            boolean server = "server".equals(s(r, "kind"));
            ctx.fill(l + 4, y + 6, l + 26, y + 28, server ? 0xFF2D4F7A : 0xFF2E5A2A);
            ctx.drawCenteredString(font, Component.literal(server ? "S" : "M"), l + 15, y + 13, 0xFFFFFF);
            ctx.drawString(font, Component.literal(font.plainSubstrByWidth(s(r, "name"), w - 120)).withStyle(st -> st.withBold(true)), l + 32, y + 6, 0xFFFFFF);
            JsonObject host = r.getAsJsonObject("host");
            String v = s(r, "version"), ld = s(r, "loader");
            String sub = "de " + s(host, "name") + (v.isEmpty() ? "" : " · " + v) + (ld.isEmpty() ? "" : " " + ld) + " · " + s(r, "players") + " jugando" + ("invited".equals(s(r, "access")) ? " · te invitó" : "");
            boolean same = v.isEmpty() || v.equals(mc);
            ctx.drawString(font, Component.literal(font.plainSubstrByWidth(sub, w - 120)), l + 32, y + 18, same ? VoxelMenu.MUTED : 0xFFB547);
            y += ROW;
        }
    }

    @Override public void onClose() { minecraft.setScreen(parent); }
    @Override public boolean isPauseScreen() { return false; }
}
