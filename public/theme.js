// Runs before the page is drawn, so a saved choice does not flash the other colours first.
(() => {
  const saved = localStorage.getItem('theme');
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
})();
