#!/usr/bin/env python3
"""Crea mod/fabric-<mc> a partir de la base 1.21.1 y aplica los cambios de API de cada versión."""
import os, re, shutil, sys, glob, subprocess
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# mc: (yarn, fabric-api, java, rango de minecraft en fabric.mod.json)
T = {
 '1.19.4':  ('1.19.4+build.2',  '0.87.2+1.19.4',  17, '>=1.19.3 <1.20'),
 '1.20.2':  ('1.20.2+build.4',  '0.91.6+1.20.2',  17, '1.20.2'),
 '1.20.4':  ('1.20.4+build.3',  '0.97.3+1.20.4',  17, '>=1.20.3 <1.20.5'),
 '1.20.6':  ('1.20.6+build.3',  '0.100.8+1.20.6', 21, '>=1.20.5 <1.21'),
 '1.21.1':  ('1.21.1+build.3',  '0.116.19+1.21.1',21, '>=1.21 <1.21.2'),
 '1.21.3':  ('1.21.3+build.2',  '0.114.1+1.21.3', 21, '>=1.21.2 <1.21.4'),
 '1.21.4':  ('1.21.4+build.8',  '0.119.4+1.21.4', 21, '1.21.4'),
 '1.21.5':  ('1.21.5+build.1',  '0.128.2+1.21.5', 21, '1.21.5'),
 '1.21.8':  ('1.21.8+build.1',  '0.136.1+1.21.8', 21, '>=1.21.6 <1.21.9'),
 '1.21.10': ('1.21.10+build.3', '0.138.4+1.21.10',21, '>=1.21.9 <1.21.11'),
 '1.21.11': ('1.21.11+build.6', '0.141.7+1.21.11',21, '1.21.11'),
}
def make(mc):
    yarn, api, java, rng = T[mc]
    base = os.path.join(ROOT, 'fabric-1.21.1'); dst = os.path.join(ROOT, 'fabric-' + mc)
    if mc != '1.21.1':
        if os.path.exists(dst):
            for x in ['src']: shutil.rmtree(os.path.join(dst, x), ignore_errors=True)
        os.makedirs(dst, exist_ok=True)
        for x in ['build.gradle', 'gradle.properties', 'gradlew', 'gradlew.bat', 'settings.gradle']: shutil.copy2(os.path.join(base, x), os.path.join(dst, x))
        if not os.path.exists(os.path.join(dst, 'gradle')): shutil.copytree(os.path.join(base, 'gradle'), os.path.join(dst, 'gradle'))
        shutil.copytree(os.path.join(base, 'src'), os.path.join(dst, 'src'))
    p = os.path.join(dst, 'gradle.properties'); s = open(p).read()
    s = re.sub(r'minecraft_version=.*', 'minecraft_version=' + mc, s); s = re.sub(r'yarn_mappings=.*', 'yarn_mappings=' + yarn, s); s = re.sub(r'fabric_version=.*', 'fabric_version=' + api, s)
    open(p, 'w').write(s)
    p = os.path.join(dst, 'build.gradle'); s = open(p).read()
    if mc in ('1.21.11',): s = re.sub(r"id 'fabric-loom' version '[^']*'", "id 'fabric-loom' version '1.13.6'", s)
    s = re.sub(r'release = \d+', 'release = %d' % java, s); s = re.sub(r'VERSION_\d+', 'VERSION_%d' % java, s); s = s.replace(", '-Dvoxel.devScreen=true'", '')
    open(p, 'w').write(s)
    p = os.path.join(dst, 'src/main/resources/fabric.mod.json'); s = open(p).read()
    s = re.sub(r'"minecraft": "[^"]*"', '"minecraft": "%s"' % rng, s); open(p, 'w').write(s)
    sys.path.insert(0, os.path.join(ROOT, 'ports')); import patches
    if mc != '1.21.1': patches.apply(mc, os.path.join(dst, 'src/main/java/dev/voxel/connect'))
    return dst
if __name__ == '__main__':
    for mc in sys.argv[1:]: print(make(mc))
