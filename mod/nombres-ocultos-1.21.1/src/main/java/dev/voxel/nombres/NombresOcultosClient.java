package dev.voxel.nombres;

import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.ClientPlayNetworkHandler;
import net.minecraft.client.network.PlayerListEntry;

import java.util.UUID;

public class NombresOcultosClient implements ClientModInitializer {
    public static final String ANONIMO = "???";

    @Override
    public void onInitializeClient() {
        if (FabricLoader.getInstance().isModLoaded("journeymap")) JourneyMapHook.cliente(NombresOcultosClient::esYo);
    }

    static boolean esYo(UUID id) {
        MinecraftClient mc = MinecraftClient.getInstance();
        if (Boolean.getBoolean("voxel.nombres.incluirme")) return false; // solo para pruebas
        return mc.player != null && mc.player.getUuid().equals(id);
    }

    /** Si el texto es el nombre de un jugador oculto (que no soy yo), devuelve "???". */
    public static String tapar(String s) {
        if (s == null || s.isBlank()) return s;
        String limpio = s.strip();
        ClientPlayNetworkHandler net = MinecraftClient.getInstance().getNetworkHandler();
        if (net == null) return s;
        for (PlayerListEntry e : net.getPlayerList()) {
            if (e.getProfile().getName().equals(limpio)) {
                UUID id = e.getProfile().getId();
                if (!esYo(id) && Ocultos.oculto(id)) return s.replace(limpio, ANONIMO);
                return s;
            }
        }
        return s;
    }
}
