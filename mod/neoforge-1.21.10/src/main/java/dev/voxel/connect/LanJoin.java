package dev.voxel.connect;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.gui.screens.multiplayer.JoinMultiplayerScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import net.minecraft.network.chat.Component;

/**
 * Entrar al mundo de un amigo sin buscarlo en Multijugador: el launcher VOXEL conecta el túnel y anuncia
 * el mundo en tu PC como «<nombre> · VOXEL»; aquí se escucha ese anuncio y se entra directo.
 */
final class LanJoin {
    private static final Pattern MOTD = Pattern.compile("\\[MOTD\\](.*?)\\[/MOTD\\]\\[AD\\](\\d{1,5})\\[/AD\\]");
    private static volatile Thread running;

    private LanJoin() {}

    /** roomName: nombre del mundo (o null para el primero de VOXEL que aparezca). status: mensajes para la pantalla. */
    static void start(String roomName, int seconds, Consumer<String> status) {
        Thread old = running; if (old != null) old.interrupt();
        Thread t = new Thread(() -> run(roomName, seconds, status), "voxel-lan-join");
        t.setDaemon(true); running = t; t.start();
    }

    private static void run(String roomName, int seconds, Consumer<String> status) {
        Minecraft mc = Minecraft.getInstance();
        long end = System.currentTimeMillis() + seconds * 1000L;
        status.accept("El launcher VOXEL está conectando con tu amigo…");
        try (MulticastSocket s = new MulticastSocket(4445)) {
            s.setSoTimeout(1000);
            InetAddress group = InetAddress.getByName("224.0.2.60");
            try { s.joinGroup(new InetSocketAddress(group, 4445), null); } catch (Exception e) { s.joinGroup(group); }
            byte[] buf = new byte[1024];
            while (System.currentTimeMillis() < end && !Thread.currentThread().isInterrupted()) {
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try { s.receive(p); } catch (SocketTimeoutException e) { continue; }
                InetAddress from = p.getAddress();
                // solo anuncios de esta misma PC (los pone el launcher VOXEL)
                if (!from.isLoopbackAddress() && NetworkInterface.getByInetAddress(from) == null) continue;
                Matcher m = MOTD.matcher(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                if (!m.find()) continue;
                String motd = m.group(1);
                if (!motd.endsWith(" · VOXEL")) continue;
                if (roomName != null && !motd.equals(roomName + " · VOXEL")) continue;
                int port = Integer.parseInt(m.group(2));
                String addr = "127.0.0.1:" + port, name = motd.substring(0, motd.length() - 8);
                status.accept("¡Listo! Entrando a " + name + "…");
                mc.execute(() -> {
                    if (mc.level != null) { mc.level.disconnect(Component.literal("VOXEL")); mc.disconnect(new TitleScreen(), false); }
                    ConnectScreen.startConnecting(new JoinMultiplayerScreen(new TitleScreen()), mc, ServerAddress.parseString(addr), new ServerData(name, addr, ServerData.Type.LAN), false, null);
                });
                return;
            }
            if (!Thread.currentThread().isInterrupted())
                status.accept("!El launcher VOXEL no respondió. Ábrelo (debe estar abierto para jugar con amigos) y vuelve a tocar Unirme.");
        } catch (Exception e) {
            VoxelConnect.LOG.warn("No se pudo escuchar los mundos de VOXEL", e);
            status.accept("!No se pudo entrar solo. Ve a Multijugador: el mundo aparece abajo como «… · VOXEL».");
        } finally { if (running == Thread.currentThread()) running = null; }
    }
}
