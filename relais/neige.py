#!/usr/bin/env python3
"""Relais neige pour la PWA « Météo croisée ».

Récupère :
  - pour les principales stations des Alpes du Nord, Alpes du Sud et Pyrénées (pages Skiinfo) :
    neige en bas et en haut des pistes, chutes récentes, remontées et pistes ouvertes,
    dates d'ouverture et de fermeture prévues, position et altitudes ;
  - pour les massifs de ces stations, le bulletin neige et avalanches de Météo-France (BRA) :
    hauteur de neige par altitude (nord / sud), limite de l'enneigement, neige fraîche,
    risque d'avalanche, qualité de la neige ;
puis écrit neige.json, que l'appli lit.

Les deux sources sont des pages ou interfaces internes (non documentées) : elles peuvent changer.
Uniquement la bibliothèque standard.
Usage : python3 neige.py [fichier_sortie]   (défaut : ../neige.json)
"""
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bulletins_marine import get_token, http  # noqa: E402

UA_WEB = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"

# (identifiant Skiinfo, nom affiché, n° de massif Météo-France)
STATIONS = {
    "alpes-nord": [
        ("chamonix", "Chamonix", 3), ("megeve", "Megève", 3), ("avoriaz", "Avoriaz", 1),
        ("la-clusaz", "La Clusaz", 2), ("flaine", "Flaine", 1), ("les-arcs-bourg-st-maurice", "Les Arcs", 6),
        ("la-plagne", "La Plagne", 10), ("tignes", "Tignes", 6), ("val-disere", "Val d'Isère", 6),
        ("courchevel", "Courchevel", 10), ("meribel", "Méribel", 10), ("val-thorens", "Val Thorens", 10),
        ("les-menuires", "Les Menuires", 10), ("valloire", "Valloire", 9), ("alpe-dhuez", "Alpe d'Huez", 12),
        ("les-2-alpes", "Les 2 Alpes", 15), ("chamrousse", "Chamrousse", 8), ("villard-de-lans", "Villard-de-Lans", 14),
    ],
    "alpes-sud": [
        ("serre-chevalier", "Serre Chevalier", 16), ("montgenevre", "Montgenèvre", 13), ("puy-saint-vincent", "Puy-Saint-Vincent", 16),
        ("vars", "Vars", 20), ("risoul", "Risoul", 20), ("les-orres", "Les Orres", 20),
        ("orcieres", "Orcières", 19), ("superdevoluy-la-joue-du-loup", "SuperDévoluy", 18), ("praloup", "Pra-Loup", 21),
        ("sauze-supersauze", "Le Sauze", 21), ("val-dallos-la-foux-le-seignus", "Val d'Allos", 22), ("auron", "Auron", 23),
        ("isola-2000", "Isola 2000", 23), ("valberg", "Valberg", 23), ("la-colmiane", "La Colmiane", 23),
        ("greolieres-audibergue", "Gréolières", 23),
    ],
    "pyrenees": [
        ("gourette", "Gourette", 65), ("la-pierre-st-martin", "La Pierre-Saint-Martin", 64), ("cauterets", "Cauterets", 66),
        ("luz-ardiden", "Luz Ardiden", 66), ("la-mongie-bareges", "Grand Tourmalet", 66), ("piau-engaly", "Piau-Engaly", 67),
        ("saint-lary-soulan", "Saint-Lary", 67), ("peyragudes", "Peyragudes", 67), ("luchon-superbagneres", "Superbagnères", 68),
        ("guzet", "Guzet", 69), ("ax-3-domaines", "Ax 3 Domaines", 70), ("les-angles", "Les Angles", 73),
        ("font-romeu-pyrenees-2000", "Font-Romeu", 74), ("porte-puymorens", "Porte-Puymorens", 73),
    ],
}
SKIINFO_REGION = {"alpes-nord": "alpes-du-nord", "alpes-sud": "alpes-du-sud", "pyrenees": "pyrenees"}


def web(url):
    status, _, body = http(url, {"User-Agent": UA_WEB, "Accept-Language": "fr-FR,fr"})
    return body.decode("utf-8", "replace")


