"""Check a built APK's real identity and contents, using only the Python standard library.

Verifies what decides whether the file installs and runs: the application id and version from the
binary manifest, the content providers (they must belong to this package alone, or a beta build
would clash with the real app), the bundled web assets, and the native plugin in the dex.

  python3 scripts/verify-apk.py out/K1-2.0.0-beta.apk \
      --app-id com.joyanto.k1agent.beta --version 2.0.0-beta --version-code 2000000
"""
import argparse
import hashlib
import json
import re
import struct
import sys
import zipfile

NO_INDEX = 0xFFFFFFFF


def _strings(data, off):
    _t, header, _size, count, _sc, flags, start, _ss = struct.unpack_from('<HHI5I', data, off)
    utf8 = bool(flags & 0x100)
    offsets = struct.unpack_from('<%dI' % count, data, off + header)
    out = []
    for o in offsets:
        p = off + start + o
        if utf8:
            n = data[p]
            p += 1
            if n & 0x80:
                n = ((n & 0x7F) << 8) | data[p]
                p += 1
            n2 = data[p]
            p += 1
            if n2 & 0x80:
                p += 1
            out.append(data[p:p + n].decode('utf-8', 'replace'))
        else:
            n = struct.unpack_from('<H', data, p)[0]
            p += 2
            if n & 0x8000:
                n = ((n & 0x7FFF) << 16) | struct.unpack_from('<H', data, p)[0]
                p += 2
            out.append(data[p:p + n * 2].decode('utf-16-le', 'replace'))
    return out


def manifest_elements(data):
    if struct.unpack_from('<H', data, 0)[0] != 0x0003:
        raise ValueError('AndroidManifest.xml is not binary XML')
    end = struct.unpack_from('<I', data, 4)[0]
    off, depth, strings, out = 8, 0, [], []
    while off < end:
        ctype, _h, size = struct.unpack_from('<HHI', data, off)
        if ctype == 0x0001:
            strings = _strings(data, off)
        elif ctype == 0x0102:
            name = strings[struct.unpack_from('<I', data, off + 20)[0]]
            attr_start, attr_size, attr_count = struct.unpack_from('<3H', data, off + 24)
            attrs = {}
            for i in range(attr_count):
                a = off + 16 + attr_start + i * attr_size
                _ns, aname, raw, _vs, _r0, dtype, dval = struct.unpack_from('<3IHBBI', data, a)
                key = strings[aname]
                if dtype == 0x03:
                    val = strings[dval] if dval < len(strings) else ''
                elif dtype == 0x12:
                    val = 'true' if dval else 'false'
                elif dtype in (0x10, 0x11):
                    val = str(dval)
                else:
                    val = raw if raw != NO_INDEX else '0x%x' % dval
                attrs[key] = val
            out.append((depth, name, attrs))
            depth += 1
        elif ctype == 0x0103:
            depth -= 1
        off += size
    return out


