package dev.voxel.nombres.mixin.voicechat;

import dev.voxel.nombres.NombresOcultosClient;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;

/** Simple Voice Chat escribe el nombre con Text.literal(nombre): si está oculto, sale "???". */
@Pseudo
@Mixin(targets = "de.maxhenkel.voicechat.gui.volume.PlayerVolumeEntry", remap = false)
public abstract class PlayerVolumeEntryMixin {
    @ModifyArg(method = "*", at = @At(value = "INVOKE", target = "Lnet/minecraft/text/Text;literal(Ljava/lang/String;)Lnet/minecraft/text/MutableText;", remap = true), require = 0)
    private String voxel$tapar(String s) {
        return NombresOcultosClient.tapar(s);
    }
}
