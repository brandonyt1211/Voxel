package dev.voxel.connect;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.client.gui.widget.TextFieldWidget;
import net.minecraft.text.Text;

import java.util.ArrayList;
import java.util.List;

/** Pantalla de amigos de VOXEL (tecla O). */
public class FriendsScreen extends Screen {
    private static final int ROW = 26, PER_PAGE = 7;
    private static FriendsScreen open;
    private final Screen parent;
    private final List<JsonObject> rows = new ArrayList<>();   // solicitudes primero, luego amigos
    private int incoming = 0, page = 0;
    private String status = "Cargando…";
    private TextFieldWidget field;
    private String fieldText = "";

    public FriendsScreen(Screen parent) { super(Text.literal("Amigos · VOXEL")); this.parent = parent; }

    static void refreshIfOpen() { MinecraftClient.getInstance().execute(() -> { if (open != null && MinecraftClient.getInstance().currentScreen == open) open.load(); }); }

    @Override
    protected void init() {
        open = this;
        int cx = width / 2, top = 40, w = Math.min(360, width - 20), left = cx - w / 2;
        field = new TextFieldWidget(textRenderer, left, top, w - 86, 20, Text.literal("Código o nombre"));
        field.setMaxLength(40); field.setText(fieldText); field.setPlaceholder(Text.literal("Código VX-… o nombre"));
        field.setChangedListener(s -> fieldText = s);
        addDrawableChild(field);
        addDrawableChild(ButtonWidget.builder(Text.literal("Agregar"), b -> { if (!fieldText.isBlank()) { VoxelConnect.addFriend(fieldText); fieldText = ""; field.setText(""); } })
                .dimensions(left + w - 80, top, 80, 20).build());

        boolean canInvite = VoxelConnect.inviteAddress() != null;
        int y = top + 34, from = page * PER_PAGE;
        for (int i = from; i < Math.min(rows.size(), from + PER_PAGE); i++) {
            JsonObject f = rows.get(i);
            String name = f.get("name").getAsString();
            boolean req = i < incoming, on = f.has("online") && f.get("online").getAsBoolean();
            int bx = left + w;
            if (req) {
                addDrawableChild(ButtonWidget.builder(Text.literal("✕"), b -> VoxelConnect.respondFriend(name, false)).dimensions(bx - 22, y, 22, 20).build());
                addDrawableChild(ButtonWidget.builder(Text.literal("Aceptar"), b -> VoxelConnect.respondFriend(name, true)).dimensions(bx - 90, y, 64, 20).build());
            } else if (on && canInvite) {
                addDrawableChild(ButtonWidget.builder(Text.literal("Invitar"), b -> { VoxelConnect.invite(name); b.active = false; b.setMessage(Text.literal("Enviado")); }).dimensions(bx - 64, y, 64, 20).build());
            }
            y += ROW;
        }
        int pages = Math.max(1, (rows.size() + PER_PAGE - 1) / PER_PAGE), by = height - 30;
        if (pages > 1) {
            addDrawableChild(ButtonWidget.builder(Text.literal("◀"), b -> { page = Math.max(0, page - 1); clearAndInit(); }).dimensions(left, by - 26, 24, 20).build()).active = page > 0;
            addDrawableChild(ButtonWidget.builder(Text.literal("▶"), b -> { page = Math.min(pages - 1, page + 1); clearAndInit(); }).dimensions(left + w - 24, by - 26, 24, 20).build()).active = page < pages - 1;
        }
        int bw = Math.min(118, (w - 8) / 3);
        addDrawableChild(ButtonWidget.builder(Text.literal("Actualizar"), b -> load()).dimensions(cx - bw - bw / 2 - 4, by, bw, 20).build());
        addDrawableChild(ButtonWidget.builder(Text.literal(VoxelConnect.isPremium() ? "✓ Premium" : "Verificar premium"), b -> { VoxelConnect.verifyPremium(true); close(); }).dimensions(cx - bw / 2, by, bw, 20).build()).active = !VoxelConnect.isPremium();
        addDrawableChild(ButtonWidget.builder(Text.literal("Cerrar"), b -> close()).dimensions(cx + bw / 2 + 4, by, bw, 20).build());
        if (rows.isEmpty() && "Cargando…".equals(status)) load();
    }

    void load() {
        status = "Cargando…";
        Api.get("/friends").thenAccept(r -> client.execute(() -> {
            rows.clear();
            JsonArray inc = r.getAsJsonArray("incoming"), fr = r.getAsJsonArray("friends");
            for (JsonElement e : inc) rows.add(e.getAsJsonObject());
            incoming = inc.size();
            for (JsonElement e : fr) rows.add(e.getAsJsonObject());
            long online = rows.stream().skip(incoming).filter(o -> o.has("online") && o.get("online").getAsBoolean()).count();
            status = fr.size() + " amigos · " + online + " en línea" + (incoming > 0 ? " · " + incoming + " solicitud(es)" : "");
            page = Math.min(page, Math.max(0, (rows.size() - 1) / PER_PAGE));
            if (client.currentScreen == this) clearAndInit();
        })).exceptionally(t -> { client.execute(() -> { status = Api.message(t); if (client.currentScreen == this) clearAndInit(); }); return null; });
    }

    @Override
    public void render(DrawContext ctx, int mouseX, int mouseY, float delta) {
        super.render(ctx, mouseX, mouseY, delta);
        int cx = width / 2, w = Math.min(360, width - 20), left = cx - w / 2;
        ctx.drawCenteredTextWithShadow(textRenderer, title, cx, 12, 0x8CFF6E);
        ctx.drawCenteredTextWithShadow(textRenderer, Text.literal(status), cx, 25, 0xA0A8A3);
        int y = 40 + 34, from = page * PER_PAGE;
        if (rows.isEmpty() && !status.startsWith("Cargando")) ctx.drawCenteredTextWithShadow(textRenderer, Text.literal("Aún no tienes amigos. Agrega a alguien con su código."), cx, y + 6, 0xA0A8A3);
        for (int i = from; i < Math.min(rows.size(), from + PER_PAGE); i++) {
            JsonObject f = rows.get(i);
            boolean req = i < incoming, on = f.has("online") && f.get("online").getAsBoolean();
            ctx.fill(left, y - 2, left + w, y + 22, req ? 0x40FFB547 : 0x30000000);
            ctx.fill(left + 4, y + 7, left + 10, y + 13, req ? 0xFFFFB547 : on ? 0xFF8CFF6E : 0xFF4A5650);
            ctx.drawTextWithShadow(textRenderer, Text.literal(f.get("name").getAsString()), left + 16, y + 1, on || req ? 0xFFFFFF : 0x9AA39E);
            String sub = req ? "Quiere ser tu amigo" : on ? (f.has("status") && !f.get("status").getAsString().isEmpty() ? f.get("status").getAsString() : "En línea") : "Desconectado";
            ctx.drawTextWithShadow(textRenderer, Text.literal(textRenderer.trimToWidth(sub, w - 120)), left + 16, y + 11, 0x8A938E);
            y += ROW;
        }
        if (VoxelConnect.inviteAddress() == null && !rows.isEmpty())
            ctx.drawCenteredTextWithShadow(textRenderer, Text.literal("Entra a un servidor para poder invitar."), cx, height - 46, 0x8A938E);
    }

    @Override
    public void close() { open = null; client.setScreen(parent); }

    @Override
    public boolean shouldPause() { return false; }
}
