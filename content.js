const isGamePage = window.location.href.match(/^https:\/\/store\.steampowered\.com\/app\/(\d+)/);
const isChartsPage = window.location.href.match(/^https:\/\/store\.steampowered\.com\/charts\/topselling/);

// Redirect-Logik für Steam-Links
chrome.storage.local.get(['redirectEnabled'], function(result) {
  const redirectEnabled = result.redirectEnabled !== false;
  if (!redirectEnabled) return;

  document.addEventListener('click', function(event) {
    let target = event.target;
    while (target && target.tagName !== 'A') {
      target = target.parentElement;
    }
    
    if (target && target.tagName === 'A') {
      let url = target.href;
      
      const steamStorePattern = /^https:\/\/store\.steampowered\.com\/app\/(\d+)/;
      let match = url.match(steamStorePattern);
      
      const patchBotPattern = /^https:\/\/patchbot\.io\/click\/(.+)/;
      if (!match && url.match(patchBotPattern)) {
        try {
          const encodedPart = url.match(patchBotPattern)[1];
          const decodedUrl = decodeURIComponent(encodedPart.split('|')[2]);
          match = decodedUrl.match(steamStorePattern);
        } catch (e) {
          console.error('Error decoding PatchBot URL:', e);
        }
      }
      
      if (match) {
        event.preventDefault();
        const appId = match[1];
        window.location.href = `steam://store/${appId}`;
      }
    }
  });
});

// Automatischer Age-Check für Steam
function handleAgeCheck() {
  const isAgeCheckPage = window.location.href.match(/^https:\/\/store\.steampowered\.com\/agecheck\/app\/(\d+)/);
  if (!isAgeCheckPage) return;

  console.log('Altersverifikationsseite erkannt:', window.location.href);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', performAgeCheck);
  } else {
    performAgeCheck();
  }

  function performAgeCheck() {
    const daySelect = document.querySelector('#ageDay');
    const monthSelect = document.querySelector('#ageMonth');
    const yearSelect = document.querySelector('#ageYear');
    const submitButton = document.querySelector('#view_product_page_btn');

    if (!daySelect || !monthSelect || !yearSelect || !submitButton) {
      console.error('Altersverifikationsformular-Elemente nicht gefunden');
      return;
    }

    daySelect.value = '1';
    monthSelect.value = 'January';
    yearSelect.value = new Date().getFullYear() - 18;

    console.log('Altersverifikationsformular ausgefüllt:', {
      day: daySelect.value,
      month: monthSelect.value,
      year: yearSelect.value
    });

    submitButton.click();
    console.log('Altersverifikation abgeschickt');
  }
}

handleAgeCheck();

// Hilfsfunktion: Levenshtein-Distanz für String-Ähnlichkeit
function levenshteinDistance(str1, str2) {
  const matrix = [];
  for (let i = 0; i <= str2.length; i++) {
    matrix[i] = [i];
  }
  for (let j = 0; j <= str1.length; j++) {
    matrix[0][j] = j;
  }
  for (let i = 1; i <= str2.length; i++) {
    for (let j = 1; j <= str1.length; j++) {
      if (str2.charAt(i - 1) === str1.charAt(j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[str2.length][str1.length];
}

// GameBuddy info strip under the game title: small chips for the review score
// and (in GameBuddy+) repack availability. One strip per page.
function gameBuddyStrip() {
  let strip = document.getElementById('gamebuddy-strip');
  if (strip) return strip;
  const title = document.querySelector('#appHubAppName');
  if (!title) return null;
  strip = document.createElement('div');
  strip.id = 'gamebuddy-strip';
  strip.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;font:13px/1 "Motiva Sans",Arial,sans-serif;';
  title.parentNode.insertBefore(strip, title.nextSibling);
  return strip;
}

// tone: good (green), warn (yellow), bad (red), muted (grey)
function addChip(order, tone, text, link, tooltip) {
  const strip = gameBuddyStrip();
  if (!strip) return null;
  const colors = { good: '#4ade80', warn: '#f2b33d', bad: '#f87171', muted: '#7d8594' };
  const safeLink = link && /^https:\/\//.test(link) ? link : null;
  const chip = document.createElement(safeLink ? 'a' : 'span');
  if (safeLink) {
    chip.href = safeLink;
    chip.target = '_blank';
    chip.rel = 'noopener';
  }
  if (tooltip) chip.title = tooltip;
  chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:12px;background:rgba(21,23,29,.85);color:#e9ebef;text-decoration:none;order:' + order + ';';
  const dot = document.createElement('span');
  dot.style.cssText = 'width:7px;height:7px;border-radius:50%;background:' + colors[tone] + ';';
  const label = document.createElement('span');
  label.textContent = text;
  if (tone === 'muted') label.style.color = '#9aa1ad';
  chip.append(dot, label);
  strip.append(chip);
  return chip;
}

// Review score chip, read from Steam's own summary on the page.
function readReviewSummary() {
  const rows = [...document.querySelectorAll('.user_reviews_summary_row')];
  const row = rows[rows.length - 1]; // "All reviews" comes after "Recent reviews"
  if (!row) return null;
  const tooltip = row.getAttribute('data-tooltip-html') || '';
  const match = tooltip.match(/(\d+)% of the ([\d,.]+) user reviews/);
  const label = row.querySelector('.game_review_summary')?.textContent.trim();
  if (!match || !label) return null;
  return { percent: Number(match[1]), total: match[2], label };
}

function showReviewChip() {
  if (document.querySelector('#gamebuddy-strip [data-chip="reviews"]')) return;
  const summary = readReviewSummary();
  if (!summary) return;
  const tone = summary.percent >= 70 ? 'good' : summary.percent >= 40 ? 'warn' : 'bad';
  const chip = addChip(0, tone, summary.percent + '% ' + summary.label, null, summary.total + ' reviews');
  if (chip) chip.dataset.chip = 'reviews';
}

chrome.storage.local.get(['reviewBadgeEnabled'], function(result) {
  if (result.reviewBadgeEnabled === false || !isGamePage) return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', showReviewChip);
  } else {
    showReviewChip();
  }
});

