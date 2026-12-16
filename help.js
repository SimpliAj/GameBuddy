// The public GameBuddy has no repack checks: hide that part of the help.
const name = chrome.runtime.getManifest().short_name || chrome.runtime.getManifest().name;
document.querySelectorAll('.product-name').forEach((el) => { el.textContent = name; });
document.title = `${name} help`;
if (!name.endsWith('+')) {
  document.querySelectorAll('.repacks-only').forEach((el) => el.remove());
}
