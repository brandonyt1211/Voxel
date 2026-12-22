#!/usr/bin/env python3
"""Genera VOXEL Connect para NeoForge / Forge desde el código de Fabric pasado a nombres de Mojang (migrateMappings)."""
import os, re, shutil, sys, glob
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def gen(kind, mc, src, neo_ver=None, forge_ver=None, mc_range=None, java=21):
    dst = os.path.join(ROOT, f'{kind}-{mc}'); jd = os.path.join(dst, 'src/main/java/dev/voxel/connect')
    shutil.rmtree(os.path.join(dst, 'src'), ignore_errors=True); os.makedirs(jd)
    for p in glob.glob(os.path.join(src, '*.java')): shutil.copy2(p, jd)
    neo = kind == 'neoforge'
    B = 'net.neoforged.neoforge' if neo else 'net.minecraftforge'
    BUS = 'net.neoforged.neoforge.common.NeoForge.EVENT_BUS' if neo else 'net.minecraftforge.common.MinecraftForge.EVENT_BUS'
    TICK = f'{B}.client.event.ClientTickEvent.Post' if neo else 'net.minecraftforge.event.TickEvent.ClientTickEvent'
    TICKCOND = '' if neo else ' if (ev.phase != net.minecraftforge.event.TickEvent.Phase.END) return;'
    FML = 'net.neoforged.fml.loading.FMLPaths' if neo else 'net.minecraftforge.fml.loading.FMLPaths'
    def ed(name, fn):
        p = os.path.join(jd, name); s = open(p).read(); s = fn(s); open(p, 'w').write(s)
    def vc(s):
        s = re.sub(r'import (static )?net\.fabricmc[^;]*;\n', '', s)
        s = s.replace('import static net.minecraft.commands.Commands.literal;', '')
        s = s.replace('package dev.voxel.connect;', 'package dev.voxel.connect;\nimport static net.minecraft.commands.Commands.argument;\nimport static net.minecraft.commands.Commands.literal;', 1)
        if neo:
            s = s.replace('public final class VoxelConnect implements ClientModInitializer {', '@net.neoforged.fml.common.Mod(value = "voxelconnect", dist = net.neoforged.api.distmarker.Dist.CLIENT)\npublic final class VoxelConnect {\n    static net.neoforged.bus.api.IEventBus MOD_BUS;\n    public VoxelConnect(net.neoforged.bus.api.IEventBus modBus) { MOD_BUS = modBus; onInitializeClient(); }')
        else:
            s = s.replace('public final class VoxelConnect implements ClientModInitializer {', '@net.minecraftforge.fml.common.Mod("voxelconnect")\npublic final class VoxelConnect {\n    static net.minecraftforge.eventbus.api.IEventBus MOD_BUS;\n    public VoxelConnect() { if (net.minecraftforge.fml.loading.FMLEnvironment.dist != net.minecraftforge.api.distmarker.Dist.CLIENT) return; MOD_BUS = net.minecraftforge.fml.javafmlmod.FMLJavaModLoadingContext.get().getModEventBus(); onInitializeClient(); }')
        s = s.replace('    @Override\n    public void onInitializeClient() {', '    public void onInitializeClient() {')
        s = re.sub(r'friendsKey = KeyBindingHelper\.registerKeyBinding\((new KeyMapping\([^;]*\))\);', lambda m: f'friendsKey = {m.group(1)[:-1] if False else m.group(1)};\n        MOD_BUS.addListener(({B}.client.event.RegisterKeyMappingsEvent e) -> e.register(friendsKey));', s)
        s = s.replace('ClientTickEvents.END_CLIENT_TICK.register(c -> {', f'{BUS}.addListener(({TICK} ev) -> {{{TICKCOND} Minecraft c = Minecraft.getInstance();')
        s = s.replace('ClientCommandRegistrationCallback.EVENT.register((d, reg) -> d.register(', f'{BUS}.addListener(({B}.client.event.RegisterClientCommandsEvent ev) -> ev.getDispatcher().register(')
        return s
    ed('VoxelConnect.java', vc)
    def vm(s):
        s = re.sub(r'import net\.fabricmc[^;]*;\n', '', s)
        s = s.replace('ScreenEvents.AFTER_INIT.register((client, screen, w, h) -> {', f'{BUS}.addListener(({B}.client.event.ScreenEvent.Init.Post ev) -> {{\n            Minecraft client = Minecraft.getInstance(); net.minecraft.client.gui.screens.Screen screen = ev.getScreen(); int w = screen.width, h = screen.height;')
        s = s.replace('Screens.getButtons(screen).isEmpty()', 'ev.getListenersList().isEmpty()')
        s = s.replace('Screens.getButtons(screen).add(', 'ev.addListener(')
        s = s.replace('ScreenEvents.afterRender(screen).register((scr, ctx, mx, my, d) -> drawOverlay(', 'OVERLAYS.put(screen, (ctx) -> drawOverlay(')
        s = s.replace('    static void install() {', f'''    private static final java.util.Map<net.minecraft.client.gui.screens.Screen, java.util.function.Consumer<GuiGraphics>> OVERLAYS = java.util.Collections.synchronizedMap(new java.util.WeakHashMap<>());
    static void install() {{
        {BUS}.addListener(({B}.client.event.ScreenEvent.Render.Post ev) -> {{ var o = OVERLAYS.get(ev.getScreen()); if (o != null) o.accept(ev.getGuiGraphics()); }});''')
        return s
    ed('VoxelMenu.java', vm)
    ed('Config.java', lambda s: re.sub(r'import net\.fabricmc[^;]*;\n', '', s).replace('FabricLoader.getInstance().getConfigDir()', f'{FML}.CONFIGDIR.get()'))
    # recursos
    res = os.path.join(dst, 'src/main/resources/META-INF'); os.makedirs(res, exist_ok=True)
    toml = f'''modLoader="javafml"
loaderVersion="[1,)"
license="All-Rights-Reserved"
[[mods]]
modId="voxelconnect"
version="1.0.0"
displayName="VOXEL Connect"
authors="Kenji_Nak"
description=\'\'\'Amigos, mensajes y mundos de VOXEL dentro de Minecraft. No es un producto oficial de Minecraft. No está aprobado ni asociado con Mojang ni Microsoft.\'\'\'
[[dependencies.voxelconnect]]
modId="minecraft"
{"type" if neo else "mandatory"}={'"required"' if neo else 'true'}
versionRange="{mc_range}"
ordering="NONE"
side="CLIENT"
'''
    open(os.path.join(res, 'neoforge.mods.toml' if neo else 'mods.toml'), 'w').write(toml)
    if not neo: open(os.path.join(dst, 'src/main/resources/pack.mcmeta'), 'w').write('{"pack":{"description":"VOXEL Connect","pack_format":15}}')
    # archivos de compilación de NeoForge (ModDevGradle)
    if neo and neo_ver:
        for x in ['gradle', 'gradlew']:
            if not os.path.exists(os.path.join(dst, x)):
                (shutil.copytree if x == 'gradle' else shutil.copy2)(os.path.join(ROOT, 'fabric-1.21.1', x), os.path.join(dst, x))
        open(os.path.join(dst, 'settings.gradle'), 'w').write(f"""pluginManagement {{
    repositories {{
        gradlePluginPortal()
        maven {{ url = 'https://maven.neoforged.net/releases' }}
    }}
}}
rootProject.name = 'voxel-connect-neoforge-{mc}'
""")
        open(os.path.join(dst, 'build.gradle'), 'w').write(f"""plugins {{
    id 'java-library'
    id 'net.neoforged.moddev' version '2.0.151'
}}
version = '1.0.0'
group = 'dev.voxel'
base {{ archivesName = 'voxel-connect-neoforge-{mc}' }}
java.toolchain.languageVersion = JavaLanguageVersion.of({java})
neoForge {{
    version = '{neo_ver}'
    runs {{ client {{ client(); systemProperty 'voxel.api', 'http://localhost:8787/api' }} }}
    mods {{ voxelconnect {{ sourceSet sourceSets.main }} }}
}}
tasks.withType(JavaCompile).configureEach {{ options.encoding = 'UTF-8' }}
""")
        open(os.path.join(dst, 'gradle.properties'), 'w').write('org.gradle.jvmargs=-Xmx3G\norg.gradle.daemon=false\n')
    return dst
if __name__ == '__main__':
    kind, mc, src, rng = sys.argv[1:5]
    print(gen(kind, mc, src, mc_range=rng))