def rsc_refs(html):
    """Données React (« self.__next_f.push ») d'une page Skiinfo → {référence: objet}, références résolues."""
    txt = "".join(json.loads('"' + c + '"') for c in re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)</script>', html, re.S))
    refs = {}
    for m in re.finditer(r"(?m)^([0-9a-f]+):(\{.*\}|\[.*\])$", txt):
        try:
            refs[m.group(1)] = json.loads(m.group(2))
        except ValueError:
            pass

    def res(v, depth=0):
        if depth > 12:
            return v
        if isinstance(v, str) and v.startswith("$") and v[1:] in refs:
            return res(refs[v[1:]], depth + 1)
        if isinstance(v, dict):
            return {k: res(x, depth + 1) for k, x in v.items()}
        if isinstance(v, list):
            return [res(x, depth + 1) for x in v]
        return v

    return [res(v) for v in refs.values()]


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def station(region, slug, name, massif):
    html = web(f"https://www.skiinfo.fr/{SKIINFO_REGION[region]}/{slug}/bulletin-neige")
    objs = rsc_refs(html)
    st = {"id": slug, "name": name, "massif": massif}
    for o in objs:
        if not isinstance(o, dict):
            continue
        if o.get("slug") == slug and "latitude" in o and "lat" not in st:
            st["lat"], st["lon"] = num(o.get("latitude")), num(o.get("longitude"))
        if {"summit", "base", "verticalDrop"} <= o.keys() and "top" not in st:
            st["base"], st["top"] = num(o.get("base")), num(o.get("summit"))
        if {"projectedOpening", "projectedClosing"} <= o.keys() and "open" not in st:
            st["open"], st["close"] = o.get("projectedOpening"), o.get("projectedClosing")
    # bloc « état » : l'objet qui porte snow + lifts + status (présent sur la page de la station)
    for o in objs:
        if isinstance(o, dict) and isinstance(o.get("status"), dict) and "openFlag" in o["status"] \
                and isinstance(o.get("snow"), dict) and isinstance(o.get("lifts"), dict):
            sn, li, ru, sa = o["snow"], o["lifts"], o.get("runs") or {}, o["status"]
            st["snow"] = {k: num(sn.get(k)) for k in ("base", "middle", "summit", "last24", "last48", "last72")}
            st["lifts"] = [num(li.get("open")), num(li.get("total"))]
            st["runs"] = [num(ru.get("open")), num(ru.get("total"))]
            st["flag"] = sa.get("openFlag")
            st["open"] = sa.get("openingDate") or st.get("open")
            st["close"] = sa.get("closingDate") or st.get("close")
            st["updated"] = o.get("updatedAt")
            break
    else:
        # repli : l'état figure en objets séparés (snow / lifts / status) sans parent commun
        for o in objs:
            if not isinstance(o, dict):
                continue
            if {"last24", "last48", "summit"} <= o.keys() and "snow" not in st:
                st["snow"] = {k: num(o.get(k)) for k in ("base", "middle", "summit", "last24", "last48", "last72")}
            elif set(o.keys()) == {"open", "total", "details"} and "lifts" not in st:
                st["lifts"] = [num(o.get("open")), num(o.get("total"))]
            elif {"openFlag", "openingDate"} <= o.keys() and "flag" not in st:
                st["flag"], st["open"], st["close"] = o.get("openFlag"), o.get("openingDate"), o.get("closingDate")
    return st


def bra(token, massif):
    status, _, body = http(
        f"https://rwg.meteofrance.com/internet2018client/2.0/report?domain={massif:02d}&report_type=Forecast&report_subtype=BRA&format=xml",
        {"Authorization": "Bearer " + token})
    if status == 204 or not body.strip():
        return None
    root = ET.fromstring(body)
    out = {"name": root.get("MASSIF"), "date": root.get("DATEBULLETIN"), "until": root.get("DATEVALIDITE")}
    r = root.find("CARTOUCHERISQUE/RISQUE")
    if r is not None:
        out["risk"] = {"max": r.get("RISQUEMAXI"), "j2": r.get("RISQUEMAXIJ2"), "txt": r.get("COMMENTAIRE")}
    en = root.find("ENNEIGEMENT")
    if en is not None:
        out["limS"], out["limN"] = en.get("LimiteSud"), en.get("LimiteNord")
        out["levels"] = [[int(n.get("ALTI")), int(n.get("N") or 0), int(n.get("S") or 0)] for n in en.findall("NIVEAU")]
    nf = root.find("NEIGEFRAICHE")
    if nf is not None:
        out["freshAlt"] = nf.get("ALTITUDESS")
        out["fresh"] = [[n.get("DATE", "")[:10], n.get("SS24Min"), n.get("SS24Max")] for n in nf.findall("NEIGE24H")]
    q = root.find("QUALITE/TEXTE")
    if q is not None and q.text:
        out["quality"] = q.text.strip()
    t = root.find("STABILITE/TITRE")
    if t is not None and t.text:
        out["title"] = t.text.strip()
    return out


def main():
    dest = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "neige.json")
    try:
        old = json.load(open(dest, encoding="utf-8"))
    except (OSError, ValueError):
        old = {}
    out = {"updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "regions": {}, "massifs": {}}
    oldst = {s["id"]: s for r in (old.get("regions") or {}).values() for s in r}
    for region, lst in STATIONS.items():
        out["regions"][region] = []
        for slug, name, massif in lst:
            try:
                st = station(region, slug, name, massif)
            except Exception as e:  # page indisponible : on garde l'ancienne valeur
                print("station", slug, e, file=sys.stderr)
                st = oldst.get(slug) or {"id": slug, "name": name, "massif": massif}
            out["regions"][region].append(st)
            time.sleep(0.5)
    token = get_token()
    for m in sorted({m for lst in STATIONS.values() for _, _, m in lst}):
        try:
            b = bra(token, m)
        except Exception as e:
            print("massif", m, e, file=sys.stderr)
            b = (old.get("massifs") or {}).get(str(m))
        if b:
            out["massifs"][str(m)] = b
        time.sleep(0.3)
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    n = sum(len(v) for v in out["regions"].values())
    print(f"{n} stations, {len(out['massifs'])} massifs → {dest}")


if __name__ == "__main__":
    main()
