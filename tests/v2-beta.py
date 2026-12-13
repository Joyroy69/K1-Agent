# The beta build: its own application id, name and version, and never a pointer at the production APK.
#
# Part 1 runs the two packaging scripts on a throw-away project, so the rules that decide whether
# two builds can share a phone are exercised without an Android SDK.
# Part 2 serves a beta-marked copy of the app and checks Settings > About.
#
# Needs: node on PATH. Part 2 needs nothing else (it starts its own server on port 4021).
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SPEC = os.path.join('scripts', 'prepare-beta.mjs')
ANDROID_SPEC = os.path.join('scripts', 'prepare-android.mjs')
BETA_ID = 'com.joyanto.k1agent.beta'
PORT = 4021

FAILS = []


def check(name, cond, detail=''):
    if cond:
        print('PASS', name)
    else:
        print('FAIL', name, detail)
        FAILS.append(name)


def node(script, cwd, env_extra=None):
    env = dict(os.environ)
    env.update(env_extra or {})
    r = subprocess.run(['node', os.path.join(ROOT, script)], cwd=cwd, env=env,
                       capture_output=True, text=True)
    if r.returncode != 0:
        print('script failed:', script, r.stdout, r.stderr)
    return r


def fake_project(base, android=True):
    """A minimal stand-in for the repository: the three files prepare-beta reads, and an Android
    project skeleton shaped like what `npx cap add android` produces."""
    os.makedirs(os.path.join(base, 'www', 'js'))
    for name in ('capacitor.config.json', 'package.json'):
        shutil.copy(os.path.join(ROOT, name), os.path.join(base, name))
    shutil.copy(os.path.join(ROOT, 'www', 'js', 'config.js'), os.path.join(base, 'www', 'js', 'config.js'))
    if not android:
        return
    # prepare-android copies these two in, so the stand-in needs them too
    shutil.copytree(os.path.join(ROOT, 'native'), os.path.join(base, 'native'))
    shutil.copytree(os.path.join(ROOT, 'assets'), os.path.join(base, 'assets'))
    app = os.path.join(base, 'android', 'app', 'src', 'main')
    os.makedirs(os.path.join(app, 'res', 'values'))
    os.makedirs(os.path.join(app, 'res', 'drawable'))
    os.makedirs(os.path.join(app, 'assets'))
    os.makedirs(os.path.join(base, 'android', 'app'), exist_ok=True)
    with open(os.path.join(base, 'android', 'app', 'build.gradle'), 'w', encoding='utf-8') as f:
        f.write('''android {
    namespace "com.joyanto.k1agent"
    defaultConfig {
        applicationId "com.joyanto.k1agent"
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
''')
    with open(os.path.join(app, 'AndroidManifest.xml'), 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.joyanto.k1agent">
    <application android:allowBackup="true" android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true"></activity>
    </application>
</manifest>
''')
    with open(os.path.join(app, 'res', 'values', 'strings.xml'), 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">K1</string>
    <string name="title_activity_main">K1</string>
    <string name="package_name">com.joyanto.k1agent</string>
    <string name="custom_url_scheme">com.joyanto.k1agent</string>
</resources>
''')
    with open(os.path.join(app, 'res', 'values', 'styles.xml'), 'w', encoding='utf-8') as f:
        f.write('''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
    </style>
</resources>
''')
    with open(os.path.join(app, 'res', 'drawable', 'splash.png'), 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
    with open(os.path.join(app, 'assets', 'capacitor.config.json'), 'w', encoding='utf-8') as f:
        json.dump({'appId': 'com.joyanto.k1agent', 'appName': 'K1', 'webDir': 'www'}, f)


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


# ---- part 1: packaging ---------------------------------------------------------------------------
tmp = tempfile.mkdtemp(prefix='k1-beta-')
try:
    proj = os.path.join(tmp, 'beta')
    fake_project(proj)
    r = node(SPEC, proj)
    check('prepare-beta runs', r.returncode == 0, r.stderr.strip()[:200])

    cfg = read(os.path.join(proj, 'www', 'js', 'config.js'))
    check('beta app name', "APP_NAME = 'K1 Beta'" in cfg, cfg[:160])
    check('beta version', "APP_VERSION = '2.0.0-beta'" in cfg)
    check('beta update channel', "UPDATE_CHANNEL = 'beta'" in cfg)

    # The Gradle namespace is taken from capacitor.config.json when the Android project is created,
    # and the manifest resolves .MainActivity against it, so the config must keep the production id.
    cap = json.loads(read(os.path.join(proj, 'capacitor.config.json')))
    check('capacitor config stays production', cap.get('appId') == 'com.joyanto.k1agent', cap.get('appId'))
    check('capacitor name stays production', cap.get('appName') == 'K1', cap.get('appName'))
    marker = json.loads(read(os.path.join(proj, 'k1-beta.json')))
    check('beta marker appId', marker.get('appId') == BETA_ID, marker)
    check('beta marker appName', marker.get('appName') == 'K1 Beta', marker)

    r = node(ANDROID_SPEC, proj, {'APP_VERSION': '2.0.0-beta.2'})
    check('prepare-android runs', r.returncode == 0, r.stderr.strip()[:200])

    gradle = read(os.path.join(proj, 'android', 'app', 'build.gradle'))
    check('gradle applicationId', 'applicationId "%s"' % BETA_ID in gradle)
    check('gradle namespace stays production', 'namespace "com.joyanto.k1agent"' in gradle, gradle[:200])
    check('gradle versionName', 'versionName "2.0.0-beta.2"' in gradle)
    check('gradle versionCode counts the beta', 'versionCode 2000002' in gradle, gradle[:200])

    java_base = os.path.join(proj, 'android', 'app', 'src', 'main', 'java')
    activity_path = os.path.join(java_base, 'com', 'joyanto', 'k1agent', 'MainActivity.java')
    activity = read(activity_path)
    check('MainActivity in the namespace package', 'package com.joyanto.k1agent;' in activity, activity[:120])
    check('MainActivity registers the plugin', 'registerPlugin(K1NativePlugin.class)' in activity)
    mains = [os.path.join(d, f) for d, _s, fs in os.walk(java_base) for f in fs if f == 'MainActivity.java']
    check('exactly one MainActivity', len(mains) == 1, mains)

    strings = read(os.path.join(proj, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'))
    check('launcher name', '<string name="app_name">K1 Beta</string>' in strings, strings)
    check('launcher package_name', '<string name="package_name">%s</string>' % BETA_ID in strings)
    check('launcher url scheme', '<string name="custom_url_scheme">%s</string>' % BETA_ID in strings)

    synced = json.loads(read(os.path.join(proj, 'android', 'app', 'src', 'main', 'assets', 'capacitor.config.json')))
    check('synced config appId', synced.get('appId') == BETA_ID, synced.get('appId'))
    check('synced config appName', synced.get('appName') == 'K1 Beta', synced.get('appName'))

    # the production path must be untouched by all of the above
    plain = os.path.join(tmp, 'plain')
    fake_project(plain)
    node(ANDROID_SPEC, plain, {'APP_VERSION': '2.0.0'})
    g2 = read(os.path.join(plain, 'android', 'app', 'build.gradle'))
    check('production applicationId kept', 'applicationId "com.joyanto.k1agent"' in g2, g2[:160])
    check('production version kept', 'versionName "2.0.0"' in g2 and 'versionCode 2000000' in g2)
    s2 = read(os.path.join(plain, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'))
    check('production launch name kept', '<string name="app_name">K1</string>' in s2, s2)
    check('production has no beta marker', not os.path.exists(os.path.join(plain, 'k1-beta.json')))

    # A production build run over a tree a beta build already stamped must put the launcher name
    # back. The label used to be rewritten only when a beta name was supplied, so a phone that had
    # the beta installed showed "K1 Beta" on the production package.
    restamp = os.path.join(tmp, 'restamp')
    fake_project(restamp)
    node(ANDROID_SPEC, restamp, {'APP_VERSION': '2.0.0-beta.2', 'K1_APP_ID': BETA_ID, 'K1_APP_NAME': 'K1 Beta'})
    node(ANDROID_SPEC, restamp, {'APP_VERSION': '2.0.0'})
    s3 = read(os.path.join(restamp, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'))
    check('production relabel after beta', '<string name="app_name">K1</string>' in s3, s3)
    check('production title after beta', '<string name="title_activity_main">K1</string>' in s3, s3)
    check('production package_name after beta', '<string name="package_name">com.joyanto.k1agent</string>' in s3, s3)
finally:
    shutil.rmtree(tmp, ignore_errors=True)


# ---- part 2: Settings > About in a beta build ----------------------------------------------------
web = tempfile.mkdtemp(prefix='k1-beta-web-')
server = None


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


try:
    shutil.copytree(os.path.join(ROOT, 'www'), os.path.join(web, 'www'))
    cfg_path = os.path.join(web, 'www', 'js', 'config.js')
    text = read(cfg_path)
    text = text.replace("APP_NAME = 'K1'", "APP_NAME = 'K1 Beta'")
    text = text.replace("APP_VERSION = '2.0.0'", "APP_VERSION = '2.0.0-beta'")
    text = text.replace("UPDATE_CHANNEL = 'stable'", "UPDATE_CHANNEL = 'beta'")
    with open(cfg_path, 'w', encoding='utf-8') as f:
        f.write(text)

    handler = lambda *a, **k: Quiet(*a, directory=os.path.join(web, 'www'), **k)
    server = ThreadingHTTPServer(('127.0.0.1', PORT), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 360, 'height': 780})
        calls = []
        ctx.route('https://api.github.com/**', lambda route: (calls.append(route.request.url),
                                                              route.fulfill(status=200,
                                                                            content_type='application/json',
                                                                            body=json.dumps({
                                                                                'tag_name': 'v9.9.9',
                                                                                'html_url': 'https://github.com/joyroy69/K1-Agent/releases/tag/v9.9.9',
                                                                                'body': '',
                                                                                'assets': []}))))
        pg = ctx.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto('http://127.0.0.1:%d/' % PORT)
        pg.wait_for_timeout(500)
        pg.click('#sSkip')
        pg.wait_for_selector('#topFolderBtn')
        pg.click('#menuBtn')
        pg.click('#dSettings')
        pg.wait_for_selector('#licBtn')
        pg.wait_for_timeout(400)
        state = pg.text_content('#updState')
        check('beta About says Test build', (state or '').strip() == 'Test build', state)
        check('beta About has no check button', pg.query_selector('#updGo') is None)
        check('beta About offers no download', 'releases/download' not in (pg.inner_html('#updBox') or ''))
        check('beta makes no GitHub request', calls == [], calls)
        check('beta build has no script errors', not errs, errs)
        b.close()
finally:
    if server:
        server.shutdown()
    shutil.rmtree(web, ignore_errors=True)

print('\nRESULT', 'PASS' if not FAILS else 'FAIL %s' % FAILS)
sys.exit(0 if not FAILS else 1)