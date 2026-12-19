// Fills the page from the repo's GitHub releases: the version in ?v (or the newest) on top, the older ones below.
// The release notes are the only source, so a new release shows up here without any build step.
const repo = document.documentElement.dataset.repo;
const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const version = (tag) => tag.replace(/^v/, '');
const day = (iso, style) => new Date(iso).toLocaleDateString('en-US', { month: style, day: 'numeric', year: 'numeric' });

function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

// Just the markdown that release notes use. Install and update steps and pictures are left out.
function render(body) {
  let html = '';
  let list = false;
  let skip = false;
  for (const raw of (body || '').split(/\r?\n/)) {
    const line = raw.trim();
    const heading = line.match(/^#{1,6}\s+(.*)/);
    const item = line.match(/^[-*]\s+(.*)/);
    if (heading) skip = /install|update|download/i.test(heading[1]);
    if (skip || /^!\[/.test(line) || /^\d+\.\s/.test(line)) continue;
    if (list && !item) { html += '</ul>'; list = false; }
    if (heading) html += `<h4>${inline(heading[1])}</h4>`;
    else if (item) { if (!list) { html += '<ul>'; list = true; } html += `<li>${inline(item[1])}</li>`; }
    else if (line) html += `<p>${inline(line)}</p>`;
  }
  return html + (list ? '</ul>' : '');
}

async function show() {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=50`);
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const releases = (await res.json()).filter((r) => !r.draft && !r.prerelease);
  if (!releases.length) throw new Error('no releases');
  const wanted = new URLSearchParams(location.search).get('v');
  const top = releases.find((r) => version(r.tag_name) === wanted) || releases[0];
  $('version').textContent = version(top.tag_name);
  $('date').textContent = day(top.published_at, 'long');
  $('date').dateTime = top.published_at;
  $('changes').innerHTML = render(top.body);
  // Versions from before the GitHub releases stay in the page below these.
  $('history').insertAdjacentHTML('afterbegin', releases.filter((r) => r !== top).map((r) => `<li>
      <div><h3>${esc(version(r.tag_name))}</h3><time datetime="${esc(r.published_at)}">${day(r.published_at, 'short')}</time></div>
      <div class="notes">${render(r.body)}</div>
    </li>`).join(''));
  $('earlier').hidden = !$('history').children.length;
}

show().catch((e) => {
  console.error(e);
  $('changes').innerHTML = `<p>The notes could not be loaded. <a href="https://github.com/${repo}/releases">See them on GitHub</a>.</p>`;
});
