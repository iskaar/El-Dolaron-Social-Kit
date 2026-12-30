"""Check the public storefront's content and references with the standard library."""

from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.parse import parse_qs, unquote, urlsplit


PUBLIC = Path(__file__).resolve().parents[1] / "site" / "public"
ADDRESS = "Jardín Hidalgo 129, Zona Centro, Soledad de Graciano Sánchez, San Luis Potosí, 78430"
VALID_MAP_DESTINATIONS = {
    ADDRESS,
    "Prol. Coronel Romero 515-A, Col. Independencia, San Luis Potosí, S.L.P.",
    "Av. Salk 1010, Col. Progreso, San Luis Potosí, S.L.P.",
}
EXPECTED_LINKS = {
    "https://wa.me/524445437754",
    "https://eldolaron.com/general",
    "https://dolarones.eldolaron.com/",
    "https://www.facebook.com/eldolaronmx/about",
    "https://www.instagram.com/el_dolaron/",
}


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.references = []
        self.ids = set()
        self.h1_count = 0
        self.language = None
        self.text = []
        self.in_script = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "html":
            self.language = attrs.get("lang")
        self.in_script = tag == "script"
        self.in_script = tag == "script"
        if tag == "h1":
            self.h1_count += 1
        if "id" in attrs:
            self.ids.add(attrs["id"])
        for name in ("src", "href"):
            if attrs.get(name):
                self.references.append(attrs[name])

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_script = False

    def handle_data(self, data):
        if not self.in_script:
            self.text.append(data)


def check_json_ld(html, visible, errors):
    """The Store data must parse and agree with what the page shows."""
    blocks = re.findall(r'<script type="application/ld[+]json">(.*?)</script>', html, re.S)
    if len(blocks) != 1:
        errors.append("Expected exactly one JSON-LD block")
        return
    try:
        data = json.loads(blocks[0])
    except ValueError as error:
        errors.append(f"Invalid JSON-LD: {error}")
        return
    address = data.get("address", {})
    for key in ("streetAddress", "addressLocality", "postalCode"):
        # The visible address splits the street over <h3> and <address>; compare by pieces.
        for piece in address.get(key, "").split(", "):
            if piece not in visible:
                errors.append(f"JSON-LD {key} not in visible text: {piece}")
    hours = data.get("openingHoursSpecification", [{}])[0]
    if (hours.get("opens"), hours.get("closes"), len(hours.get("dayOfWeek", []))) != ("11:00", "20:00", 7):
        errors.append("JSON-LD hours must be 11:00-20:00 every day")
    if "11:00 a. m." not in visible or "8:00 p. m." not in visible:
        errors.append("Visible hours do not match JSON-LD")
    if data.get("telephone") != "+524445437754" or "444 543 7754" not in visible:
        errors.append("JSON-LD telephone does not match the WhatsApp number")
    if data.get("paymentAccepted") not in visible:
        errors.append("JSON-LD paymentAccepted not in visible text")


def check_saldo_page(errors):
    html = (PUBLIC / "que-es-un-saldo.html").read_text(encoding="utf-8")
    page = Page()
    page.feed(html)
    if page.language not in {"es", "es-MX"} or page.h1_count != 1:
        errors.append("que-es-un-saldo: expected Spanish lang and exactly one h1")
    if 'href="https://eldolaron.com/que-es-un-saldo"' not in html:
        errors.append("que-es-un-saldo: wrong canonical")
    for reference in page.references:
        url = urlsplit(reference)
        if not url.scheme and url.path.lstrip("/") and not (PUBLIC / unquote(url.path.lstrip("/"))).is_file():
            errors.append(f"que-es-un-saldo: missing local reference {reference}")
    if "que-es-un-saldo.html" not in (PUBLIC / "index.html").read_text(encoding="utf-8"):
        errors.append("index.html does not link que-es-un-saldo.html")
    if "https://eldolaron.com/que-es-un-saldo" not in (PUBLIC / "sitemap.xml").read_text(encoding="utf-8"):
        errors.append("sitemap.xml is missing que-es-un-saldo")


