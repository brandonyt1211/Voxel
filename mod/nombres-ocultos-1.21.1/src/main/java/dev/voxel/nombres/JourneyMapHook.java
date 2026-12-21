package dev.voxel.nombres;

import java.lang.ref.WeakReference;
import java.lang.reflect.Method;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Predicate;

/** Se engancha a los eventos de la API de JourneyMap por reflexión (si JourneyMap no está, no hace nada). */
final class JourneyMapHook {
    private JourneyMapHook() {}

    private static Object evento(String registro, String campo) throws Exception {
        return Class.forName(registro).getField(campo).get(null);
    }

    private static void suscribir(Object event, Consumer<Object> c) throws Exception {
        Method sub = event.getClass().getMethod("subscribe", String.class, Consumer.class);
        sub.setAccessible(true);
        sub.invoke(event, "voxel_nombres_ocultos", c);
    }

    /** Cliente: quita del minimapa y del mapa grande a los jugadores ocultos (menos a uno mismo). */
    static void cliente(Predicate<UUID> esYo) {
        try {
            Object ev = evento("journeymap.api.v2.common.event.ClientEventRegistry", "ENTITY_RADAR_UPDATE_EVENT");
            suscribir(ev, e -> {
                try {
                    if (!"PLAYER".equals(String.valueOf(e.getClass().getMethod("getType").invoke(e)))) return;
                    Object w = e.getClass().getMethod("getWrappedEntity").invoke(e);
                    UUID id = null;
                    Object ref = w.getClass().getMethod("getEntityRef").invoke(w);
                    if (ref instanceof WeakReference<?> r && r.get() instanceof net.minecraft.entity.Entity ent) id = ent.getUuid();
                    if (id == null) id = Ocultos.uuid(w.getClass().getMethod("getEntityId").invoke(w));
                    if (id == null || esYo.test(id) || !Ocultos.oculto(id)) return;
                    w.getClass().getMethod("setDisable", boolean.class).invoke(w, true);
                    try { e.getClass().getMethod("cancel").invoke(e); } catch (Throwable ignored) {}
                } catch (Throwable ignored) {}
            });
            NombresOcultos.LOG.info("[VOXEL Nombres Ocultos] JourneyMap (cliente) conectado.");
        } catch (Throwable t) {
            NombresOcultos.LOG.warn("[VOXEL Nombres Ocultos] No pude conectar con JourneyMap (cliente): {}", t.toString());
        }
    }

    /** Servidor: JourneyMap no envía la posición de los ocultos a nadie (radar de jugadores lejanos). */
    static void servidor() {
        try {
            Object ev = evento("journeymap.api.v2.common.event.ServerEventRegistry", "PLAYER_RADAR_UPDATE_EVENT");
            suscribir(ev, e -> {
                try {
                    if (!"UPDATE".equals(String.valueOf(e.getClass().getMethod("getAction").invoke(e)))) return;
                    UUID id = Ocultos.uuid(e.getClass().getMethod("getRemoteId").invoke(e));
                    if (Ocultos.oculto(id)) e.getClass().getMethod("setVisible", boolean.class).invoke(e, false);
                } catch (Throwable ignored) {}
            });
            NombresOcultos.LOG.info("[VOXEL Nombres Ocultos] JourneyMap (servidor) conectado.");
        } catch (ClassNotFoundException | NoSuchFieldException t) {
            NombresOcultos.LOG.info("[VOXEL Nombres Ocultos] Este JourneyMap no tiene eventos de servidor; basta con el mod en los clientes.");
        } catch (Throwable t) {
            NombresOcultos.LOG.warn("[VOXEL Nombres Ocultos] No pude conectar con JourneyMap (servidor): {}", t.toString());
        }
    }
}
