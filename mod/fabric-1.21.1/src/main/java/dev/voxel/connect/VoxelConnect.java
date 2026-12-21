package dev.voxel.connect;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.brigadier.arguments.StringArgumentType;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandManager;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandRegistrationCallback;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.keybinding.v1.KeyBindingHelper;
import net.fabricmc.fabric.api.client.screen.v1.ScreenEvents;
import net.fabricmc.fabric.api.client.screen.v1.Screens;
import net.minecraft.client.gui.screen.GameMenuScreen;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.server.integrated.IntegratedServer;
import net.minecraft.util.NetworkUtils;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.TitleScreen;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.client.network.ServerAddress;
import net.minecraft.client.network.ServerInfo;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.client.session.Session;
import net.minecraft.client.toast.SystemToast;
import net.minecraft.client.util.InputUtil;
import net.minecraft.text.ClickEvent;
import net.minecraft.text.HoverEvent;
import net.minecraft.text.MutableText;
import net.minecraft.text.Text;
import net.minecraft.util.Formatting;
import org.lwjgl.glfw.GLFW;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import static net.fabricmc.fabric.api.client.command.v2.ClientCommandManager.argument;
import static net.fabricmc.fabric.api.client.command.v2.ClientCommandManager.literal;

public final class VoxelConnect implements ClientModInitializer {
    public static final Logger LOG = LoggerFactory.getLogger("VOXEL Connect");
    private static final ScheduledExecutorService TIMER = Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "VOXEL Connect"); t.setDaemon(true); return t; });
    private static final Set<String> seenInvites = new HashSet<>();
    private static final Set<String> seenNotifs = new HashSet<>();
    private static volatile int lastUnread = -1;
    private static volatile boolean linking = false, verifying = false, premium = false;
    private static KeyBinding friendsKey;
    private static boolean devShown = false;
    private static volatile long msgSince = 0;
    private static volatile int msgUnread = 0;
    private static volatile String lastFrom = "";
    private static final Set<String> onlineNow = new HashSet<>();
    private static volatile boolean onlineKnown = false;

    @Override
    public void onInitializeClient() {
        friendsKey = KeyBindingHelper.registerKeyBinding(new KeyBinding("key.voxelconnect.friends", InputUtil.Type.KEYSYM, GLFW.GLFW_KEY_O, "category.voxelconnect"));
        ClientTickEvents.END_CLIENT_TICK.register(c -> { while (friendsKey.wasPressed()) openScreen(); });
        // Solo para pruebas de desarrollo: abre la pantalla de amigos al llegar al menú
        if (Boolean.getBoolean("voxel.devScreen")) ClientTickEvents.END_CLIENT_TICK.register(c -> { if (c.currentScreen instanceof net.minecraft.client.gui.screen.TitleScreen && !devShown) { devShown = true; openScreen(); } });

        ClientCommandRegistrationCallback.EVENT.register((d, reg) -> d.register(literal("voxel")
                .executes(c -> { help(); return 1; })
                .then(literal("vincular").executes(c -> { link(); return 1; }))
                .then(literal("desvincular").executes(c -> { unlink(); return 1; }))
                .then(literal("amigos").executes(c -> { showFriends(); return 1; }))
                .then(literal("menu").executes(c -> { MinecraftClient.getInstance().send(VoxelConnect::openScreen); return 1; }))
                .then(literal("agregar").then(argument("codigo", StringArgumentType.greedyString()).executes(c -> { addFriend(StringArgumentType.getString(c, "codigo")); return 1; })))
                .then(literal("aceptar").then(argument("nombre", StringArgumentType.word()).executes(c -> { respondFriend(StringArgumentType.getString(c, "nombre"), true); return 1; })))
                .then(literal("rechazar-solicitud").then(argument("nombre", StringArgumentType.word()).executes(c -> { respondFriend(StringArgumentType.getString(c, "nombre"), false); return 1; })))
                .then(literal("solicitudes").executes(c -> { showRequests(); return 1; }))
                .then(literal("notificaciones").executes(c -> { showNotifications(true); return 1; }))
                .then(literal("ajustes").executes(c -> { showSettings(); return 1; }))
                .then(literal("ajuste").then(argument("clave", StringArgumentType.word()).then(argument("valor", StringArgumentType.word()).executes(c -> { setOption(StringArgumentType.getString(c, "clave"), StringArgumentType.getString(c, "valor")); return 1; }))))
                .then(literal("premium").executes(c -> { verifyPremium(true); return 1; }))
                .then(literal("msg").then(argument("amigo", StringArgumentType.word()).then(argument("texto", StringArgumentType.greedyString()).executes(c -> { sendMessage(StringArgumentType.getString(c, "amigo"), StringArgumentType.getString(c, "texto")); return 1; }))))
                .then(literal("r").then(argument("texto", StringArgumentType.greedyString()).executes(c -> { if (lastFrom.isEmpty()) say("Nadie te ha escrito todavía."); else sendMessage(lastFrom, StringArgumentType.getString(c, "texto")); return 1; })))
                .then(literal("chat").then(argument("amigo", StringArgumentType.word()).executes(c -> { String n = StringArgumentType.getString(c, "amigo"); MinecraftClient.getInstance().send(() -> openChat(n)); return 1; })))
                .then(literal("abrir").executes(c -> { MinecraftClient.getInstance().send(VoxelConnect::hostWorld); return 1; }))
                .then(literal("invitar").then(argument("amigo", StringArgumentType.word()).executes(c -> { invite(StringArgumentType.getString(c, "amigo")); return 1; })))
                .then(literal("unirme").then(argument("id", StringArgumentType.word()).executes(c -> { answer(StringArgumentType.getString(c, "id"), true); return 1; })))
                .then(literal("rechazar").then(argument("id", StringArgumentType.word()).executes(c -> { answer(StringArgumentType.getString(c, "id"), false); return 1; })))));

        // Presencia e invitaciones cada 30 s; al iniciar, verificar premium una vez
        TIMER.scheduleWithFixedDelay(VoxelConnect::heartbeat, 8, 30, TimeUnit.SECONDS);
        TIMER.scheduleWithFixedDelay(VoxelConnect::pollMessages, 12, 6, TimeUnit.SECONDS);
        TIMER.scheduleWithFixedDelay(VoxelConnect::pollOnline, 20, 30, TimeUnit.SECONDS);
        // Botón VOXEL en el menú de pausa y en la pantalla de título (como Essential)
        ScreenEvents.AFTER_INIT.register((client, screen, w, h) -> {
            boolean pause = screen instanceof GameMenuScreen gm && gm.shouldShowMenu();
            if (!pause && !(screen instanceof TitleScreen)) return;
            Screens.getButtons(screen).add(ButtonWidget.builder(Text.literal("VOXEL" + (msgUnread > 0 ? " · " + msgUnread + " nuevo" + (msgUnread > 1 ? "s" : "") : "")), b -> client.setScreen(new SocialScreen(screen, null)))
                    .dimensions(w - 106, 6, 100, 20).tooltip(net.minecraft.client.gui.tooltip.Tooltip.of(Text.literal("Amigos y mensajes (tecla O)"))).build());
            if (pause && client.isInSingleplayer() && client.getServer() != null) {
                boolean opened = client.getServer().isRemote();
                ButtonWidget inv = ButtonWidget.builder(Text.literal(opened ? "✔ Abierto a amigos" : "Invitar amigos"), b -> { hostWorld(); client.setScreen(new SocialScreen(screen, null)); })
                        .dimensions(w - 106, 30, 100, 20).tooltip(net.minecraft.client.gui.tooltip.Tooltip.of(Text.literal("Abre tu mundo a tus amigos de VOXEL desde cualquier casa"))).build();
                Screens.getButtons(screen).add(inv);
            }
        });
        TIMER.schedule(() -> { if (Config.get().linked()) verifyPremium(false); }, 15, TimeUnit.SECONDS);
    }

    // ---------- Mensajes ----------
    private static MutableText prefix() { return Text.literal("[VOXEL] ").formatted(Formatting.GREEN, Formatting.BOLD); }
    private static void say(Text msg) {
        MinecraftClient mc = MinecraftClient.getInstance();
        mc.execute(() -> { if (mc.player != null) mc.player.sendMessage(prefix().append(msg), false); });
    }
    private static void say(String msg) { say(Text.literal(msg).formatted(Formatting.WHITE)); }
    private static void toast(String title, String desc) {
        MinecraftClient mc = MinecraftClient.getInstance();
        mc.execute(() -> SystemToast.add(mc.getToastManager(), SystemToast.Type.PERIODIC_NOTIFICATION, Text.literal(title), Text.literal(desc)));
    }
    private static MutableText button(String label, String command, Formatting color, String hover) {
        return Text.literal("[" + label + "]").styled(s -> s.withColor(color).withBold(true)
                .withClickEvent(new ClickEvent(ClickEvent.Action.RUN_COMMAND, command))
                .withHoverEvent(new HoverEvent(HoverEvent.Action.SHOW_TEXT, Text.literal(hover))));
    }
    static boolean needLink() {
        if (Config.get().linked()) return false;
        say(Text.literal("Primero vincula tu cuenta: ").append(button("Vincular", "/voxel vincular", Formatting.AQUA, "Vincular con tu cuenta VOXEL")));
        return true;
    }

    private static void help() {
        say(Text.literal("Comandos: ").formatted(Formatting.WHITE)
                .append(button("amigos", "/voxel menu", Formatting.AQUA, "Abrir la pantalla de amigos (tecla O)")).append(" ")
                .append(button("solicitudes", "/voxel solicitudes", Formatting.AQUA, "Solicitudes de amistad")).append(" ")
                .append(button("notificaciones", "/voxel notificaciones", Formatting.AQUA, "Tus notificaciones")).append(" ")
                .append(button("ajustes", "/voxel ajustes", Formatting.AQUA, "Ajustes de VOXEL Connect")).append(" ")
                .append(button("premium", "/voxel premium", Formatting.AQUA, "Verificar tu Minecraft premium")).append(" ")
                .append(Config.get().linked() ? button("desvincular", "/voxel desvincular", Formatting.GRAY, "Desvincular esta PC") : button("vincular", "/voxel vincular", Formatting.AQUA, "Vincular con tu cuenta VOXEL"))
                .append(Text.literal("  ·  /voxel msg <amigo> <texto>  ·  /voxel r <texto>  ·  /voxel invitar <amigo>  ·  /voxel agregar <código>  ·  /voxel abrir").formatted(Formatting.GRAY)));
    }

    // ---------- Mensajes privados ----------
    static void openChat(String name) {
        MinecraftClient mc = MinecraftClient.getInstance();
        if (!Config.get().linked()) { needLink(); return; }
        mc.setScreen(new SocialScreen(mc.currentScreen, name));
    }
    static void sendMessage(String name, String text) {
        if (needLink()) return;
        Api.get("/friends").thenCompose(r -> {
            for (JsonElement e : r.getAsJsonArray("friends")) {
                JsonObject f = e.getAsJsonObject();
                if (f.get("name").getAsString().equalsIgnoreCase(name)) {
                    JsonObject b = new JsonObject(); b.addProperty("to", f.get("id").getAsString()); b.addProperty("text", text);
                    return Api.post("/messages", b).thenApply(x -> f.get("name").getAsString());
                }
            }
            throw new Api.ApiException(404, name + " no está en tus amigos.");
        }).thenAccept(n -> say(Text.literal("Tú → " + n + ": ").formatted(Formatting.GRAY).append(Text.literal(text).formatted(Formatting.WHITE))))
          .exceptionally(t -> { say(Api.message(t)); return null; });
    }
    private static void pollMessages() {
        if (!Config.get().linked()) return;
        Api.get("/messages/new?since=" + msgSince).thenAccept(r -> {
            long now = r.has("now") ? r.get("now").getAsLong() : System.currentTimeMillis();
            boolean first = msgSince == 0;
            msgUnread = r.has("unread") ? r.get("unread").getAsInt() : 0;
            msgSince = now;
            JsonArray list = r.getAsJsonArray("messages");
            if (first) { if (list.size() > 0 && Config.get().notifyMessages) say(Text.literal("Tienes " + msgUnread + " mensaje(s) sin leer. ").formatted(Formatting.WHITE).append(button("Ver", "/voxel menu", Formatting.AQUA, "Abrir mensajes (tecla O)"))); return; }
            for (JsonElement e : list) {
                JsonObject m = e.getAsJsonObject();
                String from = str(m, "fromName", "Un amigo"), fromId = str(m, "from", ""), text = str(m, "text", "");
                lastFrom = from;
                if (SocialScreen.isOpenWith(fromId) || !Config.get().notifyMessages) continue;
                toast("Mensaje de " + from, text.length() > 40 ? text.substring(0, 40) + "…" : text);
                say(Text.literal(from).formatted(Formatting.AQUA).append(Text.literal(": " + text + "  ").formatted(Formatting.WHITE))
                        .append(button("Responder", "/voxel chat " + from, Formatting.GREEN, "Abrir el chat con " + from)));
            }
        }).exceptionally(t -> null);
    }
    // Aviso cuando un amigo se conecta
    private static void pollOnline() {
        if (!Config.get().linked()) return;
        Api.get("/friends").thenAccept(r -> {
            Set<String> now = new HashSet<>();
            for (JsonElement e : r.getAsJsonArray("friends")) { JsonObject f = e.getAsJsonObject(); if (f.has("online") && f.get("online").getAsBoolean()) now.add(f.get("name").getAsString()); }
            if (onlineKnown && Config.get().notifyOnline) for (String n : now) if (!onlineNow.contains(n)) toast(n + " se conectó", "Tu amigo está en línea");
            onlineNow.clear(); onlineNow.addAll(now); onlineKnown = true;
        }).exceptionally(t -> null);
    }
    static int unreadMessages() { return msgUnread; }

    // ---------- Abrir tu mundo a tus amigos (túnel del launcher VOXEL) ----------
    static void hostWorld() {
        MinecraftClient mc = MinecraftClient.getInstance();
        IntegratedServer srv = mc.getServer();
        if (!mc.isInSingleplayer() || srv == null) { say("Esto es para tu mundo de un jugador. En un servidor usa Invitar."); return; }
        if (!srv.isRemote()) {
            int port = NetworkUtils.findLocalPort();
            boolean ok = srv.openToLan(mc.interactionManager != null ? mc.interactionManager.getCurrentGameMode() : null, false, port);
            if (!ok) { say("No se pudo abrir el mundo. Prueba con Esc → Abrir en LAN."); return; }
        }
        say(Text.literal("Tu mundo está abierto. ").formatted(Formatting.GREEN).append(Text.literal("Con el launcher VOXEL abierto, tus amigos lo ven en «Mundos de amigos» y entran desde su casa.").formatted(Formatting.WHITE)));
        toast("Mundo abierto a tus amigos", "Invítalos desde el menú VOXEL");
    }

    // ---------- Vincular ----------
    private static void link() {
        if (Config.get().linked()) { say("Ya estás vinculado" + (Config.get().name.isEmpty() ? "." : " como " + Config.get().name + ".")); return; }
        if (linking) { say("Ya hay un código activo, revisa el chat."); return; }
        linking = true;
        JsonObject b = new JsonObject(); b.addProperty("device", "Minecraft · VOXEL Connect");
        Api.post("/devices/start", b).thenAccept(r -> {
            String code = r.get("userCode").getAsString(), device = r.get("deviceCode").getAsString();
            String url = Api.BASE.replace("/api", "") + "/#cuenta";
            say(Text.literal("Entra a la web de VOXEL → ").formatted(Formatting.WHITE)
                    .append(Text.literal("Cuenta → Vincular").styled(s -> s.withColor(Formatting.AQUA).withUnderline(true).withClickEvent(new ClickEvent(ClickEvent.Action.OPEN_URL, url))))
                    .append(Text.literal(" y escribe: ").formatted(Formatting.WHITE))
                    .append(Text.literal(code).formatted(Formatting.YELLOW, Formatting.BOLD)));
            toast("Código VOXEL: " + code, "Escríbelo en la web para vincular");
            poll(device, 0);
        }).exceptionally(t -> { linking = false; say(Api.message(t)); return null; });
    }
    private static void poll(String device, int tries) {
        if (tries > 200) { linking = false; say("El código expiró. Usa /voxel vincular otra vez."); return; }
        TIMER.schedule(() -> {
            JsonObject b = new JsonObject(); b.addProperty("deviceCode", device);
            Api.post("/devices/poll", b).thenAccept(r -> {
                if (!"ok".equals(r.get("status").getAsString())) { poll(device, tries + 1); return; }
                Config c = Config.get();
                c.token = r.get("token").getAsString();
                c.name = r.getAsJsonObject("user").get("name").getAsString();
                Config.save(); linking = false;
                say(Text.literal("¡Vinculado como ").formatted(Formatting.WHITE).append(Text.literal(c.name).formatted(Formatting.GREEN)).append("!"));
                toast("VOXEL vinculado", "Hola, " + c.name);
                verifyPremium(false); heartbeat();
            }).exceptionally(t -> {
                if (t.getCause() instanceof Api.ApiException e && e.status == 410) { linking = false; say(e.getMessage()); }
                else poll(device, tries + 1);
                return null;
            });
        }, 3, TimeUnit.SECONDS);
    }
    private static void unlink() {
        Config c = Config.get(); c.token = ""; c.name = ""; Config.save(); premium = false;
        say("Esta PC ya no está vinculada. Puedes quitarla también en la web, en Vincular → Dispositivos.");
    }

    // ---------- Premium (sistema de sesiones de Mojang) ----------
    static void verifyPremium(boolean loud) {
        if (!Config.get().linked()) { if (loud) needLink(); return; }
        if (verifying) return;
        MinecraftClient mc = MinecraftClient.getInstance();
        Session s = mc.getSession();
        if (s.getAccountType() != Session.AccountType.MSA || s.getUuidOrNull() == null) {
            if (loud) say("Para verificar el premium entra a Minecraft con tu cuenta de Microsoft.");
            return;
        }
        verifying = true;
        Api.post("/mc/challenge", null).thenCompose(r -> {
            String serverId = r.get("serverId").getAsString();
            try { mc.getSessionService().joinServer(s.getUuidOrNull(), s.getAccessToken(), serverId); }
            catch (Exception e) { throw new Api.ApiException(0, "Mojang no aceptó tu sesión. Reinicia Minecraft e inténtalo de nuevo."); }
            JsonObject b = new JsonObject(); b.addProperty("name", s.getUsername());
            return Api.post("/mc/verify", b);
        }).thenAccept(r -> {
            verifying = false;
            JsonObject u = r.getAsJsonObject("user");
            boolean was = premium; premium = u != null && u.has("premium") && u.get("premium").getAsBoolean();
            if (premium && (loud || !was)) {
                if (loud) say(Text.literal("✓ Minecraft premium verificado: ").formatted(Formatting.WHITE).append(Text.literal(s.getUsername()).formatted(Formatting.AQUA)));
                else LOG.info("Premium verificado: {}", s.getUsername());
            }
        }).exceptionally(t -> { verifying = false; if (loud) say(Api.message(t)); else LOG.info("Premium sin verificar: {}", Api.message(t)); return null; });
    }

    // ---------- Presencia e invitaciones ----------
    private static String status() {
        MinecraftClient mc = MinecraftClient.getInstance();
        if (mc.world == null) return "En Minecraft";
        if (mc.isInSingleplayer()) return "Jugando · Un jugador";
        ServerInfo si = mc.getCurrentServerEntry();
        return "Jugando · " + (si != null && si.name != null && !si.name.isBlank() ? si.name : "Multijugador");
    }
    private static void heartbeat() {
        if (!Config.get().linked()) return;
        JsonObject b = new JsonObject(); b.addProperty("status", Config.get().showStatus ? status() : "En Minecraft");
        Api.post("/presence", b).thenAccept(r -> {
            int unread = r.has("unread") ? r.get("unread").getAsInt() : 0;
            if (unread > lastUnread) showNotifications(false);
            lastUnread = unread;
            if (r.has("announcement") && r.get("announcement").isJsonObject()) {
                JsonObject a = r.getAsJsonObject("announcement"); String aid = a.get("id").getAsString();
                if (!aid.equals(Config.get().seenAnnouncement) && MinecraftClient.getInstance().player != null) {
                    Config.get().seenAnnouncement = aid; Config.save();
                    say(Text.literal("Anuncio: " + a.get("text").getAsString()).formatted(Formatting.GOLD));
                }
            }
            if (!r.has("invites") || !Config.get().notifyInvites) return;
            for (JsonElement e : r.getAsJsonArray("invites")) {
                JsonObject inv = e.getAsJsonObject();
                String id = inv.get("id").getAsString();
                if (!seenInvites.add(id)) continue;
                String from = inv.has("from") && inv.get("from").isJsonObject() ? inv.getAsJsonObject("from").get("name").getAsString() : str(inv, "fromName", "Un amigo");
                String world = str(inv, "world", "su mundo");
                toast(from + " te invita", world);
                say(Text.literal(from).formatted(Formatting.AQUA).append(Text.literal(" te invita a " + world + "  ").formatted(Formatting.WHITE))
                        .append(button("Unirme", "/voxel unirme " + id, Formatting.GREEN, "Entrar ahora")).append(" ")
                        .append(button("Rechazar", "/voxel rechazar " + id, Formatting.RED, "Rechazar la invitación")));
            }
        }).exceptionally(t -> {
            if (t.getCause() instanceof Api.ApiException e && e.status == 401) { Config.get().token = ""; Config.save(); say("Tu vínculo con VOXEL expiró. Usa /voxel vincular."); }
            return null;
        });
    }
    private static String str(JsonObject o, String k, String def) { return o.has(k) && !o.get(k).isJsonNull() && !o.get(k).getAsString().isEmpty() ? o.get(k).getAsString() : def; }

    private static void answer(String id, boolean accept) {
        if (needLink()) return;
        Api.post("/invites/" + id + "/" + (accept ? "accept" : "decline"), null).thenAccept(r -> {
            if (!accept) { say("Invitación rechazada."); return; }
            String addr = str(r, "address", "");
            if (addr.isEmpty()) { say("Esa invitación no tiene dirección para entrar."); return; }
            if (addr.startsWith("voxel:")) { tunnelJoin(); return; }
            join(addr);
        }).exceptionally(t -> { say(Api.message(t)); return null; });
    }
    // Mundo abierto con el túnel de VOXEL: el launcher conecta y el mundo aparece en Multijugador (como mundo LAN)
    private static void tunnelJoin() {
        say(Text.literal("VOXEL te está conectando… ").formatted(Formatting.GREEN).append(Text.literal("En unos segundos el mundo aparece en Multijugador, abajo, como mundo LAN.").formatted(Formatting.WHITE)));
        MinecraftClient mc = MinecraftClient.getInstance();
        new Thread(() -> {
            try { Thread.sleep(4000); } catch (InterruptedException ignored) {}
            mc.execute(() -> { if (mc.world == null) mc.setScreen(new net.minecraft.client.gui.screen.multiplayer.MultiplayerScreen(new TitleScreen())); });
        }, "voxel-tunnel-join").start();
    }
    private static void join(String addr) {
        MinecraftClient mc = MinecraftClient.getInstance();
        mc.execute(() -> {
            if (!ServerAddress.isValid(addr)) { say("La dirección de la invitación no es válida."); return; }
            if (mc.world != null) { mc.world.disconnect(); mc.disconnect(); }
            ConnectScreen.connect(new TitleScreen(), mc, ServerAddress.parse(addr), new ServerInfo("VOXEL", addr, ServerInfo.ServerType.OTHER), false, null);
        });
    }

    // ---------- Pantalla, solicitudes, notificaciones y ajustes ----------
    static void openScreen() {
        MinecraftClient mc = MinecraftClient.getInstance();
        if (!Config.get().linked()) { needLink(); return; }
        mc.setScreen(new SocialScreen(mc.currentScreen, null));
    }
    static String inviteAddress() { String a = currentAddress(); return a != null ? a : MinecraftClient.getInstance().isInSingleplayer() ? "voxel" : null; }
    static void addFriend(String q) {
        if (needLink()) return;
        JsonObject b = new JsonObject(); b.addProperty("q", q.trim());
        Api.post("/friends/add", b).thenAccept(r -> {
            String n = r.getAsJsonObject("user").get("name").getAsString();
            boolean both = r.has("friends") && r.get("friends").getAsBoolean();
            say(Text.literal(both ? "¡Ahora eres amigo de " : "Solicitud enviada a ").formatted(Formatting.WHITE).append(Text.literal(n).formatted(Formatting.AQUA)).append(both ? "!" : "."));
            SocialScreen.refreshIfOpen();
        }).exceptionally(t -> { say(Api.message(t)); return null; });
    }
    static void respondFriend(String nameOrId, boolean accept) {
        if (needLink()) return;
        Api.get("/friends").thenCompose(r -> {
            for (JsonElement e : r.getAsJsonArray("incoming")) {
                JsonObject f = e.getAsJsonObject();
                if (f.get("name").getAsString().equalsIgnoreCase(nameOrId) || f.get("id").getAsString().equals(nameOrId)) {
                    JsonObject b = new JsonObject(); b.addProperty("id", f.get("id").getAsString());
                    return Api.post(accept ? "/friends/accept" : "/friends/remove", b).thenApply(x -> f.get("name").getAsString());
                }
            }
            throw new Api.ApiException(404, "No tienes una solicitud de " + nameOrId + ".");
        }).thenAccept(n -> { say(accept ? "Ahora eres amigo de " + n + "." : "Solicitud de " + n + " rechazada."); SocialScreen.refreshIfOpen(); })
          .exceptionally(t -> { say(Api.message(t)); return null; });
    }
    private static void showRequests() {
        if (needLink()) return;
        Api.get("/friends").thenAccept(r -> {
            JsonArray inc = r.getAsJsonArray("incoming");
            if (inc.isEmpty()) { say("No tienes solicitudes pendientes."); return; }
            MutableText out = Text.literal("Solicitudes (" + inc.size() + ")").formatted(Formatting.WHITE, Formatting.BOLD);
            for (JsonElement e : inc) {
                String n = e.getAsJsonObject().get("name").getAsString();
                out.append(Text.literal("\n " + n + "  ").styled(s -> s.withBold(false).withColor(Formatting.AQUA)))
                   .append(button("Aceptar", "/voxel aceptar " + n, Formatting.GREEN, "Aceptar a " + n)).append(" ")
                   .append(button("Rechazar", "/voxel rechazar-solicitud " + n, Formatting.RED, "Rechazar a " + n));
            }
            say(out);
        }).exceptionally(t -> { say(Api.message(t)); return null; });
    }
    private static void showNotifications(boolean all) {
        if (!Config.get().linked()) { if (all) needLink(); return; }
        Api.get("/notifications").thenAccept(r -> {
            JsonArray items = r.getAsJsonArray("items");
            boolean firstRun = seenNotifs.isEmpty() && !all;
            int shown = 0;
            MutableText out = Text.literal("Notificaciones").formatted(Formatting.WHITE, Formatting.BOLD);
            for (JsonElement e : items) {
                JsonObject n = e.getAsJsonObject();
                String id = n.get("id").getAsString(), kind = n.get("kind").getAsString(), text = n.get("text").getAsString();
                boolean fresh = seenNotifs.add(id) && !n.get("read").getAsBoolean();
                if (all ? shown >= 8 : (!fresh || firstRun)) continue;
                shown++;
                MutableText line = Text.literal("\n " + icon(kind) + " " + text + " ").styled(s -> s.withBold(false).withColor(Formatting.WHITE));
                if ("solicitud".equals(kind) && n.has("data") && n.getAsJsonObject("data").has("from"))
                    line.append(button("Aceptar", "/voxel aceptar " + n.getAsJsonObject("data").get("from").getAsString(), Formatting.GREEN, "Aceptar la solicitud"));
                out.append(line);
                if (!all && !"invitacion".equals(kind)) toast("VOXEL", text);
            }
            if (all && shown == 0) out.append(Text.literal("\n Nada nuevo por ahora.").styled(s -> s.withBold(false).withColor(Formatting.GRAY)));
            if (shown > 0 || all) {
                // las invitaciones ya se muestran con sus botones; aquí solo el resto
                if (all || shown > 0) say(out);
                Api.post("/notifications/read", null);
            }
        }).exceptionally(t -> { if (all) say(Api.message(t)); return null; });
    }
    private static String icon(String kind) {
        return switch (kind) { case "solicitud" -> "+"; case "amigo" -> "✔"; case "invitacion" -> "»"; case "premium" -> "✓"; case "admin" -> "!"; default -> "•"; };
    }
    private static void showSettings() {
        Config c = Config.get();
        say(Text.literal("Ajustes de VOXEL Connect").formatted(Formatting.WHITE, Formatting.BOLD)
                .append(opt("Avisos de invitaciones y notificaciones", "avisos", c.notifyInvites))
                .append(opt("Mostrar dónde estoy jugando", "estado", c.showStatus))
                .append(Text.literal("\n Cuenta: " + (c.linked() ? (c.name.isEmpty() ? "vinculada" : c.name) : "sin vincular") + (premium ? " · ✓ Premium" : "")).styled(s -> s.withBold(false).withColor(Formatting.GRAY))));
    }
    private static MutableText opt(String label, String key, boolean on) {
        return Text.literal("\n " + label + ": ").styled(s -> s.withBold(false).withColor(Formatting.WHITE))
                .append(button(on ? "Sí" : "No", "/voxel ajuste " + key + " " + (on ? "no" : "si"), on ? Formatting.GREEN : Formatting.RED, "Cambiar"));
    }
    private static void setOption(String key, String val) {
        boolean on = val.equalsIgnoreCase("si") || val.equalsIgnoreCase("sí") || val.equalsIgnoreCase("on");
        Config c = Config.get();
        if (key.equals("avisos")) c.notifyInvites = on; else if (key.equals("estado")) c.showStatus = on; else { say("Ese ajuste no existe."); return; }
        Config.save(); showSettings(); heartbeat();
    }
    static boolean isPremium() { return premium; }

    // ---------- Amigos ----------
    private static void showFriends() {
        if (needLink()) return;
        Api.get("/friends").thenAccept(r -> {
            JsonArray fr = r.getAsJsonArray("friends");
            JsonArray inc = r.getAsJsonArray("incoming");
            boolean canInvite = currentAddress() != null || MinecraftClient.getInstance().isInSingleplayer();
            MutableText out = Text.literal("Amigos (" + fr.size() + ")").formatted(Formatting.WHITE, Formatting.BOLD);
            if (fr.isEmpty()) out.append(Text.literal("\nAún no tienes amigos. Agrégalos en la web con su código VX-.").formatted(Formatting.GRAY).styled(s -> s.withBold(false)));
            for (JsonElement e : fr) {
                JsonObject f = e.getAsJsonObject();
                boolean on = f.has("online") && f.get("online").getAsBoolean();
                String name = f.get("name").getAsString();
                MutableText line = Text.literal("\n " + (on ? "● " : "○ ")).styled(s -> s.withBold(false).withColor(on ? Formatting.GREEN : Formatting.DARK_GRAY))
                        .append(Text.literal(name).formatted(on ? Formatting.WHITE : Formatting.GRAY))
                        .append(Text.literal(on && f.has("status") && !f.get("status").getAsString().isEmpty() ? "  " + f.get("status").getAsString() : "").formatted(Formatting.GRAY));
                if (on && canInvite) line.append(" ").append(button("Invitar", "/voxel invitar " + name, Formatting.GREEN, "Invitar a " + name + " a este servidor"));
                out.append(line);
            }
            if (inc != null && !inc.isEmpty()) out.append(Text.literal("\n" + inc.size() + " solicitud(es) pendiente(s): acéptalas en la web.").formatted(Formatting.YELLOW).styled(s -> s.withBold(false)));
            if (!canInvite) out.append(Text.literal("\nEntra a un mundo o servidor para poder invitar.").formatted(Formatting.GRAY).styled(s -> s.withBold(false)));
            say(out);
        }).exceptionally(t -> { say(Api.message(t)); return null; });
    }
    private static String currentAddress() {
        MinecraftClient mc = MinecraftClient.getInstance();
        if (mc.world == null || mc.isInSingleplayer()) return null;
        ServerInfo si = mc.getCurrentServerEntry();
        return si != null && si.address != null && !si.address.isBlank() ? si.address : null;
    }
    // El launcher VOXEL tarda unos segundos en abrir la sala después de abrir el mundo
    private static java.util.concurrent.CompletableFuture<String> waitRoom(int tries) {
        if (tries == 0) { IntegratedServer srv = MinecraftClient.getInstance().getServer(); if (srv != null && !srv.isRemote()) MinecraftClient.getInstance().execute(VoxelConnect::hostWorld); }
        return Api.get("/rooms/friends").thenCompose(r -> {
            String mine = str(r, "mine", "");
            if (!mine.isEmpty()) return java.util.concurrent.CompletableFuture.completedFuture(mine);
            if (tries >= 7) throw new Api.ApiException(400, "Abre el launcher VOXEL: es el que conecta a tus amigos con tu mundo.");
            return java.util.concurrent.CompletableFuture.supplyAsync(() -> null, java.util.concurrent.CompletableFuture.delayedExecutor(2, TimeUnit.SECONDS)).thenCompose(x -> waitRoom(tries + 1));
        });
    }
    static void invite(String name) {
        if (needLink()) return;
        String addr0 = currentAddress();
        boolean single = MinecraftClient.getInstance().isInSingleplayer();
        if (addr0 == null && !single) { say("Entra a un mundo o a un servidor para invitar."); return; }
        ServerInfo si = MinecraftClient.getInstance().getCurrentServerEntry();
        // En tu mundo de un jugador se usa la sala que abrió el launcher VOXEL (túnel)
        java.util.concurrent.CompletableFuture<String[]> where = addr0 != null
            ? java.util.concurrent.CompletableFuture.completedFuture(new String[]{addr0, si != null && si.name != null && !si.name.isBlank() ? si.name : addr0})
            : waitRoom(0).thenApply(mine -> new String[]{"voxel:" + mine, "su mundo"});
        where.thenCompose(w -> Api.get("/friends").thenApply(r -> new Object[]{w, r})).thenCompose(o -> {
            String addr = ((String[]) o[0])[0], world = ((String[]) o[0])[1];
            JsonObject r = (JsonObject) o[1];
            for (JsonElement e : r.getAsJsonArray("friends")) {
                JsonObject f = e.getAsJsonObject();
                if (f.get("name").getAsString().equalsIgnoreCase(name)) {
                    JsonObject b = new JsonObject();
                    b.addProperty("to", f.get("id").getAsString()); b.addProperty("address", addr); b.addProperty("world", world);
                    return Api.post("/invites", b).thenApply(x -> f.get("name").getAsString());
                }
            }
            throw new Api.ApiException(404, name + " no está en tus amigos.");
        }).thenAccept(n -> say(Text.literal("Invitación enviada a ").formatted(Formatting.WHITE).append(Text.literal(n).formatted(Formatting.AQUA)).append(".")))
          .exceptionally(t -> { say(Api.message(t)); return null; });
    }
}