def signing_cert(path):
    data = open(path, 'rb').read()
    eocd = data.rfind(b'PK\x05\x06')
    cd = struct.unpack_from('<I', data, eocd + 16)[0]
    if data[cd - 16:cd] != b'APK Sig Block 42':
        return None
    size = struct.unpack_from('<Q', data, cd - 24)[0]
    off = cd - 8 - size + 8
    while off < cd - 24:
        ln = struct.unpack_from('<Q', data, off)[0]
        if struct.unpack_from('<I', data, off + 8)[0] == 0x7109871A:
            block = data[off + 12:off + 8 + ln]
            # block = sequence of signers; each signer = signed data, signatures, public key
            n = struct.unpack_from('<I', block, 0)[0]
            seq = block[4:4 + n]
            sl = struct.unpack_from('<I', seq, 0)[0]
            signer = seq[4:4 + sl]
            sd = struct.unpack_from('<I', signer, 0)[0]
            signed = signer[4:4 + sd]
            # signed data: digests, then certificates (each uint32-length prefixed)
            o = 4 + struct.unpack_from('<I', signed, 0)[0]
            n_certs = struct.unpack_from('<I', signed, o)[0]
            certs = signed[o + 4:o + 4 + n_certs]
            cn = struct.unpack_from('<I', certs, 0)[0]
            return hashlib.sha256(certs[4:4 + cn]).hexdigest()
        off += 8 + ln
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('apk')
    ap.add_argument('--app-id', required=True)
    ap.add_argument('--version', required=True)
    ap.add_argument('--version-code', type=int, default=0, help='exact versionCode, when known')
    ap.add_argument('--min-version-code', type=int, default=0, help='lowest acceptable versionCode')
    ap.add_argument('--channel', default=None, help='expected UPDATE_CHANNEL in the web bundle')
    ap.add_argument('--expect-plugin', action='append', default=[])
    a = ap.parse_args()

    fails = []

    def check(ok, label, detail=''):
        print('%-28s %s%s' % (label, 'ok' if ok else 'FAIL', ('  ' + detail) if detail else ''))
        if not ok:
            fails.append(label)

    z = zipfile.ZipFile(a.apk)
    names = set(z.namelist())
    dex = b''.join(z.read(n) for n in names if n.endswith('.dex'))
    elements = manifest_elements(z.read('AndroidManifest.xml'))
    man = next(e for e in elements if e[1] == 'manifest')[2]

    check(man.get('package') == a.app_id, 'application id', man.get('package'))
    check(man.get('versionName') == a.version, 'versionName', man.get('versionName'))
    code = int(man.get('versionCode', '0'))
    want = a.version_code or a.min_version_code
    check(code >= want if want else code > 0, 'versionCode',
          '%d%s' % (code, '' if not want else ' (need >= %d)' % want))

    providers = [e[2] for e in elements if e[1] == 'provider']
    foreign = [p['authorities'] for p in providers if not p.get('authorities', '').startswith(a.app_id + '.')]
    check(providers and not foreign, 'provider authorities',
          ', '.join(p.get('authorities', '') for p in providers) or 'none')
    perms = [e[2].get('name', '') for e in elements if e[1] == 'permission']
    check(not [p for p in perms if not p.startswith(a.app_id + '.')], 'signature permissions',
          ', '.join(perms) or 'none')

    check('assets/public/index.html' in names, 'web assets bundled')
    cfg = z.read('assets/public/js/config.js').decode('utf-8') if 'assets/public/js/config.js' in names else ''
    got_ver = re.search(r"APP_VERSION = '([^']+)'", cfg)
    got_ch = re.search(r"UPDATE_CHANNEL = '([^']+)'", cfg)
    check(bool(got_ver) and got_ver.group(1) == a.version, 'ui version', got_ver.group(1) if got_ver else '')
    if a.channel:
        check(bool(got_ch) and got_ch.group(1) == a.channel, 'update channel', got_ch.group(1) if got_ch else '')

    # The launcher activity is what registers the plugin, and Capacitor resolves <activity> against the
    # Gradle namespace, not the application id. A test build stamped by renaming the namespace shipped a
    # launcher in a package where nothing called registerPlugin: every native call failed on the device.
    acts = [e[2].get('name', '') for e in elements if e[1] == 'activity']
    launch = [x for x in acts if x.endswith('MainActivity')]
    check(len(launch) == 1, 'one launcher activity', ', '.join(acts) or 'none')
    launch = launch[0] if launch else ''
    check(bool(launch) and ('L%s;' % launch.replace('.', '/')).encode() in dex, 'launcher class in dex', launch)
    pkg = launch.rsplit('.', 1)[0] if '.' in launch else ''
    check(bool(pkg) and b'L' + pkg.replace('.', '/').encode() + b'/K1NativePlugin;' in dex,
          'plugin next to launcher', pkg)
    check(not [x for x in acts if '.beta.' in x], 'no renamed-package activity')

    for cls in (a.expect_plugin or ['K1NativePlugin']):
        check(cls.encode() in dex, 'class in dex', cls)

    cert = signing_cert(a.apk)
    check(cert is not None, 'v2 signature block', cert or 'missing')
    check(z.testzip() is None, 'zip integrity')
    z.close()

    print('\nRESULT', 'PASS' if not fails else 'FAIL %s' % fails)
    return 0 if not fails else 1


if __name__ == '__main__':
    raise SystemExit(main())
