(function () {
  var h = document.documentElement, p = location.pathname, y = false;
  h.lang = p.indexOf('/en/') === 0 ? 'en' : 'tr';
  var ana = /^\/(tr|en)\/$/.test(p);
  if (ana) h.setAttribute('data-ana', '');
  try { y = ana && new URLSearchParams(location.search).get('yeni') !== '0'; } catch (e) { y = false; }
  if (y) h.classList.add('is-yeni');
  if (y && !location.hash) h.classList.add('kg-acilis');
})();
