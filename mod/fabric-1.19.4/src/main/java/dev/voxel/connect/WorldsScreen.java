package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.SharedConstants;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.client.gui.DrawableHelper;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.text.Text;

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

    public WorldsScreen(Screen parent) { super(Text.literal("Mundos de amigos")); this.parent = parent; }

    private int W() { return Math.min(460, width - 20); }
    private int L() { return (width - W()) / 2; }
    private int rowsFit() { return Math.max(1, (height - TOP - 50) / ROW); }
    private static String s(JsonObject o, String k) { return VoxelMenu.s(o, k); }

    @Override
    protected void init() {
        int l = L(), w = W(), y = TOP;
        String mc = SharedConstants.getGameVersion().getName();
        for (int i = scroll; i < Math.min(rooms.size(), scroll + rowsFit()); i++) {
            JsonObject r = rooms.get(i);
            String id = s(r, "id"), name = s(r, "name");
            boolean same = s(r, "version").isEmpty() || s(r, "version").equals(mc);
            ButtonWidget b = addDrawableChild(ButtonWidget.builder(Text.literal(id.equals(joining) ? "Conectando…" : "Unirme"), x -> join(r))
                    .dimensions(l + w - 78, y + 7, 72, 20).build());
            b.active = joining.isEmpty();
            if (!same) b.setTooltip(net.minecraft.client.gui.tooltip.Tooltip.of(Text.literal("Ese mundo es de Minecraft " + s(r, "version") + " y tú estás en " + mc + ". Usa un perfil de esa versión en el launcher.")));
            y += ROW;
        }
        addDrawableChild(ButtonWidget.builder(Text.literal("Actualizar"), b -> load()).dimensions(width / 2 - 124, height - 28, 120, 20).build());
        addDrawableChild(ButtonWidget.builder(Text.literal("Listo"), b -> close()).dimensions(width / 2 + 4, height - 28, 120, 20).build());
        if (rooms.isEmpty() && ticks == 0) load();
    }

    private void load() {
        if (!Config.get().linked()) { status = "Vincula tu cuenta: /voxel vincular"; statusBad = true; return; }
        Api.get("/rooms/friends").thenAccept(r -> client.execute(() -> {
            rooms.clear();
            for (JsonElement e : r.getAsJsonArray("rooms")) rooms.add(e.getAsJsonObject());
            VoxelMenu.worldsCount = rooms.size();
            if (joining.isEmpty()) { status = rooms.isEmpty() ? "Ningún amigo tiene un mundo abierto ahora." : rooms.size() + " mundo" + (rooms.size() > 1 ? "s" : "") + " abierto" + (rooms.size() > 1 ? "s" : ""); statusBad = false; }
            clearAndInit();
        })).exceptionally(e -> { client.execute(() -> { status = Api.message(e); statusBad = true; }); return null; });
    }

    private void join(JsonObject r) {
        String id = s(r, "id"), name = s(r, "name");
        joining = id; status = "Pidiéndole al launcher VOXEL que te conecte…"; statusBad = false; clearAndInit();
        Api.post("/rooms/" + id + "/join", null).thenAccept(x -> LanJoin.start(name, 40, m -> client.execute(() -> {
            statusBad = m.startsWith("!"); status = statusBad ? m.substring(1) : m;
            if (statusBad) joining = "";
            if (client.currentScreen == this) clearAndInit();
        }))).exceptionally(e -> { client.execute(() -> { joining = ""; status = Api.message(e); statusBad = true; clearAndInit(); }); return null; });
    }

    @Override public void tick() { super.tick(); if (++ticks % 200 == 0 && joining.isEmpty()) load(); }
    @Override public boolean mouseScrolled(double mx, double my, double v) { scroll = Math.max(0, Math.min(Math.max(0, rooms.size() - rowsFit()), scroll - (int) Math.signum(v))); clearAndInit(); return true; }

    @Override
    public void render(MatrixStack ctx, int mx, int my, float d) {
        renderBackground(ctx);
        super.render(ctx, mx, my, d);
        int l = L(), w = W();
        textRenderer.drawWithShadow(ctx, Text.literal("◆ VOXEL").styled(st -> st.withBold(true)), l, 14, VoxelMenu.GREEN);
        textRenderer.drawWithShadow(ctx, Text.literal("Mundos de amigos").styled(st -> st.withBold(true)), l + 56, 14, 0xFFFFFF);
        textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(status, w)), l, 30, statusBad ? 0xFF8F7A : VoxelMenu.MUTED);
        DrawableHelper.fill(ctx, l - 4, TOP - 6, l + w + 4, height - 36, 0x50000000);
        String mc = SharedConstants.getGameVersion().getName();
        int y = TOP;
        if (rooms.isEmpty()) {
            DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, Text.literal("Cuando un amigo abra su mundo, aparece aquí."), l + w / 2, TOP + 30, VoxelMenu.MUTED);
            DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, Text.literal("Tú también puedes abrir el tuyo: Esc → Hostear mundo."), l + w / 2, TOP + 44, VoxelMenu.DIM);
        }
        for (int i = scroll; i < Math.min(rooms.size(), scroll + rowsFit()); i++) {
            JsonObject r = rooms.get(i);
            if (mx >= l && mx < l + w && my >= y && my < y + ROW - 2) DrawableHelper.fill(ctx, l, y, l + w, y + ROW - 2, 0x20FFFFFF);
            boolean server = "server".equals(s(r, "kind"));
            DrawableHelper.fill(ctx, l + 4, y + 6, l + 26, y + 28, server ? 0xFF2D4F7A : 0xFF2E5A2A);
            DrawableHelper.drawCenteredTextWithShadow(ctx, textRenderer, Text.literal(server ? "S" : "M"), l + 15, y + 13, 0xFFFFFF);
            textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(s(r, "name"), w - 120)).styled(st -> st.withBold(true)), l + 32, y + 6, 0xFFFFFF);
            JsonObject host = r.getAsJsonObject("host");
            String v = s(r, "version"), ld = s(r, "loader");
            String sub = "de " + s(host, "name") + (v.isEmpty() ? "" : " · " + v) + (ld.isEmpty() ? "" : " " + ld) + " · " + s(r, "players") + " jugando" + ("invited".equals(s(r, "access")) ? " · te invitó" : "");
            boolean same = v.isEmpty() || v.equals(mc);
            textRenderer.drawWithShadow(ctx, Text.literal(textRenderer.trimToWidth(sub, w - 120)), l + 32, y + 18, same ? VoxelMenu.MUTED : 0xFFB547);
            y += ROW;
        }
    }

    @Override public void close() { client.setScreen(parent); }
    @Override public boolean shouldPause() { return false; }
}
