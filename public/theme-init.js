(function () {
  try {
    var t = localStorage.getItem('wd_theme') || 'system';
    var m = document.querySelector('meta[name="color-scheme"]');
    var tc = document.querySelector('meta[name="theme-color"]');
    var resolved;
    if (t === 'dark' || t === 'light') {
      if (m) m.content = t;
      resolved = t;
    } else {
      if (m) m.content = 'light dark';
      resolved = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.dataset.theme = resolved;
    if (tc) tc.content = resolved === 'light' ? '#f6f1e8' : '#1d2322';
  } catch (e) {
    document.documentElement.dataset.theme = 'dark';
  }
})();