def check_enlaces_page(errors):
    html = (PUBLIC / "enlaces.html").read_text(encoding="utf-8")
    page = Page()
    page.feed(html)
    if page.language not in {"es", "es-MX"} or page.h1_count != 1:
        errors.append("enlaces: expected Spanish lang and exactly one h1")
    if 'href="https://eldolaron.com/enlaces"' not in html:
        errors.append("enlaces: wrong canonical")
    if re.search(r"\[[^\]]+\]", "".join(page.text)):
        errors.append("enlaces: unfilled bracket placeholder in page text")
    for reference in page.references:
        url = urlsplit(reference)
        if not url.scheme and url.path.lstrip("/") and not (PUBLIC / unquote(url.path.lstrip("/"))).is_file():
            errors.append(f"enlaces: missing local reference {reference}")
    css = (PUBLIC / "enlaces.css").read_text(encoding="utf-8")
    for reference in re.findall(r"url\(['\"]?([^)'\"]+)", css):
        if not urlsplit(reference).scheme and not reference.startswith("#") and not (PUBLIC / reference).is_file():
            errors.append(f"enlaces.css: missing reference {reference}")
    for asset in (
        "assets/mapa-soledad.webp",
        "assets/mapa-romero.webp",
        "assets/mapa-salk.webp",
        "assets/fachada-soledad.webp",
        "assets/fachada-romero.webp",
        "assets/fachada-salk.webp",
        "assets/fachada-soledad.jpg",
        "assets/fachada-romero.jpg",
        "assets/fachada-salk.jpg",
    ):
        if not (PUBLIC / asset).is_file():
            errors.append(f"enlaces: missing store visual {asset}")
    if "https://eldolaron.com/enlaces" not in (PUBLIC / "sitemap.xml").read_text(encoding="utf-8"):
        errors.append("sitemap.xml is missing enlaces")


def check_grupos_page(errors):
    """Issue #1044: /grupos es una página de tres botones; cada uno va por la ruta medible del Worker (site/src/worker.mjs)."""
    html = (PUBLIC / "grupos.html").read_text(encoding="utf-8")
    page = Page()
    page.feed(html)
    if page.language not in {"es", "es-MX"} or page.h1_count != 1:
        errors.append("grupos: expected Spanish lang and exactly one h1")
    if 'href="https://eldolaron.com/grupos"' not in html:
        errors.append("grupos: wrong canonical")
    if re.search(r"\[[^\]]+\]", "".join(page.text)):
        errors.append("grupos: unfilled bracket placeholder in page text")
    stores = re.findall(r'<a class="tienda" data-tienda="(\w+)" href="([^"]+)"', html)
    if stores != [(key, f"/g/{key}/pagina") for key in ("soledad", "romero", "salk")]:
        errors.append(f"grupos: expected exactly the 3 store buttons to /g/<tienda>/pagina, found {stores}")
    if re.search(r"https?://(?!(?:www\.)?eldolaron\.com|www\.w3\.org)", "".join(f'"{r}"' for r in page.references)):
        errors.append("grupos: unexpected external reference")
    for reference in page.references + re.findall(r"url\(['\"]?([^)'\"]+)", html):
        url = urlsplit(reference)
        if not url.scheme and url.path.lstrip("/") and not url.path.startswith("/g/") and not (PUBLIC / unquote(url.path.lstrip("/"))).is_file():
            errors.append(f"grupos: missing local reference {reference}")


def check_mayoreo_page(errors):
    """Issue #1134: /mayoreo (lanzada el 20/12/2026 con las reglas de Isaac). noindex y sitemap.xml cambian juntos."""
    html = (PUBLIC / "mayoreo.html").read_text(encoding="utf-8")
    page = Page()
    page.feed(html)
    if page.language not in {"es", "es-MX"} or page.h1_count != 1:
        errors.append("mayoreo: expected Spanish lang and exactly one h1")
    if 'href="https://eldolaron.com/mayoreo"' not in html:
        errors.append("mayoreo: wrong canonical")
    if re.search(r"\[[^\]]+\]", "".join(page.text)):
        errors.append("mayoreo: unfilled bracket placeholder in page text")
    for reference in page.references:
        url = urlsplit(reference)
        if not url.scheme and url.path.lstrip("/") and not (PUBLIC / unquote(url.path.lstrip("/"))).is_file():
            errors.append(f"mayoreo: missing local reference {reference}")
    listed = "https://eldolaron.com/mayoreo" in (PUBLIC / "sitemap.xml").read_text(encoding="utf-8")
    if listed == ('content="noindex"' in html):
        errors.append("mayoreo: noindex and sitemap.xml must change together")


