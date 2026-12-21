package dev.voxel.nombres;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.Map;
import java.util.UUID;

/** Lee el estado de Hidden Names (github.pitbox46.hiddennames) sin depender de su código al compilar. */
public final class Ocultos {
    private static boolean listo, roto;
    private static Field data;
    private static Method getAnimation, isHidden;

    private Ocultos() {}

    private static synchronized boolean preparar() {
        if (listo) return true;
        if (roto) return false;
        try {
            Class<?> nd = Class.forName("github.pitbox46.hiddennames.data.NameData");
            data = nd.getField("DATA");
            getAnimation = nd.getMethod("getAnimation");
            isHidden = Class.forName("github.pitbox46.hiddennames.data.Animation").getMethod("isHidden");
            listo = true;
        } catch (Throwable t) {
            roto = true;
            NombresOcultos.LOG.warn("[VOXEL Nombres Ocultos] No encontré Hidden Names: {}", t.toString());
        }
        return listo;
    }

    /** true si Hidden Names tiene a este jugador como oculto. */
    public static boolean oculto(UUID id) {
        if (id == null || !preparar()) return false;
        try {
            Map<?, ?> m = (Map<?, ?>) data.get(null);
            if (!m.containsKey(id)) return false; // su get() inventa un dato de error si no existe
            Object anim = getAnimation.invoke(m.get(id));
            return anim != null && (Boolean) isHidden.invoke(anim);
        } catch (Throwable t) {
            return false;
        }
    }

    public static UUID uuid(Object o) {
        if (o instanceof UUID u) return u;
        try { return o == null ? null : UUID.fromString(o.toString()); } catch (IllegalArgumentException e) { return null; }
    }
}
