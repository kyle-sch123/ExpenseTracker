// Runs before the first paint so the page never flashes the wrong theme.
// Kept as a classic script (not a module) because modules run too late for that.
(function () {
  var choice = 'system';
  try { choice = localStorage.getItem('theme') || 'system'; } catch (e) { /* private mode */ }
  var light = choice === 'light' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
})();
