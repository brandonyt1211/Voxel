package dev.voxel.nombres.mixin.voicechat;

import dev.voxel.nombres.NombresOcultosClient;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;

/** Que buscar el nombre real en "Ajustar volumen" no delate al jugador oculto. */
@Pseudo
@Mixin(targets = "de.maxhenkel.voicechat.gui.volume.AdjustVolumeList", remap = false)
public abstract class AdjustVolumeListMixin {
    @ModifyArg(method = "*", at = @At(value = "INVOKE", target = "Lde/maxhenkel/voicechat/gui/volume/AdjustVolumeList;matchesFilter(Ljava/lang/String;)Z"), require = 0)
    private String voxel$tapar(String s) {
        return NombresOcultosClient.tapar(s);
    }
}
