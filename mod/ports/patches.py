"""Cambios de API de Minecraft por versión, aplicados sobre la base 1.21.1."""
import re, glob, os
def vt(v): return tuple(int(x) for x in v.split('.'))
def edit(d, fn):
    for p in glob.glob(os.path.join(d, '*.java')):
        s = open(p).read(); n = fn(s, os.path.basename(p))
        if n != s: open(p, 'w').write(n)
def old_packages(s, f):  # hasta 1.20.2
    return s.replace('net.minecraft.util.NetworkUtils', 'net.minecraft.client.util.NetworkUtils').replace('net.minecraft.client.gui.screen.multiplayer.ConnectScreen', 'net.minecraft.client.gui.screen.ConnectScreen')
def connect5(s, f):      # hasta 1.20.4: sin CookieStorage
    return re.sub(r'(ConnectScreen\.connect\([^;]*?), false, null\)', r'\1, false)', s)
def events_records(s, f):  # 1.21.5+: ClickEvent/HoverEvent son records
    s = re.sub(r'new ClickEvent\(ClickEvent\.Action\.RUN_COMMAND, ([^)]*)\)', r'new ClickEvent.RunCommand(\1)', s)
    s = re.sub(r'new ClickEvent\(ClickEvent\.Action\.OPEN_URL, ([^)]*)\)', r'new ClickEvent.OpenUrl(java.net.URI.create(\1))', s)
    s = re.sub(r'new HoverEvent\(HoverEvent\.Action\.SHOW_TEXT, ', r'new HoverEvent.ShowText(', s)
    return s
def disconnect_new(s, f):  # 1.21.6+
    s = s.replace('mc.world.disconnect(); mc.disconnect();', 'mc.world.disconnect(Text.literal("VOXEL")); mc.disconnect(new TitleScreen(), false);')
    s = s.replace('getGameVersion().getName()', 'getGameVersion().name()')
    if 'Text.literal("VOXEL")' in s and 'import net.minecraft.text.Text;' not in s: s = s.replace('package dev.voxel.connect;', 'package dev.voxel.connect;\nimport net.minecraft.text.Text;', 1)
    return s
def input_records(s, f):  # 1.21.9+: KeyInput / Click, categorías de teclas, sesión
    s = s.replace('public boolean keyPressed(int key, int scan, int mods) {', 'public boolean keyPressed(net.minecraft.client.input.KeyInput input) {\n        int key = input.key();')
    s = s.replace('return super.keyPressed(key, scan, mods);', 'return super.keyPressed(input);')
    s = s.replace('public boolean mouseClicked(double mx, double my, int button) {\n        if (super.mouseClicked(mx, my, button)) return true;', 'public boolean mouseClicked(net.minecraft.client.gui.Click click, boolean dbl) {\n        if (super.mouseClicked(click, dbl)) return true;\n        double mx = click.x(), my = click.y();')
    s = s.replace('"category.voxelconnect")', 'KeyBinding.Category.create(net.minecraft.util.Identifier.of("voxelconnect", "main")))')
    s = s.replace('s.getAccountType() != Session.AccountType.MSA || s.getUuidOrNull() == null', 's.getUuidOrNull() == null')
    s = s.replace('mc.getSessionService().joinServer(', 'mc.getApiServices().sessionService().joinServer(')
    return s
def argb_colors(s, f):  # 1.21.6+: los colores de texto necesitan alfa (si no, el texto sale invisible)
    s = re.sub(r'\b0x([0-9A-Fa-f]{6})\b', r'0xFF\1', s)
    s = s.replace('st.withColor(GREEN)', 'st.withColor(GREEN & 0xFFFFFF)')
    return s
def apply(mc, d):
    v = vt(mc)
    if v <= (1, 20, 2): edit(d, old_packages)
    if v <= (1, 20, 4): edit(d, connect5)
    if v >= (1, 21, 5): edit(d, events_records)
    if v >= (1, 21, 6): edit(d, disconnect_new); edit(d, argb_colors)
    if v >= (1, 21, 9): edit(d, input_records)
