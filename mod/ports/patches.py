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
def pre1202(s, f):  # antes de 1.20.2: ServerInfo(boolean), sesión antigua, scroll de 3 valores, fondo manual
    s = s.replace('ServerInfo.ServerType.LAN', 'true').replace('ServerInfo.ServerType.OTHER', 'false')
    s = s.replace('net.minecraft.client.session.Session', 'net.minecraft.client.util.Session')
    s = s.replace('joinServer(s.getUuidOrNull(), s.getAccessToken(), serverId)', 'joinServer(s.getProfile(), s.getAccessToken(), serverId)')
    s = s.replace('mouseScrolled(double mx, double my, double h, double v)', 'mouseScrolled(double mx, double my, double v)')
    s = re.sub(r'(public void render\(DrawContext ctx, int mx, int my, float \w+\) \{)(\s*)super\.render', r'\1\2renderBackground(ctx);\2super.render', s)
    s = s.replace('boolean pause = screen instanceof GameMenuScreen gm && gm.shouldShowMenu();', 'boolean pause = screen instanceof GameMenuScreen && !Screens.getButtons(screen).isEmpty();')
    return s
def matrix(s, f):  # antes de 1.20: sin DrawContext (MatrixStack + DrawableHelper)
    s = s.replace('import net.minecraft.client.gui.DrawContext;', 'import net.minecraft.client.util.math.MatrixStack;\nimport net.minecraft.client.gui.DrawableHelper;')
    s = re.sub(r'\bDrawContext\b', 'MatrixStack', s)
    s = re.sub(r'ctx\.drawTextWithShadow\(([\w.]+), ', r'\1.drawWithShadow(ctx, ', s)
    s = re.sub(r'ctx\.drawText\(([\w.]+), (.*?), false\);', r'\1.draw(ctx, \2);', s)
    s = s.replace('ctx.fill(', 'DrawableHelper.fill(ctx, ')
    s = re.sub(r'ctx\.drawCenteredTextWithShadow\(([\w.]+), ', r'DrawableHelper.drawCenteredTextWithShadow(ctx, \1, ', s)
    if 'MatrixStack' in s and 'import net.minecraft.client.util.math.MatrixStack;' not in s:
        s = s.replace('package dev.voxel.connect;', 'package dev.voxel.connect;\nimport net.minecraft.client.util.math.MatrixStack;\nimport net.minecraft.client.gui.DrawableHelper;', 1)
    return s
def apply(mc, d):
    v = vt(mc)
    if v < (1, 20, 2): edit(d, pre1202)
    if v < (1, 20): edit(d, matrix)
    if v <= (1, 20, 2): edit(d, old_packages)
    if v <= (1, 20, 4): edit(d, connect5)
    if v >= (1, 21, 5): edit(d, events_records)
    if v >= (1, 21, 6): edit(d, disconnect_new); edit(d, argb_colors)
    if v >= (1, 21, 9): edit(d, input_records)
    if v < (1, 20): edit(d, lambda s, f: re.sub(r'(ConnectScreen\.connect\([^;]*?\)), false\)', r'\1)', s))
