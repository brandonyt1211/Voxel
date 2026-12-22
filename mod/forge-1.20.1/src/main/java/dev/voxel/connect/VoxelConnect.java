package dev.voxel.connect;
import static net.minecraft.commands.Commands.argument;
import static net.minecraft.commands.Commands.literal;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.mojang.blaze3d.platform.InputConstants;
import com.mojang.brigadier.arguments.StringArgumentType;
import net.minecraft.ChatFormatting;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.User;
import net.minecraft.client.gui.components.toasts.SystemToast;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.util.HttpUtil;
import org.lwjgl.glfw.GLFW;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;


@net.minecraftforge.fml.common.Mod("voxelconnect")
public final class VoxelConnect {
    static net.minecraftforge.eventbus.api.IEventBus MOD_BUS;
    public VoxelConnect() { if (net.minecraftforge.fml.loading.FMLEnvironment.dist != net.minecraftforge.api.distmarker.Dist.CLIENT) return; MOD_BUS = net.minecraftforge.fml.javafmlmod.FMLJavaModLoadingContext.get().getModEventBus(); onInitializeClient(); }
    public static final Logger LOG = LoggerFactory.getLogger("VOXEL Connect");
    private static final ScheduledExecutorService TIMER = Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "VOXEL Connect"); t.setDaemon(true); return t; });
    private static final Set<String> seenInvites = new HashSet<>();
    private static final Set<String> seenNotifs = new HashSet<>();
    private static volatile int lastUnread = -1;
    private static volatile boolean linking = false, verifying = false, premium = false;
    private static KeyMapping friendsKey;
    private static boolean devShown = false;
    private static volatile long msgSince = 0;
    private static volatile int msgUnread = 0;
    private static volatile String lastFrom = "";
    private static final Set<String> onlineNow = new HashSet<>();
    private static volatile boolean onlineKnown = false;

    public void onInitializeClient() {
        friendsKey = new KeyMapping("key.voxelconnect.friends", InputConstants.Type.KEYSYM, GLFW.GLFW_KEY_O, "category.voxelconnect");
        MOD_BUS.addListener((net.minecraftforge.client.event.RegisterKeyMappingsEvent e) -> e.register(friendsKey));
        net.minecraftforge.common.MinecraftForge.EVENT_BUS.addListener((net.minecraftforge.event.TickEvent.ClientTickEvent ev) -> { if (ev.phase != net.minecraftforge.event.TickEvent.Phase.END) return; Minecraft c = Minecraft.getInstance(); while (friendsKey.consumeClick()) openScreen(); });
        // Solo para pruebas de desarrollo: abre la pantalla de amigos al llegar al menú
        if (Boolean.getBoolean("voxel.devScreen")) net.minecraftforge.common.MinecraftForge.EVENT_BUS.addListener((net.minecraftforge.event.TickEvent.ClientTickEvent ev) -> { if (ev.phase != net.minecraftforge.event.TickEvent.Phase.END) return; Minecraft c = Minecraft.getInstance(); if (c.screen instanceof net.minecraft.client.gui.screens.TitleScreen && !devShown) { devShown = true; openScreen(); } });

        net.minecraftforge.common.MinecraftForge.EVENT_BUS.addListener((net.minecraftforge.client.event.RegisterClientCommandsEvent ev) -> ev.getDispatcher().register(literal("voxel")
                .executes(c -> { help(); return 1; })
                .then(literal("vincular").executes(c -> { link(); return 1; }))
                .then(literal("desvincular").executes(c -> { unlink(); return 1; }))
                .then(literal("amigos").executes(c -> { showFriends(); return 1; }))
                .then(literal("menu").executes(c -> { Minecraft.getInstance().tell(VoxelConnect::openScreen); return 1; }))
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
                .then(literal("chat").then(argument("amigo", StringArgumentType.word()).executes(c -> { String n = StringArgumentType.getString(c, "amigo"); Minecraft.getInstance().tell(() -> openChat(n)); return 1; })))
                .then(literal("abrir").executes(c -> { Minecraft.getInstance().tell(VoxelConnect::hostWorld); return 1; }))
                .then(literal("invitar").then(argument("amigo", StringArgumentType.word()).executes(c -> { invite(StringArgumentType.getString(c, "amigo")); return 1; })))
                .then(literal("unirme").then(argument("id", StringArgumentType.word()).executes(c -> { answer(StringArgumentType.getString(c, "id"), true); return 1; })))
                .then(literal("rechazar").then(argument("id", StringArgumentType.word()).executes(c -> { answer(StringArgumentType.getString(c, "id"), false); return 1; })))));

        // Presencia e invitaciones cada 30 s; al iniciar, verificar premium una vez
        TIMER.scheduleWithFixedDelay(VoxelConnect::heartbeat, 8, 30, TimeUnit.SECONDS);
        TIMER.scheduleWithFixedDelay(VoxelConnect::pollMessages, 12, 6, TimeUnit.SECONDS);
        TIMER.scheduleWithFixedDelay(VoxelConnect::pollOnline, 20, 30, TimeUnit.SECONDS);
        // Botón VOXEL en el menú de pausa y en la pantalla de título (como Essential)
        VoxelMenu.install();
        TIMER.scheduleWithFixedDelay(VoxelMenu::refresh, 15, 20, TimeUnit.SECONDS);
        TIMER.schedule(() -> { if (Config.get().linked()) verifyPremium(false); }, 15, TimeUnit.SECONDS);
    }

    // ---------- Mensajes ----------
    private static MutableComponent prefix() { return Component.literal("[VOXEL] ").withStyle(ChatFormatting.GREEN, ChatFormatting.BOLD); }
    private static void say(Component msg) {
        Minecraft mc = Minecraft.getInstance();
        mc.execute(() -> { if (mc.player != null) mc.player.displayClientMessage(prefix().append(msg), false); });
    }
    private static void say(String msg) { say(Component.literal(msg).withStyle(ChatFormatting.WHITE)); }
    private static void toast(String title, String desc) {
        Minecraft mc = Minecraft.getInstance();
        mc.execute(() -> SystemToast.add(mc.getToasts(), SystemToast.SystemToastIds.PERIODIC_NOTIFICATION, Component.literal(title), Component.literal(desc)));
    }
    private static MutableComponent button(String label, String command, ChatFormatting color, String hover) {
        return Component.literal("[" + label + "]").withStyle(s -> s.withColor(color).withBold(true)
                .withClickEvent(new ClickEvent(ClickEvent.Action.RUN_COMMAND, command))
                .withHoverEvent(new HoverEvent(HoverEvent.Action.SHOW_TEXT, Component.literal(hover))));
    }
    static boolean needLink() {
        if (Config.get().linked()) return false;
        say(Component.literal("Primero vincula tu cuenta: ").append(button("Vincular", "/voxel vincular", ChatFormatting.AQUA, "Vincular con tu cuenta VOXEL")));
        return true;
    }

    private static void help() {
        say(Component.literal("Comandos: ").withStyle(ChatFormatting.WHITE)
                .append(button("amigos", "/voxel menu", ChatFormatting.AQUA, "Abrir la pantalla de amigos (tecla O)")).append(" ")
                .append(button("solicitudes", "/voxel solicitudes", ChatFormatting.AQUA, "Solicitudes de amistad")).append(" ")
                .append(button("notificaciones", "/voxel notificaciones", ChatFormatting.AQUA, "Tus notificaciones")).append(" ")
                .append(button("ajustes", "/voxel ajustes", ChatFormatting.AQUA, "Ajustes de VOXEL Connect")).append(" ")
                .append(button("premium", "/voxel premium", ChatFormatting.AQUA, "Verificar tu Minecraft premium")).append(" ")
                .append(Config.get().linked() ? button("desvincular", "/voxel desvincular", ChatFormatting.GRAY, "Desvincular esta PC") : button("vincular", "/voxel vincular", ChatFormatting.AQUA, "Vincular con tu cuenta VOXEL"))
                .append(Component.literal("  ·  /voxel msg <amigo> <texto>  ·  /voxel r <texto>  ·  /voxel invitar <amigo>  ·  /voxel agregar <código>  ·  /voxel abrir").withStyle(ChatFormatting.GRAY)));
    }

    // ---------- Mensajes privados ----------
    static void openChat(String name) {
        Minecraft mc = Minecraft.getInstance();
        if (!Config.get().linked()) { needLink(); return; }
        mc.setScreen(new SocialScreen(mc.screen, name));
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
        }).thenAccept(n -> say(Component.literal("Tú → " + n + ": ").withStyle(ChatFormatting.GRAY).append(Component.literal(text).withStyle(ChatFormatting.WHITE))))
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
            if (first) { if (list.size() > 0 && Config.get().notifyMessages) say(Component.literal("Tienes " + msgUnread + " mensaje(s) sin leer. ").withStyle(ChatFormatting.WHITE).append(button("Ver", "/voxel menu", ChatFormatting.AQUA, "Abrir mensajes (tecla O)"))); return; }
            for (JsonElement e : list) {
                JsonObject m = e.getAsJsonObject();
                String from = str(m, "fromName", "Un amigo"), fromId = str(m, "from", ""), text = str(m, "text", "");
                lastFrom = from;
                if (SocialScreen.isOpenWith(fromId) || !Config.get().notifyMessages) continue;
                toast("Mensaje de " + from, text.length() > 40 ? text.substring(0, 40) + "…" : text);
                say(Component.literal(from).withStyle(ChatFormatting.AQUA).append(Component.literal(": " + text + "  ").withStyle(ChatFormatting.WHITE))
                        .append(button("Responder", "/voxel chat " + from, ChatFormatting.GREEN, "Abrir el chat con " + from)));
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
        Minecraft mc = Minecraft.getInstance();
        IntegratedServer srv = mc.getSingleplayerServer();
        if (!mc.isLocalServer() || srv == null) { say("Esto es para tu mundo de un jugador. En un servidor usa Invitar."); return; }
        if (!srv.isPublished()) {
            int port = HttpUtil.getAvailablePort();
            boolean ok = srv.publishServer(mc.gameMode != null ? mc.gameMode.getPlayerMode() : null, false, port);
            if (!ok) { say("No se pudo abrir el mundo. Prueba con Esc → Abrir en LAN."); return; }
        }
        say(Component.literal("Tu mundo está abierto. ").withStyle(ChatFormatting.GREEN).append(Component.literal("Con el launcher VOXEL abierto, tus amigos lo ven en «Mundos de amigos» y entran desde su casa. Ajustes: Esc → Hostear mundo.").withStyle(ChatFormatting.WHITE)));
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
            say(Component.literal("Entra a la web de VOXEL → ").withStyle(ChatFormatting.WHITE)
                    .append(Component.literal("Cuenta → Vincular").withStyle(s -> s.withColor(ChatFormatting.AQUA).withUnderlined(true).withClickEvent(new ClickEvent(ClickEvent.Action.OPEN_URL, url))))
                    .append(Component.literal(" y escribe: ").withStyle(ChatFormatting.WHITE))
                    .append(Component.literal(code).withStyle(ChatFormatting.YELLOW, ChatFormatting.BOLD)));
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
                say(Component.literal("¡Vinculado como ").withStyle(ChatFormatting.WHITE).append(Component.literal(c.name).withStyle(ChatFormatting.GREEN)).append("!"));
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
        Minecraft mc = Minecraft.getInstance();
        User s = mc.getUser();
        if (s.getType() != User.Type.MSA || s.getProfileId() == null) {
            if (loud) say("Para verificar el premium entra a Minecraft con tu cuenta de Microsoft.");
            return;
        }
        verifying = true;
        Api.post("/mc/challenge", null).thenCompose(r -> {
            String serverId = r.get("serverId").getAsString();
            try { mc.getMinecraftSessionService().joinServer(s.getGameProfile(), s.getAccessToken(), serverId); }
            catch (Exception e) { throw new Api.ApiException(0, "Mojang no aceptó tu sesión. Reinicia Minecraft e inténtalo de nuevo."); }
            JsonObject b = new JsonObject(); b.addProperty("name", s.getName());
            return Api.post("/mc/verify", b);
        }).thenAccept(r -> {
            verifying = false;
            JsonObject u = r.getAsJsonObject("user");
            boolean was = premium; premium = u != null && u.has("premium") && u.get("premium").getAsBoolean();
            if (premium && (loud || !was)) {
                if (loud) say(Component.literal("✓ Minecraft premium verificado: ").withStyle(ChatFormatting.WHITE).append(Component.literal(s.getName()).withStyle(ChatFormatting.AQUA)));
                else LOG.info("Premium verificado: {}", s.getName());
            }
        }).exceptionally(t -> { verifying = false; if (loud) say(Api.message(t)); else LOG.info("Premium sin verificar: {}", Api.message(t)); return null; });
    }

    // ---------- Presencia e invitaciones ----------
    private static String status() {
        Minecraft mc = Minecraft.getInstance();
        if (mc.level == null) return "En Minecraft";
        if (mc.isLocalServer()) return "Jugando · Un jugador";
        ServerData si = mc.getCurrentServer();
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
                if (!aid.equals(Config.get().seenAnnouncement) && Minecraft.getInstance().player != null) {
                    Config.get().seenAnnouncement = aid; Config.save();
                    say(Component.literal("Anuncio: " + a.get("text").getAsString()).withStyle(ChatFormatting.GOLD));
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
                say(Component.literal(from).withStyle(ChatFormatting.AQUA).append(Component.literal(" te invita a " + world + "  ").withStyle(ChatFormatting.WHITE))
                        .append(button("Unirme", "/voxel unirme " + id, ChatFormatting.GREEN, "Entrar ahora")).append(" ")
                        .append(button("Rechazar", "/voxel rechazar " + id, ChatFormatting.RED, "Rechazar la invitación")));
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
        say(Component.literal("VOXEL te está conectando… ").withStyle(ChatFormatting.GREEN).append(Component.literal("Entras solo en unos segundos (el launcher VOXEL debe estar abierto).").withStyle(ChatFormatting.WHITE)));
        LanJoin.start(null, 40, m -> { if (m.startsWith("!")) say(m.substring(1)); });
    }
    private static void join(String addr) {
        Minecraft mc = Minecraft.getInstance();
        mc.execute(() -> {
            if (!ServerAddress.isValidAddress(addr)) { say("La dirección de la invitación no es válida."); return; }
            if (mc.level != null) { mc.level.disconnect(); mc.clearLevel(); }
            ConnectScreen.startConnecting(new TitleScreen(), mc, ServerAddress.parseString(addr), new ServerData("VOXEL", addr, false), false);
        });
    }

    // ---------- Pantalla, solicitudes, notificaciones y ajustes ----------
    static void openScreen() {
        Minecraft mc = Minecraft.getInstance();
        if (!Config.get().linked()) { needLink(); return; }
        mc.setScreen(new SocialScreen(mc.screen, null));
    }
    static String inviteAddress() { String a = currentAddress(); return a != null ? a : Minecraft.getInstance().isLocalServer() ? "voxel" : null; }
    static void addFriend(String q) {
        if (needLink()) return;
        JsonObject b = new JsonObject(); b.addProperty("q", q.trim());
        Api.post("/friends/add", b).thenAccept(r -> {
            String n = r.getAsJsonObject("user").get("name").getAsString();
            boolean both = r.has("friends") && r.get("friends").getAsBoolean();
            say(Component.literal(both ? "¡Ahora eres amigo de " : "Solicitud enviada a ").withStyle(ChatFormatting.WHITE).append(Component.literal(n).withStyle(ChatFormatting.AQUA)).append(both ? "!" : "."));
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
            MutableComponent out = Component.literal("Solicitudes (" + inc.size() + ")").withStyle(ChatFormatting.WHITE, ChatFormatting.BOLD);
            for (JsonElement e : inc) {
                String n = e.getAsJsonObject().get("name").getAsString();
                out.append(Component.literal("\n " + n + "  ").withStyle(s -> s.withBold(false).withColor(ChatFormatting.AQUA)))
                   .append(button("Aceptar", "/voxel aceptar " + n, ChatFormatting.GREEN, "Aceptar a " + n)).append(" ")
                   .append(button("Rechazar", "/voxel rechazar-solicitud " + n, ChatFormatting.RED, "Rechazar a " + n));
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
            MutableComponent out = Component.literal("Notificaciones").withStyle(ChatFormatting.WHITE, ChatFormatting.BOLD);
            for (JsonElement e : items) {
                JsonObject n = e.getAsJsonObject();
                String id = n.get("id").getAsString(), kind = n.get("kind").getAsString(), text = n.get("text").getAsString();
                boolean fresh = seenNotifs.add(id) && !n.get("read").getAsBoolean();
                if (all ? shown >= 8 : (!fresh || firstRun)) continue;
                shown++;
                MutableComponent line = Component.literal("\n " + icon(kind) + " " + text + " ").withStyle(s -> s.withBold(false).withColor(ChatFormatting.WHITE));
                if ("solicitud".equals(kind) && n.has("data") && n.getAsJsonObject("data").has("from"))
                    line.append(button("Aceptar", "/voxel aceptar " + n.getAsJsonObject("data").get("from").getAsString(), ChatFormatting.GREEN, "Aceptar la solicitud"));
                out.append(line);
                if (!all && !"invitacion".equals(kind)) toast("VOXEL", text);
            }
            if (all && shown == 0) out.append(Component.literal("\n Nada nuevo por ahora.").withStyle(s -> s.withBold(false).withColor(ChatFormatting.GRAY)));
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
        say(Component.literal("Ajustes de VOXEL Connect").withStyle(ChatFormatting.WHITE, ChatFormatting.BOLD)
                .append(opt("Avisos de invitaciones y notificaciones", "avisos", c.notifyInvites))
                .append(opt("Mostrar dónde estoy jugando", "estado", c.showStatus))
                .append(Component.literal("\n Cuenta: " + (c.linked() ? (c.name.isEmpty() ? "vinculada" : c.name) : "sin vincular") + (premium ? " · ✓ Premium" : "")).withStyle(s -> s.withBold(false).withColor(ChatFormatting.GRAY))));
    }
    private static MutableComponent opt(String label, String key, boolean on) {
        return Component.literal("\n " + label + ": ").withStyle(s -> s.withBold(false).withColor(ChatFormatting.WHITE))
                .append(button(on ? "Sí" : "No", "/voxel ajuste " + key + " " + (on ? "no" : "si"), on ? ChatFormatting.GREEN : ChatFormatting.RED, "Cambiar"));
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
            boolean canInvite = currentAddress() != null || Minecraft.getInstance().isLocalServer();
            MutableComponent out = Component.literal("Amigos (" + fr.size() + ")").withStyle(ChatFormatting.WHITE, ChatFormatting.BOLD);
            if (fr.isEmpty()) out.append(Component.literal("\nAún no tienes amigos. Agrégalos en la web con su código VX-.").withStyle(ChatFormatting.GRAY).withStyle(s -> s.withBold(false)));
            for (JsonElement e : fr) {
                JsonObject f = e.getAsJsonObject();
                boolean on = f.has("online") && f.get("online").getAsBoolean();
                String name = f.get("name").getAsString();
                MutableComponent line = Component.literal("\n " + (on ? "● " : "○ ")).withStyle(s -> s.withBold(false).withColor(on ? ChatFormatting.GREEN : ChatFormatting.DARK_GRAY))
                        .append(Component.literal(name).withStyle(on ? ChatFormatting.WHITE : ChatFormatting.GRAY))
                        .append(Component.literal(on && f.has("status") && !f.get("status").getAsString().isEmpty() ? "  " + f.get("status").getAsString() : "").withStyle(ChatFormatting.GRAY));
                if (on && canInvite) line.append(" ").append(button("Invitar", "/voxel invitar " + name, ChatFormatting.GREEN, "Invitar a " + name + " a este servidor"));
                out.append(line);
            }
            if (inc != null && !inc.isEmpty()) out.append(Component.literal("\n" + inc.size() + " solicitud(es) pendiente(s): acéptalas en la web.").withStyle(ChatFormatting.YELLOW).withStyle(s -> s.withBold(false)));
            if (!canInvite) out.append(Component.literal("\nEntra a un mundo o servidor para poder invitar.").withStyle(ChatFormatting.GRAY).withStyle(s -> s.withBold(false)));
            say(out);
        }).exceptionally(t -> { say(Api.message(t)); return null; });
    }
    private static String currentAddress() {
        Minecraft mc = Minecraft.getInstance();
        if (mc.level == null || mc.isLocalServer()) return null;
        ServerData si = mc.getCurrentServer();
        return si != null && si.ip != null && !si.ip.isBlank() ? si.ip : null;
    }
    // El launcher VOXEL tarda unos segundos en abrir la sala después de abrir el mundo
    private static java.util.concurrent.CompletableFuture<String> waitRoom(int tries) {
        if (tries == 0) { IntegratedServer srv = Minecraft.getInstance().getSingleplayerServer(); if (srv != null && !srv.isPublished()) Minecraft.getInstance().execute(VoxelConnect::hostWorld); }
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
        boolean single = Minecraft.getInstance().isLocalServer();
        if (addr0 == null && !single) { say("Entra a un mundo o a un servidor para invitar."); return; }
        ServerData si = Minecraft.getInstance().getCurrentServer();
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
        }).thenAccept(n -> say(Component.literal("Invitación enviada a ").withStyle(ChatFormatting.WHITE).append(Component.literal(n).withStyle(ChatFormatting.AQUA)).append(".")))
          .exceptionally(t -> { say(Api.message(t)); return null; });
    }
}
