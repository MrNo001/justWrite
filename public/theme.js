// Runs before the page paints, so a dark-mode user never sees a white flash.
try {
  if (localStorage.getItem('jw-theme') === 'dark') document.documentElement.dataset.theme = 'dark';
} catch {
  // Storage blocked (private mode etc.): stay light.
}
