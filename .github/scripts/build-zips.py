# Builds the two zips of a release from the files git tracks:
#   <Name>-<version>.zip        folder <Name>/ inside, manifest kept as is (GitHub release, load unpacked)
#   <name>-store-<version>.zip  files at the root, without the manifest's "key" (Chrome Web Store)
#   <name>-firefox-<version>.zip  the same with Firefox's manifest (addons.mozilla.org)
# usage: python3 build-zips.py <Name> <tag>
import json, os, subprocess, sys, zipfile

name, tag = sys.argv[1], sys.argv[2]
SKIP = ('docs/', 'screenshots/', 'discord-bot/', '.github/', '.gitignore', 'README.md')  # not part of the extension

manifest = json.load(open('manifest.json'))
version = tag.removeprefix('v')
if manifest['version'] != version:
    sys.exit(f'manifest.json has version {manifest["version"]}, the release tag says {version}. Bump the manifest first.')

files = [f for f in subprocess.run(['git', 'ls-files'], capture_output=True, text=True, check=True).stdout.splitlines()
         if not f.startswith(SKIP)]
store_manifest = {k: v for k, v in manifest.items() if k != 'key'}
# Firefox runs the background as an event page, not a service worker, and wants its own id.
firefox_manifest = {k: v for k, v in store_manifest.items() if k != 'minimum_chrome_version'}
# Firefox allows 45 characters for the name.
if len(manifest['name']) > 45:
    firefox_manifest['name'] = os.environ['FIREFOX_NAME']
firefox_manifest['background'] = {'scripts': [manifest['background']['service_worker']], 'type': manifest['background'].get('type', 'classic')}
firefox_manifest['browser_specific_settings'] = {'gecko': {
    'id': f'{name.lower()}@simpliaj.xyz', 'strict_min_version': '140.0',
    'data_collection_permissions': {'required': ['none']},
}, 'gecko_android': {'strict_min_version': '142.0'}}  # data_collection_permissions arrived in Firefox for Android 142
github_zip, store_zip, firefox_zip = f'{name}-{version}.zip', f'{name.lower()}-store-{version}.zip', f'{name.lower()}-firefox-{version}.zip'
with zipfile.ZipFile(github_zip, 'w', zipfile.ZIP_DEFLATED) as g, zipfile.ZipFile(store_zip, 'w', zipfile.ZIP_DEFLATED) as s, \
        zipfile.ZipFile(firefox_zip, 'w', zipfile.ZIP_DEFLATED) as x:
    for f in files:
        g.write(f, f'{name}/{f}')
        for z, m in ((s, store_manifest), (x, firefox_manifest)):
            if f == 'manifest.json':
                z.writestr(f, json.dumps(m, indent=2, ensure_ascii=False) + '\n')
            else:
                z.write(f, f)
print(f'{len(files)} files -> {github_zip}, {store_zip}, {firefox_zip}')
