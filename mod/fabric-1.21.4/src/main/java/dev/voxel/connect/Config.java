package dev.voxel.connect;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import net.fabricmc.loader.api.FabricLoader;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** config/voxel-connect.json. El launcher VOXEL también puede escribir aquí el token para no tener que vincular. */
public final class Config {
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static Config INSTANCE;

    public String token = "";
    public String name = "";
    public boolean notifyInvites = true;
    public boolean showStatus = true;
    public boolean notifyMessages = true;
    public boolean notifyOnline = true;
    public String seenAnnouncement = "";

    private static Path file() { return FabricLoader.getInstance().getConfigDir().resolve("voxel-connect.json"); }

    public static synchronized Config get() {
        if (INSTANCE == null) {
            try {
                Path f = file();
                INSTANCE = Files.exists(f) ? GSON.fromJson(Files.readString(f, StandardCharsets.UTF_8), Config.class) : new Config();
            } catch (Exception e) { INSTANCE = null; }
            if (INSTANCE == null) INSTANCE = new Config();
            if (INSTANCE.token == null) INSTANCE.token = "";
        }
        return INSTANCE;
    }

    public static synchronized void save() {
        try { Files.createDirectories(file().getParent()); Files.writeString(file(), GSON.toJson(get()), StandardCharsets.UTF_8); }
        catch (Exception e) { VoxelConnect.LOG.warn("No se pudo guardar la configuración de VOXEL Connect", e); }
    }

    public boolean linked() { return token != null && !token.isEmpty(); }
}
