import os, json, hashlib, base64, urllib.request, urllib.error, time
T=os.environ['GITHUB_TOKEN']; REPO='joyroy69/K1-Agent'
H={'Authorization':'Bearer '+T,'Accept':'application/vnd.github+json','User-Agent':'k1','Content-Type':'application/json'}
def call(u, data=None, method=None):
    req=urllib.request.Request('https://api.github.com'+u, headers=H, data=None if data is None else json.dumps(data).encode(),
                               method=method or ('POST' if data is not None else 'GET'))
    try:
        r=urllib.request.urlopen(req); return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]
head=call('/repos/%s/git/ref/heads/main'%REPO)[1]['object']['sha']
base=call('/repos/%s/git/commits/%s'%(REPO,head))[1]
tree=call('/repos/%s/git/trees/%s?recursive=1'%(REPO,base['tree']['sha']))[1]
remote={e['path']:e for e in tree['tree'] if e['type']=='blob'}
EX=set('.venv node_modules android shots .git out __pycache__'.split())
SKIP={'.github/workflows/android.yml'}  # needs the workflow scope; pushed separately
local={}
for dp,dn,fn in os.walk('.'):
    dn[:]=[d for d in dn if d not in EX]
    for f in fn: local[os.path.join(dp,f)[2:].replace('\\','/')]=os.path.join(dp,f)
def sha(b): return hashlib.sha1(b'blob %d\0'%len(b)+b).hexdigest()
ent=[]; changed=[]
for p,fp in sorted(local.items()):
    if p in SKIP: continue
    b=open(fp,'rb').read()
    if p in remote and remote[p]['sha']==sha(b): continue
    c,blob=call('/repos/%s/git/blobs'%REPO, {'content':base64.b64encode(b).decode(),'encoding':'base64'})
    assert c==201, (p,c,blob)
    ent.append({'path':p,'mode':remote.get(p,{}).get('mode','100644'),'type':'blob','sha':blob['sha']}); changed.append(p)
for p in sorted(set(remote)-set(local)):
    ent.append({'path':p,'mode':remote[p]['mode'],'type':'blob','sha':None}); changed.append('- '+p)
msg = """Rebrand KDex Agent as K1
New identity: the app is K1, with a skull launcher icon, adaptive round icon,
splash screen, favicon, in-app logo and a crimson palette in both themes. The
Android application id is com.joyanto.k1agent and the native plugin, service and
Git/SSH classes are renamed to K1. Version 1.55.0, so installs on the 1.54 line
still see this as an update.
Settings gain token saving Off and the custom system prompt; the older Custom
instructions box is folded into it on first start. About shows the developer and
a source code link. Backups written by the old version are still accepted, and
the on-device database and storage names are deliberately unchanged so no data
is lost.
Co-authored-by: openhands <openhands@all-hands.dev>
"""
c,nt=call('/repos/%s/git/trees'%REPO, {'base_tree':base['tree']['sha'],'tree':ent})
assert c==201, nt
c,cm=call('/repos/%s/git/commits'%REPO, {'message':msg,'tree':nt['sha'],'parents':[head],
    'author':{'name':'openhands','email':'openhands@all-hands.dev','date':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}})
assert c==201, cm
c,ref=call('/repos/%s/git/refs/heads/main'%REPO, {'sha':cm['sha'],'force':False}, method='PATCH')
print('ref update', c, ref.get('object',{}).get('sha','')[:10] if c==200 else ref)
print('commit', cm['sha'])
print('changed files', len(changed))
json.dump({'commit':cm['sha'],'changed':changed}, open('../push.json','w'), indent=1)
