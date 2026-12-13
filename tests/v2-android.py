# The generated Android project must launch an activity that registers K1Native.
#
# `npx cap add android` derives the Java package from capacitor.config.json, and the manifest names the
# launcher activity relative to that package (`.MainActivity`). If the packaging step writes its own
# MainActivity somewhere else, the class exists in the APK but Android never runs it - the app then
# says "K1Native plugin is not implemented on android" for every native call. A DEX check cannot see
# that, so these checks resolve the activity exactly the way Android does.
#
# Needs: node on PATH. No Android SDK.
import json
import os
import re
import shutil
import subprocess
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join('scripts', 'prepare-android.mjs')
PROD_ID = 'com.joyanto.k1agent'
BETA_ID = 'com.joyanto.k1agent.beta'

FAILS = []


def check(name, cond, detail=''):
    if cond:
        print('PASS', name)
    else:
        print('FAIL', name, detail)
        FAILS.append(name)


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def node(cwd, env_extra=None):
    env = dict(os.environ)
    env.update(env_extra or {})
    return subprocess.run(['node', os.path.join(ROOT, SCRIPT)], cwd=cwd, env=env, capture_output=True, text=True)


def project(base, app_id=PROD_ID):
    """The shape `npx cap add android` leaves behind for a given appId."""
    app = os.path.join(base, 'android', 'app')
    main = os.path.join(app, 'src', 'main')
    pkg_dir = os.path.join(main, 'java', *app_id.split('.'))
    os.makedirs(pkg_dir)
    os.makedirs(os.path.join(main, 'res', 'values'))
    os.makedirs(os.path.join(main, 'res', 'drawable'))
    os.makedirs(os.path.join(main, 'assets'))
    os.makedirs(os.path.join(base, 'www', 'js'))
    shutil.copytree(os.path.join(ROOT, 'native'), os.path.join(base, 'native'))
    shutil.copytree(os.path.join(ROOT, 'assets'), os.path.join(base, 'assets'))
    shutil.copy(os.path.join(ROOT, 'capacitor.config.json'), os.path.join(base, 'capacitor.config.json'))
    with open(os.path.join(base, 'package.json'), 'w', encoding='utf-8') as f:
        json.dump({'name': 'k1-agent', 'version': '2.0.0'}, f)
    with open(os.path.join(pkg_dir, 'MainActivity.java'), 'w', encoding='utf-8') as f:
        f.write('package %s;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n' % app_id)
    with open(os.path.join(app, 'build.gradle'), 'w', encoding='utf-8') as f:
        f.write('''android {
    namespace "%s"
    defaultConfig {
        applicationId "%s"
        versionCode 1
        versionName "1.0.0"
    }
    buildTypes {
        release {
            minifyEnabled false
        }
    }
}
dependencies {
    implementation "androidx.appcompat:appcompat:1.6.1"
}
''' % (app_id, app_id))
    with open(os.path.join(main, 'AndroidManifest.xml'), 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="%s">
    <application android:allowBackup="true" android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
</manifest>
''' % app_id)
    with open(os.path.join(main, 'res', 'values', 'strings.xml'), 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">K1</string>
    <string name="title_activity_main">K1</string>
    <string name="package_name">%s</string>
    <string name="custom_url_scheme">%s</string>
</resources>
''' % (app_id, app_id))
    with open(os.path.join(main, 'res', 'values', 'styles.xml'), 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
    </style>
</resources>
''')
    with open(os.path.join(main, 'res', 'drawable', 'splash.png'), 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
    with open(os.path.join(main, 'assets', 'capacitor.config.json'), 'w', encoding='utf-8') as f:
        json.dump({'appId': app_id, 'appName': 'K1', 'webDir': 'www'}, f)
    return base


def launched_activity(base):
    """The class Android starts: the manifest name resolved against the Gradle namespace."""
    manifest = read(os.path.join(base, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'))
    gradle = read(os.path.join(base, 'android', 'app', 'build.gradle'))
    ns = re.search(r'namespace\s*=?\s*"([^"]+)"', gradle).group(1)
    name = re.search(r'<activity[^>]*android:name="([^"]+)"', manifest).group(1)
    return ns + name if name.startswith('.') else name, ns


def activity_source(base, fqn):
    path = os.path.join(base, 'android', 'app', 'src', 'main', 'java', *fqn.split('.')) + '.java'
    return path, (read(path) if os.path.exists(path) else None)


def all_main_activities(base):
    java = os.path.join(base, 'android', 'app', 'src', 'main', 'java')
    return [os.path.join(d, f) for d, _s, fs in os.walk(java) for f in fs if f == 'MainActivity.java']


def version_code(base):
    return int(re.search(r'versionCode\s+(\d+)', read(os.path.join(base, 'android', 'app', 'build.gradle'))).group(1))


tmp = tempfile.mkdtemp(prefix='k1-android-')
try:
    # 1. production: the launcher activity is the one that registers the plugin
    p1 = project(os.path.join(tmp, 'prod'))
    r = node(p1, {'APP_VERSION': '2.0.0'})
    check('production build succeeds', r.returncode == 0, (r.stdout + r.stderr)[-300:])
    fqn, ns = launched_activity(p1)
    check('launcher activity is in the namespace', fqn == ns + '.MainActivity', fqn)
    path, src = activity_source(p1, fqn)
    check('launcher activity exists', src is not None, path)
    check('launcher activity registers K1Native', src is not None and 'registerPlugin(K1NativePlugin.class)' in src)
    check('one MainActivity only', len(all_main_activities(p1)) == 1, all_main_activities(p1))
    gradle = read(os.path.join(p1, 'android', 'app', 'build.gradle'))
    check('production applicationId', 'applicationId "com.joyanto.k1agent"' in gradle)
    check('production versionCode', version_code(p1) == 2000000, version_code(p1))
    manifest = read(os.path.join(p1, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'))
    check('service is fully qualified', 'android:name="com.joyanto.k1agent.K1WorkService"' in manifest, manifest[-400:])
    check('local http servers allowed', 'android:usesCleartextTraffic="true"' in manifest, manifest[:400])
    # K1CameraActivity extends AppCompatActivity (CameraX needs a LifecycleOwner), and an
    # AppCompatActivity inflates with a plain system theme only by throwing IllegalStateException
    # at setContentView. This is cheaper than launching an emulator, and it is the exact crash.
    cam = re.search(r'<activity[^>]*android:name="[^"]*K1CameraActivity"[^>]*>', manifest)
    camtheme = re.search(r'android:theme="([^"]+)"', cam.group(0)) if cam else None
    camsrc = os.path.join(p1, 'android', 'app', 'src', 'main', 'java', 'com', 'joyanto', 'k1agent', 'K1CameraActivity.java')
    camcode = read(camsrc) if os.path.exists(camsrc) else ''
    check('camera activity declared', cam is not None)
    check('camera activity uses an AppCompat theme',
          bool(camtheme) and 'AppCompat' in camtheme.group(1), camtheme and camtheme.group(1))
    if 'AppCompatActivity' in camcode:
        check('AppCompat camera activity is not exported', 'android:exported="false"' in cam.group(0), cam.group(0)[:300])
    for helper in ('K1Git', 'K1Remote', 'K1WorkService'):
        jav = os.path.join(p1, 'android', 'app', 'src', 'main', 'java', 'com', 'joyanto', 'k1agent', helper + '.java')
        check(helper + ' next to the activity', os.path.exists(jav))
        if os.path.exists(jav):
            check(helper + ' package matches', read(jav).startswith('package com.joyanto.k1agent;'), read(jav)[:40])

    # 2. beta marker: same Java package, different application id, beta version code
    p2 = project(os.path.join(tmp, 'beta'))
    with open(os.path.join(p2, 'k1-beta.json'), 'w', encoding='utf-8') as f:
        json.dump({'appId': BETA_ID, 'appName': 'K1 Beta', 'version': '2.0.0-beta.2'}, f)
    r = node(p2, {'APP_VERSION': '2.0.0-beta.2'})
    check('beta build succeeds', r.returncode == 0, (r.stdout + r.stderr)[-300:])
    fqn2, ns2 = launched_activity(p2)
    check('beta keeps the production namespace', ns2 == PROD_ID, ns2)
    path2, src2 = activity_source(p2, fqn2)
    check('beta launcher registers K1Native', src2 is not None and 'registerPlugin(K1NativePlugin.class)' in src2)
    check('beta has one MainActivity', len(all_main_activities(p2)) == 1, all_main_activities(p2))
    g2 = read(os.path.join(p2, 'android', 'app', 'build.gradle'))
    check('beta applicationId', 'applicationId "%s"' % BETA_ID in g2, g2[:200])
    check('beta versionName', 'versionName "2.0.0-beta.2"' in g2)
    check('beta versionCode', version_code(p2) == 2000002, version_code(p2))
    check('beta label', 'K1 Beta' in read(os.path.join(p2, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml')))

    # 3. the failure that shipped: a second MainActivity in another package must not survive
    p3 = project(os.path.join(tmp, 'stale'))
    stale_dir = os.path.join(p3, 'android', 'app', 'src', 'main', 'java', 'com', 'joyanto', 'k1agent', 'beta')
    os.makedirs(stale_dir)
    with open(os.path.join(stale_dir, 'MainActivity.java'), 'w', encoding='utf-8') as f:
        f.write('package com.joyanto.k1agent.beta;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n')
    node(p3, {'APP_VERSION': '2.0.0'})
    left = all_main_activities(p3)
    check('stale MainActivity removed', len(left) == 1, left)
    check('kept MainActivity is the launcher', os.path.basename(os.path.dirname(left[0])) == 'k1agent', left[0])
    check('kept MainActivity registers', 'registerPlugin(K1NativePlugin.class)' in read(left[0]))

    # 4. a project generated with a different package than the config must stop the build, not ship
    p4 = project(os.path.join(tmp, 'mismatch'), app_id=BETA_ID)
    shutil.copy(os.path.join(ROOT, 'capacitor.config.json'), os.path.join(p4, 'capacitor.config.json'))
    r4 = node(p4, {'APP_VERSION': '2.0.0'})
    check('package mismatch fails the build', r4.returncode != 0, r4.returncode)
    check('mismatch message is actionable', 'npx cap add android' in (r4.stdout + r4.stderr), r4.stderr[-200:])

    # 5. the name the JS asks for is the name the plugin registers, exactly
    plugin = read(os.path.join(ROOT, 'native', 'K1NativePlugin.java'))
    js = read(os.path.join(ROOT, 'www', 'js', 'native.js'))
    check('plugin name in the annotation', '@CapacitorPlugin(name = "K1Native"' in plugin)
    check('plugin name in the JS', "registerPlugin('K1Native')" in js)
    check('ping exists for diagnostics', 'public void ping(PluginCall call)' in plugin)

    # 6. a manifest stamped with the beta package as its launcher is repointed at the class that exists.
    # This is the shape that shipped 2.0.0-beta: the activity name was fully qualified to a package
    # whose MainActivity never registered K1Native, so the device saw an empty bridge.
    p6 = project(os.path.join(tmp, 'stamped'))
    mf6 = os.path.join(p6, 'android', 'app', 'src', 'main', 'AndroidManifest.xml')
    with open(mf6, 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="%s">
    <application android:allowBackup="true" android:label="@string/app_name">
        <activity android:name="%s.MainActivity" android:exported="true"></activity>
    </application>
</manifest>
''' % (PROD_ID, BETA_ID))
    r6 = node(p6, {'APP_VERSION': '2.0.0'})
    check('stamped launcher build succeeds', r6.returncode == 0, (r6.stdout + r6.stderr)[-300:])
    fqn6, _ns6 = launched_activity(p6)
    check('stamped launcher repointed to the real class', fqn6 == PROD_ID + '.MainActivity', fqn6)
    _p6, src6 = activity_source(p6, fqn6)
    check('repointed launcher registers K1Native', src6 is not None and 'registerPlugin(K1NativePlugin.class)' in src6)

    # 7. the version code never goes backwards and never collides with a patch release
    codes = {}
    for ver in ('1.55.0', '2.0.0', '2.0.0-beta', '2.0.0-beta.2', '2.0.1', '2.1.0'):
        pv = project(os.path.join(tmp, 'v' + ver.replace('.', '_')), app_id=PROD_ID)
        node(pv, {'APP_VERSION': ver})
        codes[ver] = version_code(pv)
    check('version codes rise with the version', codes['1.55.0'] < codes['2.0.0'] < codes['2.0.1'] < codes['2.1.0'], codes)
    # A beta only ever updates another beta of the same base (own application id, own key), so the
    # counter just has to rise and stay inside the patch band, below the next minor.
    check('beta counter rises', codes['2.0.0'] < codes['2.0.0-beta.2'], codes)
    check('beta counter stays below the next minor', codes['2.0.0-beta.2'] < codes['2.1.0'], codes)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print('')
print('%d checks, %d failed' % (0, len(FAILS)) if FAILS else 'RESULT PASS')
raise SystemExit(1 if FAILS else 0)
