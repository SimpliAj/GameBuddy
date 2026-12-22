# Prints the AMO metadata with this release's GitHub notes as the version's release notes:
# plain text, without the install section that only fits GitHub.
# usage: python3 amo-notes.py <amo-metadata.json> <release-notes.md>
import json, re, sys


def plain(md):
    md = re.split(r'^#+ (?:Update|Install)', md, flags=re.M)[0]
    md = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', md)
    md = re.sub(r'\*\*|`', '', md)
    return re.sub(r'^#+\s*', '', md, flags=re.M).strip()


assert plain('### Fixes\n- **A** see [x](http://y) `z`\n\n### Update\nzip') == 'Fixes\n- A see x z'
assert plain('### New\n- a\n\n### Install\nzip') == 'New\n- a'
assert plain('## New\n- a\n\n## Install\nzip') == 'New\n- a'
meta = json.load(open(sys.argv[1]))
notes = plain(open(sys.argv[2]).read())
if notes:
    meta.setdefault('version', {})['release_notes'] = {'en-US': notes}
print(json.dumps(meta))
