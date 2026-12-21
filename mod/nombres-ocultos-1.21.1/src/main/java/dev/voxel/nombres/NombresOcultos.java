package dev.voxel.nombres;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.command.argument.EntityArgumentType;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.command.ServerCommandSource;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Collection;
import java.util.List;

public class NombresOcultos implements ModInitializer {
    public static final Logger LOG = LoggerFactory.getLogger("voxel_nombres_ocultos");

    @Override
    public void onInitialize() {
        if (FabricLoader.getInstance().isModLoaded("journeymap")) JourneyMapHook.servidor();
        CommandRegistrationCallback.EVENT.register((d, reg, env) -> registrar(d));
    }

    private static void registrar(CommandDispatcher<ServerCommandSource> d) {
        for (boolean ocultar : new boolean[]{true, false}) {
            String nombre = ocultar ? "ocultarnombre" : "mostrarnombre";
            d.register(CommandManager.literal(nombre)
                    .requires(s -> s.hasPermissionLevel(2))
                    .executes(c -> aplicar(c, List.of(c.getSource().getPlayerOrThrow()), ocultar))
                    .then(CommandManager.argument("jugadores", EntityArgumentType.players())
                            .executes(c -> aplicar(c, EntityArgumentType.getPlayers(c, "jugadores"), ocultar))));
        }
    }

    private static int aplicar(CommandContext<ServerCommandSource> c, Collection<ServerPlayerEntity> ps, boolean ocultar) throws CommandSyntaxException {
        ServerCommandSource src = c.getSource();
        if (!FabricLoader.getInstance().isModLoaded("hiddennames")) {
            src.sendError(Text.literal("Falta el mod Hidden Names en el servidor."));
            return 0;
        }
        for (ServerPlayerEntity p : ps) {
            // el selector "players" de Hidden Names no acepta UUID: va por nombre (o @a[name=...] si tiene caracteres raros)
            String n = p.getGameProfile().getName();
            String obj = n.matches("[A-Za-z0-9_]{1,16}") ? n : "@a[name=\"" + n.replace("\"", "") + "\",limit=1]";
            src.getServer().getCommandManager().executeWithPrefix(src, "hiddennames nameplateVisible " + obj + " " + (!ocultar));
        }
        // (el comando de Hidden Names se ejecuta en cola, justo después de este; si falla, su error sale en el chat)
        String quien = ps.size() == 1 ? ps.iterator().next().getName().getString() : ps.size() + " jugadores";
        src.sendFeedback(() -> Text.literal((ocultar ? "🙈 Nombre oculto: " : "👀 Nombre visible: ") + quien
                + (ocultar ? " (sobre la cabeza, en JourneyMap y en el chat de voz)" : "")), true);
        return ps.size();
    }
}
