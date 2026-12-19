# Builds the two zips of a release from the files git tracks:
#   <Name>-<version>.zip        folder <Name>/ inside, manifest kept as is (GitHub release, load unpacked)
#   <name>-store-<version>.zip  files at the root, without the manifest's "key" (Chrome Web Store)
# usage: python3 build-zips.py <Name> <tag>
import json, subprocess, sys, zipfile

name, tag = sys.argv[1], sys.argv[2]
SKIP = ('docs/', 'screenshots/', 'discord-bot/', '.github/', '.gitignore', 'README.md')  # not part of the extension

manifest = json.load(open('manifest.json'))
version = tag.removeprefix('v')
if manifest['version'] != version:
    sys.exit(f'manifest.json has version {manifest["version"]}, the release tag says {version}. Bump the manifest first.')

files = [f for f in subprocess.run(['git', 'ls-files'], capture_output=True, text=True, check=True).stdout.splitlines()
         if not f.startswith(SKIP)]
store_manifest = {k: v for k, v in manifest.items() if k != 'key'}
github_zip, store_zip = f'{name}-{version}.zip', f'{name.lower()}-store-{version}.zip'
with zipfile.ZipFile(github_zip, 'w', zipfile.ZIP_DEFLATED) as g, zipfile.ZipFile(store_zip, 'w', zipfile.ZIP_DEFLATED) as s:
    for f in files:
        g.write(f, f'{name}/{f}')
        if f == 'manifest.json':
            s.writestr(f, json.dumps(store_manifest, indent=2, ensure_ascii=False) + '\n')
        else:
            s.write(f, f)
print(f'{len(files)} files -> {github_zip}, {store_zip}')