def check_ticket_page(errors):
    """Issue #1316: /pedido/<clave> (site/src/worker.mjs) sirve pedido.html: rutas absolutas, sin índice, Referer ni terceros."""
    html = (PUBLIC / "pedido.html").read_text(encoding="utf-8")
    page = Page()
    page.feed(html)
    if page.language not in {"es", "es-MX"}:
        errors.append("pedido: expected Spanish lang")
    for meta in ('name="robots" content="noindex"', 'name="referrer" content="no-referrer"'):
        if meta not in html:
            errors.append(f"pedido: missing <meta {meta}>")
    for reference in page.references:
        if reference.startswith("#"):
            continue
        if not reference.startswith("/") or reference.startswith("//"):
            errors.append(f"pedido: reference must be a same-site absolute path: {reference}")
        elif reference != "/" and not (PUBLIC / unquote(urlsplit(reference).path.lstrip("/"))).is_file():
            errors.append(f"pedido: missing local reference {reference}")
    if "https://eldolaron.com/pedido" in (PUBLIC / "sitemap.xml").read_text(encoding="utf-8"):
        errors.append("pedido must not be in sitemap.xml")


def main():
    page = Page()
    page.feed((PUBLIC / "index.html").read_text(encoding="utf-8"))
    errors = []
    check_json_ld((PUBLIC / "index.html").read_text(encoding="utf-8"), "".join(page.text), errors)
    check_saldo_page(errors)
    check_enlaces_page(errors)
    check_grupos_page(errors)
    check_mayoreo_page(errors)
    if page.language not in {"es", "es-MX"} or page.h1_count != 1:
        errors.append("Expected Spanish lang and exactly one h1")
    if re.search(r"\[[^\]]+\]", "".join(page.text)):
        errors.append("Unfilled bracket placeholder in page text")
    check_ticket_page(errors)
    for reference in page.references:
        url = urlsplit(reference)
        if not url.scheme and not url.netloc:
            path = (PUBLIC / unquote(url.path)).resolve()
            if not path.is_relative_to(PUBLIC.resolve()):
                errors.append(f"Reference escapes public directory: {reference}")
            elif url.path and not path.is_file():
                errors.append(f"Missing local reference: {reference}")
            # Con ruta, el ancla es de la otra página (#1316: el aviso de privacidad de las compras en línea).
            ids = page.ids
            if url.path and path.is_file() and path.suffix == ".html":
                destino = Page()
                destino.feed(path.read_text(encoding="utf-8"))
                ids = destino.ids
            if url.fragment and url.fragment not in ids:
                errors.append(f"Missing fragment: {reference}")
    for link in EXPECTED_LINKS - set(page.references):
        errors.append(f"Missing expected link: {link}")
    maps = [urlsplit(link) for link in page.references if link.startswith("https://www.google.com/maps/dir/")]
    destinations = [parse_qs(url.query).get("destination", [""])[0] for url in maps]
    if ADDRESS not in destinations or any(dest not in VALID_MAP_DESTINATIONS for dest in destinations):
        errors.append("Missing or incorrect Google Maps destination")
    html = (PUBLIC / "index.html").read_text(encoding="utf-8")
    image = re.search(r'property="og:image" content="https://eldolaron.com/([^"]+)"', html)
    if not image or not (PUBLIC / image.group(1)).is_file():
        errors.append("Missing or unpublished og:image")
    for hoja in ("styles.css", "tienda.css"):
        css = (PUBLIC / hoja).read_text(encoding="utf-8")
        for reference in re.findall(r"url\(['\"]?([^)'\"]+)", css):
            # url(#id) apunta a un filtro SVG del propio HTML, no a un archivo.
            if not urlsplit(reference).scheme and not reference.startswith("#") and not (PUBLIC / reference).is_file():
                errors.append(f"Missing CSS reference: {reference}")
        # Issue #1022: un carrusel sin position deja que un .sr-only (absolute) escape del recorte y ensanche la página.
        for selector, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css):
            if "overflow-x: auto" in body and "position:" not in body:
                errors.append(f"{hoja}: carrusel sin position (Issue #1022): {' '.join(selector.split())}")
            # Issue #1314: Safari toma la base 0 % de «flex: 1» como 0 px dentro de un <dialog> sin altura fija y la ventana no se ve.
            if re.search(r"\.(sheet|piece)-box\b", selector) and re.search(r"flex:\s*1\s*(;|$)", body):
                errors.append(f"{hoja}: ventana con base 0 %, usa flex: 1 1 auto (Issue #1314): {' '.join(selector.split())}")
    if errors:
        print("\n".join(f"- {error}" for error in errors))
        return 1
    print("Validated public storefront: Spanish content, local references and main links")
    return 0


if __name__ == "__main__":
    sys.exit(main())
