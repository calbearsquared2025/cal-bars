import { shareOrCopy } from '/js/core.mjs';
const button = document.querySelector('#share-recap');
const status = document.querySelector('#share-status');
const url = 'https://calgoldenbars.com/season/2026/';
button.hidden = false;
button.addEventListener('click', async () => {
  const result = await shareOrCopy({
    payload: { title: '2026 Season in Review | Cal Golden Bars', url },
    url,
    share: navigator.share?.bind(navigator),
    writeClipboard: navigator.clipboard?.writeText?.bind(navigator.clipboard)
  });
  status.textContent = result.method === 'clipboard' ? 'Recap link copied.'
    : result.method === 'manual' ? 'Share this link: ' + url : '';
});
