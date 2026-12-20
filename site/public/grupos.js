// Página /grupos (Issue #1044): conserva los utm con los que llega la persona en los tres enlaces. Sin JavaScript los botones funcionan igual, sin utm.
(() => {
  const q = new URLSearchParams(location.search);
  const utm = ["utm_source", "utm_campaign", "utm_content"].flatMap((k) => {
    const v = (q.get(k) || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    return v ? [[k, v]] : [];
  });
  if (utm.length) document.querySelectorAll("a[data-tienda]").forEach((a) => { a.search = new URLSearchParams(utm).toString(); });
})();
