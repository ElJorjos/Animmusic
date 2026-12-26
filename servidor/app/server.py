#!/usr/bin/env python3
"""animmusic — servidor de la app.

Solo usa la biblioteca estandar de Python. Hace cuatro cosas:
  1. Sirve la interfaz web (carpeta web/).
  2. Hace de intermediario con Navidrome (API Subsonic): cada usuario entra con su
     cuenta de Navidrome; la contrasena nunca se guarda, solo un token derivado.
  3. Conecta la cuenta de YouTube de cada usuario (OAuth oficial de Google para
     dispositivos) para buscar videos y agregarlos a sus playlists.
  4. Pide a ListenBrainz (gratis, sin clave) artistas similares y sus canciones mas escuchadas
     para las sugerencias; MusicBrainz sirve para identificar al artista.

Variables de entorno: ver animmusic.env.ejemplo
"""
import gzip
import hashlib
import http.server
import json
import os
import random
import re
import secrets
import socketserver
import threading
from concurrent.futures import ThreadPoolExecutor
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

PORT = int(os.environ.get("PORT", "8090"))
NAVIDROME = os.environ.get("NAVIDROME_URL", "http://navidrome:4533").rstrip("/")
DATA_DIR = os.environ.get("DATA_DIR", "/data")
WEB_DIR = os.environ.get("WEB_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "web"))
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
# Sugerencias: ListenBrainz y MusicBrainz no piden clave. El correo es opcional: MusicBrainz
# pide que quien lo consulta se identifique, y asi pueden avisar si algo anda mal.
CONTACT_EMAIL = os.environ.get("CONTACT_EMAIL", "").strip()
# Direcciones de los servicios externos (se pueden cambiar para pruebas)
GOOGLE_OAUTH = os.environ.get("GOOGLE_OAUTH_URL", "https://oauth2.googleapis.com").rstrip("/")
YOUTUBE_API = os.environ.get("YOUTUBE_API_URL", "https://www.googleapis.com/youtube/v3").rstrip("/")
LB_LABS = os.environ.get("LISTENBRAINZ_LABS_URL", "https://labs.api.listenbrainz.org").rstrip("/")
LB_API = os.environ.get("LISTENBRAINZ_API_URL", "https://api.listenbrainz.org/1").rstrip("/")
MB_API = os.environ.get("MUSICBRAINZ_URL", "https://musicbrainz.org/ws/2").rstrip("/")
DEEZER_API = os.environ.get("DEEZER_API_URL", "https://api.deezer.com").rstrip("/")
COVER_ART = os.environ.get("COVER_ART_URL", "https://coverartarchive.org").rstrip("/")
MB_MIN_INTERVAL = float(os.environ.get("MB_MIN_INTERVAL", "1.1"))  # MusicBrainz: 1 consulta por segundo
# ListenBrainz Labs no publica la lista de algoritmos validos; se prueban en orden hasta que uno responda.
LB_ALGORITHMS = [a for a in [os.environ.get("LISTENBRAINZ_ALGORITHM", "").strip(),
                             "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30",
                             "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30"] if a]
USER_AGENT = f"animmusic/1.0 ( {CONTACT_EMAIL or 'servidor personal'} )"

CLIENT_NAME = "animmusic"
YT_SCOPE = "https://www.googleapis.com/auth/youtube"
SESSION_DAYS = 90
LOCK = threading.RLock()


# ---------------------------------------------------------------- almacenamiento
class Store:
    """Diccionario guardado en un JSON dentro de DATA_DIR (escritura atomica)."""

    def __init__(self, name):
        self.path = os.path.join(DATA_DIR, name)
        try:
            with open(self.path, encoding="utf-8") as f:
                self.data = json.load(f)
        except (FileNotFoundError, json.JSONDecodeError):
            self.data = {}

    def save(self):
        with LOCK:
            tmp = self.path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.data, f, ensure_ascii=False)
            os.replace(tmp, self.path)


os.makedirs(DATA_DIR, exist_ok=True)
SESSIONS = Store("sesiones.json")   # sid -> {user, token, salt, created}
USERS = Store("usuarios.json")      # usuario -> {yt_refresh, yt_channel, last_playlist}
CACHE = Store("cache.json")         # clave -> {t, v}
ACCESS_TOKENS = {}                  # usuario -> (token, vence)
DEVICE_FLOWS = {}                   # usuario -> {device_code, interval, expires}
PLAYLIST_VIDEOS = {}                # (usuario, playlist) -> (set(videoIds), t)


def cache_get(key, max_age):
    item = CACHE.data.get(key)
    if item and time.time() - item["t"] < max_age:
        return item["v"]
    return None


def cache_set(key, value):
    with LOCK:
        CACHE.data[key] = {"t": time.time(), "v": value}
        if len(CACHE.data) > 3000:  # limpia lo mas viejo
            for k, _ in sorted(CACHE.data.items(), key=lambda kv: kv[1]["t"])[:1000]:
                CACHE.data.pop(k, None)
        CACHE.save()


# ---------------------------------------------------------------- utilidades HTTP
class ApiError(Exception):
    def __init__(self, status, message, code="error"):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code


def http_json(url, data=None, headers=None, method=None, timeout=20):
    body = None
    headers = dict(headers or {})
    if data is not None:
        if headers.get("Content-Type") == "application/json":
            body = json.dumps(data).encode()
        else:
            body = urllib.parse.urlencode(data).encode()
            headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"error": raw.decode("utf-8", "replace")[:300]}
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ApiError(502, f"No se pudo conectar con {urllib.parse.urlparse(url).netloc}: {e}", "red")


def norm(s):
    """Texto comparable: sin tildes, minusculas, sin (parentesis) ni signos."""
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).casefold()
    s = re.sub(r"\(.*?\)|\[.*?\]", " ", s)
    s = re.sub(r"\b(feat|ft|featuring)\b.*", " ", s)
    s = re.sub(r"[^a-z0-9ñ]+", " ", s)
    return " ".join(s.split())


# ---------------------------------------------------------------- Navidrome
def subsonic_params(sess):
    return {"u": sess["user"], "t": sess["token"], "s": sess["salt"],
            "v": "1.16.1", "c": CLIENT_NAME, "f": "json"}


def subsonic(sess, method, **params):
    q = subsonic_params(sess)
    q.update({k: v for k, v in params.items() if v is not None})
    status, data = http_json(f"{NAVIDROME}/rest/{method}?{urllib.parse.urlencode(q, doseq=True)}")
    resp = data.get("subsonic-response", {})
    if resp.get("status") != "ok":
        err = resp.get("error", {})
        raise ApiError(401 if err.get("code") in (40, 41, 44) else 502,
                       err.get("message", "Navidrome respondió con un error"), "navidrome")
    return resp


def native_login(user, password):
    """Entra igual que la pagina de Navidrome, que ademas entrega un token para la API Subsonic."""
    status, d = http_json(f"{NAVIDROME}/auth/login", {"username": user, "password": password},
                          {"Content-Type": "application/json"})
    if status == 429:
        raise ApiError(429, "Demasiados intentos seguidos. Espera medio minuto y prueba otra vez", "intentos")
    if status != 200 or not d.get("subsonicToken"):
        print(f"Entrada de {user!r}: Navidrome también la rechazó (código {status})", flush=True)
        raise ApiError(401, "Usuario o contraseña incorrectos", "credenciales")
    sess = {"user": d.get("username") or user, "token": d["subsonicToken"], "salt": d["subsonicSalt"], "created": time.time()}
    subsonic(sess, "ping")
    return sess


def login(user, password):
    salt = secrets.token_hex(6)
    token = hashlib.md5((password + salt).encode()).hexdigest()
    sess = {"user": user, "token": token, "salt": salt, "created": time.time()}
    try:
        subsonic(sess, "ping")
    except ApiError as e:
        if e.status != 401:
            raise
        print(f"Entrada de {user!r}: la API Subsonic la rechazó ({e.message}); pruebo la entrada normal de Navidrome", flush=True)
        sess = native_login(user, password)
    sid = secrets.token_urlsafe(32)
    with LOCK:
        SESSIONS.data[sid] = sess
        SESSIONS.save()
    return sid


def in_library(sess, artist, title):
    """Busca una cancion en la biblioteca de Navidrome. Devuelve el objeto song o None."""
    key_t, key_a = norm(title), norm(artist)
    if not key_t:
        return None
    try:
        res = subsonic(sess, "search3", query=f"{title}", songCount=20, artistCount=0, albumCount=0)
    except ApiError:
        return None
    for song in res.get("searchResult3", {}).get("song", []) or []:
        st, sa = norm(song.get("title")), norm(song.get("artist"))
        if st == key_t and key_a and (key_a in sa or sa in key_a or key_a.split()[0] in sa.split()):
            return song
    return None


# ---------------------------------------------------------------- YouTube
def youtube_configured():
    return bool(GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)


def yt_access_token(user):
    tok = ACCESS_TOKENS.get(user)
    if tok and tok[1] > time.time() + 60:
        return tok[0]
    info = USERS.data.get(user, {})
    if not info.get("yt_refresh"):
        raise ApiError(409, "Conecta tu cuenta de YouTube en Ajustes", "youtube_desconectado")
    status, data = http_json(f"{GOOGLE_OAUTH}/token", {
        "client_id": GOOGLE_CLIENT_ID, "client_secret": GOOGLE_CLIENT_SECRET,
        "refresh_token": info["yt_refresh"], "grant_type": "refresh_token"})
    if status != 200 or "access_token" not in data:
        if data.get("error") == "invalid_grant":
            with LOCK:
                USERS.data[user].pop("yt_refresh", None)
                USERS.save()
            raise ApiError(409, "Google cerró el acceso a tu YouTube. Conéctalo otra vez en Ajustes",
                           "youtube_desconectado")
        raise ApiError(502, "Google no entregó un permiso para YouTube", "youtube")
    ACCESS_TOKENS[user] = (data["access_token"], time.time() + int(data.get("expires_in", 3600)))
    return data["access_token"]


def yt(user, path, params=None, body=None, method=None):
    headers = {"Authorization": f"Bearer {yt_access_token(user)}"}
    url = f"{YOUTUBE_API}/{path}?{urllib.parse.urlencode(params or {})}"
    if body is not None:
        headers["Content-Type"] = "application/json"
    status, data = http_json(url, body, headers, method)
    if status >= 400:
        reasons = [e.get("reason") for e in data.get("error", {}).get("errors", [])]
        if "quotaExceeded" in reasons:
            raise ApiError(429, "Se acabó el cupo diario de YouTube. Se renueva a las 2 o 3 de la madrugada, hora de Colombia",
                           "cupo")
        msg = data.get("error", {}).get("message", "YouTube respondió con un error")
        raise ApiError(502, f"YouTube: {msg}", "youtube")
    return data


def iso_duration(d):
    m = re.match(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", d or "")
    if not m:
        return 0
    days, h, mi, s = (int(x or 0) for x in m.groups())
    return days * 86400 + h * 3600 + mi * 60 + s


def yt_search(user, q, limit=15):
    key = f"yts:{norm(q)}:{limit}"
    hit = cache_get(key, 24 * 3600)
    if hit is not None:
        return hit
    data = yt(user, "search", {"part": "snippet", "type": "video", "q": q, "maxResults": limit,
                               "regionCode": "CO", "relevanceLanguage": "es", "safeSearch": "none"})
    ids = [it["id"]["videoId"] for it in data.get("items", []) if it.get("id", {}).get("videoId")]
    durations = {}
    if ids:  # 1 unidad: duraciones para distinguir canciones de videos largos
        det = yt(user, "videos", {"part": "contentDetails", "id": ",".join(ids)})
        durations = {v["id"]: iso_duration(v["contentDetails"]["duration"]) for v in det.get("items", [])}
    out = []
    for it in data.get("items", []):
        vid = it.get("id", {}).get("videoId")
        if not vid:
            continue
        sn = it["snippet"]
        thumbs = sn.get("thumbnails", {})
        thumb = (thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url", "")
        out.append({"id": vid, "title": unescape(sn.get("title", "")),
                    "channel": unescape(sn.get("channelTitle", "")),
                    "thumb": thumb, "duration": durations.get(vid, 0)})
    cache_set(key, out)
    return out


def unescape(s):
    import html
    return html.unescape(s)


def yt_playlists(user):
    out, token = [], None
    while True:
        params = {"part": "snippet,contentDetails", "mine": "true", "maxResults": 50}
        if token:
            params["pageToken"] = token
        data = yt(user, "playlists", params)
        for p in data.get("items", []):
            thumbs = p["snippet"].get("thumbnails", {})
            out.append({"id": p["id"], "title": p["snippet"]["title"],
                        "count": p.get("contentDetails", {}).get("itemCount", 0),
                        "thumb": (thumbs.get("medium") or thumbs.get("default") or {}).get("url", "")})
        token = data.get("nextPageToken")
        if not token or len(out) >= 200:
            return out


def yt_playlist_video_ids(user, playlist_id, fresh=False):
    key = (user, playlist_id)
    hit = PLAYLIST_VIDEOS.get(key)
    if hit and not fresh and time.time() - hit[1] < 600:
        return hit[0]
    ids, token, pages = set(), None, 0
    while pages < 40:  # hasta 2000 videos (1 unidad por pagina)
        params = {"part": "contentDetails", "playlistId": playlist_id, "maxResults": 50}
        if token:
            params["pageToken"] = token
        data = yt(user, "playlistItems", params)
        ids.update(i["contentDetails"]["videoId"] for i in data.get("items", []))
        token, pages = data.get("nextPageToken"), pages + 1
        if not token:
            break
    PLAYLIST_VIDEOS[key] = (ids, time.time())
    return ids


def yt_add(user, playlist_id, video_id):
    ids = yt_playlist_video_ids(user, playlist_id)
    if video_id in ids:
        return "ya_estaba"
    yt(user, "playlistItems", {"part": "snippet"}, {
        "snippet": {"playlistId": playlist_id, "resourceId": {"kind": "youtube#video", "videoId": video_id}}},
       method="POST")
    ids.add(video_id)
    with LOCK:
        USERS.data.setdefault(user, {})["last_playlist"] = playlist_id
        USERS.save()
    return "agregada"


# ---------------------------------------------------------------- ListenBrainz / MusicBrainz
MB_LOCK = threading.Lock()
MB_LAST = [0.0]


def mb_esperar():
    """MusicBrainz permite una consulta por segundo: las demas hacen fila."""
    with MB_LOCK:
        falta = MB_MIN_INTERVAL - (time.time() - MB_LAST[0])
        if falta > 0:
            time.sleep(falta)
        MB_LAST[0] = time.time()


def web_get(url, timeout=12):
    """GET a un servicio de sugerencias. Devuelve (estado, datos); solo falla si no hay red."""
    return http_json(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}, timeout=timeout)


def musicbrainz_artist(name):
    """Identificador (MBID) de un artista a partir de su nombre. '' si no se encuentra."""
    key_n = norm(name)
    if not key_n:
        return ""
    hit = cache_get("mba:" + key_n, 30 * 24 * 3600)
    if hit:
        return hit
    if cache_get("mbn:" + key_n, 2 * 24 * 3600) is not None:
        return ""
    mb_esperar()
    q = 'artist:"%s"' % name.replace('"', " ")
    status, data = web_get(f"{MB_API}/artist/?" + urllib.parse.urlencode({"query": q, "fmt": "json", "limit": 5}))
    if status != 200:
        raise ApiError(502, f"MusicBrainz no respondió bien (código {status})", "sugerencias")
    best = ""
    for a in data.get("artists", []) or []:
        score = int(a.get("score", 0) or 0)
        if score >= 85 and norm(a.get("name")) == key_n:
            best = a.get("id", "")
            break
    if not best:  # nombre parecido pero no igual: solo si MusicBrainz esta totalmente seguro
        arts = data.get("artists", []) or []
        if arts and int(arts[0].get("score", 0) or 0) == 100:
            best = arts[0].get("id", "")
    cache_set(("mba:" if best else "mbn:") + key_n, best or "-")
    return best


def lb_similar_artists(mbid):
    """Artistas parecidos segun lo que la gente escucha en la misma sesion. Mas parecido primero."""
    key = "lbs:" + mbid
    hit = cache_get(key, 7 * 24 * 3600)
    if hit is not None:
        return hit
    if cache_get("lbs0:" + mbid, 24 * 3600) is not None:
        return []
    out, error, respondio = [], None, False
    for algo in LB_ALGORITHMS:
        try:
            status, data = web_get(f"{LB_LABS}/similar-artists/json?" +
                                   urllib.parse.urlencode({"artist_mbids": mbid, "algorithm": algo}), timeout=20)
        except ApiError as e:
            error = e
            continue
        if status == 429 or status >= 500:  # servicio ocupado o caido: no es "sin resultados"
            error = ApiError(502, f"ListenBrainz no respondió bien (código {status})", "sugerencias")
            continue
        if status != 200 or not isinstance(data, list):
            continue  # algoritmo retirado o artista desconocido: se prueba el siguiente
        respondio = True
        out = [r for r in data if r.get("artist_mbid") and r.get("name") and r["artist_mbid"] != mbid]
        if out:
            break
    if not out and not respondio:
        if error:
            raise error  # no se guarda nada: se reintenta en la proxima consulta
        return []  # ningun algoritmo aceptado (quizas cambiaron): tampoco se guarda
    out.sort(key=lambda r: -float(r.get("score", 0) or 0))
    out = [{"mbid": r["artist_mbid"], "name": r["name"], "score": float(r.get("score", 0) or 0)} for r in out[:12]]
    if out:
        cache_set(key, out)
    else:
        cache_set("lbs0:" + mbid, True)  # sin resultados: se reintenta mañana, no en una semana
    return out


def lb_top_recordings(mbid):
    """Canciones mas escuchadas de un artista en ListenBrainz."""
    key = "lbt:" + mbid
    hit = cache_get(key, 7 * 24 * 3600)
    if hit is not None:
        return hit
    status, data = web_get(f"{LB_API}/popularity/top-recordings-for-artist/{urllib.parse.quote(mbid)}")
    if status == 404 or status == 204:
        data = []
    elif status != 200:
        raise ApiError(502, f"ListenBrainz no respondió bien (código {status})", "sugerencias")
    if isinstance(data, dict):
        data = data.get("payload", {}).get("recordings") or data.get("recordings") or []
    out = []
    for r in (data if isinstance(data, list) else [])[:10]:
        title = r.get("recording_name") or r.get("track_name") or ""
        if title:
            out.append({"title": title, "artist": r.get("artist_name", ""), "release": r.get("release_mbid", "")})
    cache_set(key, out)
    return out


def cover_url(release_mbid):
    return f"{COVER_ART}/release/{release_mbid}/front-250" if release_mbid else ""


SPLIT_RE = re.compile(r"\s*(?:,|&|\+|;|/|\bfeat\.?|\bft\.?|\bfeaturing\b|\bcon\b|\bwith\b|\band\b|\by\b|\bx\b|\bvs\.?)\s+|\s+(?:x|y)\s+", re.I)


def artist_candidates(name):
    """Nombres a probar para un artista: el texto completo y, si es una colaboracion, cada artista por separado."""
    name = (name or "").strip()
    if not name:
        return []
    out = [name]
    partes = [p.strip(" .-()[]") for p in SPLIT_RE.split(name) if p and p.strip(" .-()[]")]
    for p in partes:
        if norm(p) and norm(p) not in [norm(x) for x in out]:
            out.append(p)
    return out


def similar_tracks_lb(artist, title="", limit=25):
    """Canciones de artistas parecidos al que suena. Mezcla artistas: primero la mejor de cada uno."""
    cands = artist_candidates(artist)
    bases, error = [], None  # (mbid, nombre)
    for i, c in enumerate(cands):
        if i > 0 and bases and len(bases) >= 1 and bases[0][1] == cands[0]:
            break  # el nombre completo existe como artista: no hace falta separarlo
        if len(bases) >= 3:
            break
        try:
            mbid = musicbrainz_artist(c)
        except ApiError as e:
            error = e
            continue
        if mbid and mbid not in [b[0] for b in bases]:
            bases.append((mbid, c))
    if not bases:
        if error:
            raise error
        return []
    base_ids = {b[0] for b in bases}
    base_names = {norm(b[1]) for b in bases} | {norm(c) for c in cands}
    sims_by_id = {}
    for mbid, _ in bases:
        try:
            lista = lb_similar_artists(mbid)[:8]
        except ApiError as e:
            error = e
            continue
        top = max((x["score"] for x in lista), default=0) or 1.0
        for x in lista:
            if x["mbid"] in base_ids:
                continue
            sc = x["score"] / top
            if x["mbid"] not in sims_by_id or sc > sims_by_id[x["mbid"]]["score"]:
                sims_by_id[x["mbid"]] = {"mbid": x["mbid"], "name": x["name"], "score": sc}
    sims = sorted(sims_by_id.values(), key=lambda x: -x["score"])[:10 if len(bases) > 1 else 8]
    if not sims:
        if error:
            raise error
        return []

    def tops(s):
        try:
            return lb_top_recordings(s["mbid"])[:3]
        except ApiError:
            return []

    with ThreadPoolExecutor(max_workers=4) as ex:
        listas = list(ex.map(tops, sims))
    out = []
    for s, recs in zip(sims, listas):
        for rank, r in enumerate(recs):
            out.append((rank, -s["score"], {"artist": r["artist"] or s["name"], "title": r["title"],
                                            "match": round(s["score"], 3), "image": cover_url(r["release"])}))
    out.sort(key=lambda t: (t[0], t[1]))
    seen, uniq = set(), []
    for _, _, t in out:
        k = (norm(t["artist"]), norm(t["title"]))
        if k in seen or k[0] in base_names:
            continue
        seen.add(k)
        uniq.append(t)
    return uniq[:limit]


# ---------------------------------------------------------------- Deezer (respaldo)
def deezer_get(path, params=None):
    """GET a la API publica de Deezer (sin clave). Devuelve los datos o lanza ApiError."""
    url = f"{DEEZER_API}{path}" + ("?" + urllib.parse.urlencode(params) if params else "")
    status, data = web_get(url)
    if status != 200 or not isinstance(data, dict):
        raise ApiError(502, f"Deezer no respondió bien (código {status})", "sugerencias")
    if data.get("error"):  # Deezer responde 200 con un campo "error" (cupo, no encontrado...)
        err = data["error"] if isinstance(data["error"], dict) else {}
        if err.get("code") in (800, 404):
            return {"data": []}
        raise ApiError(502, "Deezer no respondió bien: " + str(err.get("message", "error")), "sugerencias")
    return data


def deezer_artist(name, exacto=False):
    """(id, nombre) del artista en Deezer a partir de su nombre. None si no se encuentra."""
    k = norm(name)
    if not k:
        return None
    hit = cache_get("dza:" + k, 30 * 24 * 3600)
    if hit:
        return tuple(hit)
    if cache_get("dzn:" + k, 2 * 24 * 3600) is not None:
        return None
    data = deezer_get("/search/artist", {"q": name, "limit": 5})
    arts = data.get("data", []) or []
    best = None
    for a in arts:
        if norm(a.get("name")) == k:
            best = a
            break
    if not best and arts and not exacto:
        n0 = norm(arts[0].get("name"))
        if n0 and (n0 in k or k in n0):
            best = arts[0]
    if best:
        res = [best["id"], best.get("name", name)]
        cache_set("dza:" + k, res)
        return tuple(res)
    cache_set("dzn:" + k, True)
    return None


def deezer_related(did):
    key = f"dzr:{did}"
    hit = cache_get(key, 7 * 24 * 3600)
    if hit is not None:
        return hit
    data = deezer_get(f"/artist/{did}/related", {"limit": 10})
    out = [{"id": a["id"], "name": a.get("name", "")} for a in data.get("data", []) or [] if a.get("id") and a.get("name")]
    if out:
        cache_set(key, out)
    return out


def deezer_top(did):
    key = f"dzt:{did}"
    hit = cache_get(key, 7 * 24 * 3600)
    if hit is not None:
        return hit
    data = deezer_get(f"/artist/{did}/top", {"limit": 5})
    out = []
    for t in data.get("data", []) or []:
        if t.get("title"):
            alb = t.get("album") or {}
            out.append({"title": t["title"], "artist": (t.get("artist") or {}).get("name", ""),
                        "image": alb.get("cover_medium") or alb.get("cover") or ""})
    if out:
        cache_set(key, out)
    return out


def similar_tracks_deezer(artist, title="", limit=25):
    """Canciones de artistas relacionados segun Deezer. Mismo formato que similar_tracks_lb."""
    cands = artist_candidates(artist)
    bases, error = [], None
    for i, c in enumerate(cands):
        if len(bases) >= 3 or (i > 0 and bases and norm(bases[0][1]) == norm(cands[0])):
            break
        try:
            a = deezer_artist(c, exacto=(i == 0))
        except ApiError as e:
            error = e
            continue
        if a and a[0] not in [b[0] for b in bases]:
            bases.append(a)
    if not bases:
        if error:
            raise error
        return []
    base_ids = {b[0] for b in bases}
    base_names = {norm(b[1]) for b in bases} | {norm(c) for c in cands}
    sims, vistos = [], set()
    listas_rel = []
    for did, _ in bases:
        try:
            listas_rel.append([r for r in deezer_related(did) if r["id"] not in base_ids])
        except ApiError as e:
            error = e
    for pos in range(10):  # intercala: el mas parecido de cada base primero
        for lista in listas_rel:
            if pos < len(lista) and lista[pos]["id"] not in vistos:
                vistos.add(lista[pos]["id"])
                sims.append((pos, lista[pos]))
    sims = sims[:10]
    if not sims:
        if error:
            raise error
        return []

    def tops(item):
        try:
            return deezer_top(item[1]["id"])[:3]
        except ApiError:
            return []

    with ThreadPoolExecutor(max_workers=4) as ex:
        tops_l = list(ex.map(tops, sims))
    out = []
    for (pos, s), recs in zip(sims, tops_l):
        match = round(max(0.1, 1.0 - pos * 0.08), 3)
        for rank, r in enumerate(recs):
            out.append((rank, -match, {"artist": r["artist"] or s["name"], "title": r["title"],
                                       "match": match, "image": r["image"]}))
    out.sort(key=lambda t: (t[0], t[1]))
    seen, uniq = set(), []
    for _, _, t in out:
        k = (norm(t["artist"]), norm(t["title"]))
        if k in seen or k[0] in base_names:
            continue
        seen.add(k)
        uniq.append(t)
    return uniq[:limit]


def similar_tracks(artist, title="", limit=25):
    """ListenBrainz primero; si no tiene nada (o falla), Deezer."""
    lb_error = None
    try:
        res = similar_tracks_lb(artist, title, limit)
        if res:
            return res
    except ApiError as e:
        lb_error = e
    try:
        return similar_tracks_deezer(artist, title, limit)
    except ApiError as e:
        raise lb_error or e


def mark_library(sess, items):
    for it in items:
        song = in_library(sess, it["artist"], it["title"])
        it["song"] = song
    return items


def discover(sess):
    """'Para ti': canciones parecidas a lo que mas escuchas y que aun no tienes."""
    key = f"descubre:{sess['user']}"
    hit = cache_get(key, 6 * 3600)
    if hit is not None:
        return hit
    seeds = []
    for kind in ("frequent", "recent"):
        try:
            albums = subsonic(sess, "getAlbumList2", type=kind, size=8).get("albumList2", {}).get("album", []) or []
        except ApiError:
            albums = []
        for al in albums[:5]:
            try:
                songs = subsonic(sess, "getAlbum", id=al["id"]).get("album", {}).get("song", []) or []
            except ApiError:
                continue
            if songs:
                s = max(songs, key=lambda x: x.get("playCount", 0))
                seeds.append((s.get("artist", ""), s.get("title", "")))
    try:
        starred = subsonic(sess, "getStarred2").get("starred2", {}).get("song", []) or []
        seeds += [(s.get("artist", ""), s.get("title", "")) for s in random.sample(starred, min(4, len(starred)))]
    except ApiError:
        pass
    seen_seed, pool, ultimo_error = set(), [], None
    for a, t in seeds:
        if not a or norm(a) in seen_seed:  # un artista basta: sus parecidos serian los mismos
            continue
        if len(seen_seed) >= 8:
            break
        seen_seed.add(norm(a))
        try:
            for s in similar_tracks(a, t, 15)[:10]:
                s["because"] = f"{a} — {t}"
                pool.append(s)
        except ApiError as e:
            ultimo_error = e
    if not pool and ultimo_error:
        raise ultimo_error
    seen, nuevas = set(), []
    for s in sorted(pool, key=lambda x: -x["match"]):
        k = (norm(s["artist"]), norm(s["title"]))
        if k in seen:
            continue
        seen.add(k)
        if in_library(sess, s["artist"], s["title"]) is None:
            nuevas.append(s)
        if len(nuevas) >= 24:
            break
    if not ultimo_error:  # si algun artista fallo, la lista esta incompleta: no se guarda
        cache_set(key, nuevas)
    return nuevas


# ---------------------------------------------------------------- servidor HTTP
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
        ".webmanifest": "application/manifest+json", ".json": "application/json", ".ico": "image/x-icon",
        ".woff2": "font/woff2"}
PASS_HEADERS = ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control",
                "Last-Modified", "ETag", "Content-Disposition", "Content-Encoding")


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "animmusic"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # registro corto, sin datos de sesion
        path = self.path.split("?")[0]
        if not path.startswith("/rest/stream") and not path.startswith("/rest/getCoverArt"):
            print(f"{self.command} {path} {args[1] if len(args) > 1 else ''}", flush=True)

    # --- respuestas
    def send_json(self, obj, status=200, cookies=()):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for c in cookies:
            self.send_header("Set-Cookie", c)
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, e):
        self.send_json({"error": e.message, "code": e.code}, e.status)

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n))
        except json.JSONDecodeError:
            raise ApiError(400, "Solicitud inválida")

    def session(self, required=True):
        cookie = self.headers.get("Cookie", "")
        m = re.search(r"(?:^|;\s*)sid=([A-Za-z0-9_\-]+)", cookie)
        sess = SESSIONS.data.get(m.group(1)) if m else None
        if sess and time.time() - sess.get("created", 0) > SESSION_DAYS * 86400:
            sess = None
        if not sess and required:
            raise ApiError(401, "Inicia sesión", "sin_sesion")
        if sess:
            sess = dict(sess, sid=m.group(1))
        return sess

    # --- metodos
    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_HEAD(self):
        self.route("HEAD")

    def route(self, method):
        url = urllib.parse.urlparse(self.path)
        path, query = url.path, urllib.parse.parse_qs(url.query)
        q = {k: v[-1] for k, v in query.items()}
        try:
            if path.startswith("/rest/"):
                return self.proxy_navidrome(path, query)
            if path.startswith("/api/"):
                return self.api(method, path[5:], q)
            return self.static(path)
        except ApiError as e:
            self.send_error_json(e)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # error inesperado: se registra y se responde claro
            import traceback
            traceback.print_exc()
            try:
                self.send_json({"error": f"Error interno: {e}", "code": "interno"}, 500)
            except Exception:
                pass

    def static(self, path):
        rel = os.path.normpath(urllib.parse.unquote(path)).lstrip("/\\")
        if rel in ("", "."):
            rel = "index.html"
        full = os.path.realpath(os.path.join(WEB_DIR, rel))
        if not full.startswith(os.path.realpath(WEB_DIR)) or not os.path.isfile(full):
            full = os.path.join(WEB_DIR, "index.html")  # SPA
        ext = os.path.splitext(full)[1]
        with open(full, "rb") as f:
            body = f.read()
        comprime = ext in (".html", ".js", ".css", ".svg") and "gzip" in self.headers.get("Accept-Encoding", "")
        if comprime:
            body = gzip.compress(body, 6)
        self.send_response(200)
        if comprime:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache" if ext in (".html", ".js", ".css", ".webmanifest") else "max-age=86400")
        if ext == ".html":
            self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def proxy_navidrome(self, path, query):
        sess = self.session()
        params = {k: v for k, v in query.items() if k not in ("u", "p", "t", "s", "v", "c")}
        for k, v in subsonic_params(sess).items():
            if k == "f" and "f" in params:
                continue  # respeta el formato que pida la interfaz
            params[k] = [v]
        method = path[len("/rest/"):]
        headers = {}
        if method.replace(".view", "") in ("stream", "download", "getCoverArt"):
            params.pop("f", None)
        elif "gzip" in self.headers.get("Accept-Encoding", ""):
            headers["Accept-Encoding"] = "gzip"
        url = f"{NAVIDROME}/rest/{method}?{urllib.parse.urlencode(params, doseq=True)}"
        if self.headers.get("Range"):
            headers["Range"] = self.headers["Range"]
        req = urllib.request.Request(url, headers=headers, method="HEAD" if self.command == "HEAD" else "GET")
        try:
            resp = urllib.request.urlopen(req, timeout=60)
        except urllib.error.HTTPError as e:
            resp = e
        except (urllib.error.URLError, OSError) as e:
            raise ApiError(502, f"No se pudo conectar con Navidrome: {e}", "red")
        with resp:
            self.send_response(resp.status if hasattr(resp, "status") else resp.code)
            for h in PASS_HEADERS:
                if resp.headers.get(h):
                    self.send_header(h, resp.headers[h])
            if not resp.headers.get("Content-Length"):
                self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            if self.command == "HEAD":
                return
            chunked = not resp.headers.get("Content-Length")
            while True:
                try:
                    chunk = resp.read1(64 * 1024)  # entrega lo que haya, sin esperar a llenar el bloque
                except Exception as e:
                    # la respuesta ya empezo: se corta la conexion para que el navegador sepa que esta incompleta
                    print(f"Se cortó {path}: {e}", flush=True)
                    self.close_connection = True
                    return
                if not chunk:
                    break
                if chunked:
                    self.wfile.write(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")
                else:
                    self.wfile.write(chunk)
            if chunked:
                self.wfile.write(b"0\r\n\r\n")

    # --- API propia
    def api(self, method, path, q):
        if path == "login" and method == "POST":
            b = self.body_json()
            user, pw = b.get("user") or "", b.get("password") or ""
            if not user.strip() or not pw:
                raise ApiError(400, "Escribe tu usuario y contraseña de Navidrome", "credenciales")
            sid = login(user, pw)
            cookie = f"sid={sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_DAYS * 86400}"
            if self.headers.get("X-Forwarded-Proto") == "https":
                cookie += "; Secure"
            return self.send_json({"ok": True, "user": SESSIONS.data[sid]["user"]}, cookies=[cookie])

        if path == "logout" and method == "POST":
            sess = self.session(required=False)
            if sess:
                with LOCK:
                    SESSIONS.data.pop(sess["sid"], None)
                    SESSIONS.save()
            return self.send_json({"ok": True}, cookies=["sid=; Path=/; Max-Age=0"])

        sess = self.session()
        user = sess["user"]
        info = USERS.data.get(user, {})

        if path == "velocidad":  # datos al azar para medir la conexion
            try:
                n = max(1, min(int(q.get("kb", 192)), 512)) * 1024
            except ValueError:
                raise ApiError(400, "Solicitud inválida")
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(n))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(os.urandom(n))
            return

        if path == "me":
            return self.send_json({
                "user": user,
                "youtube": {"configured": youtube_configured(), "connected": bool(info.get("yt_refresh")),
                            "channel": info.get("yt_channel", ""), "lastPlaylist": info.get("last_playlist", "")},
                "sugerencias": True})

        # ---- YouTube: conexion con el flujo de dispositivo de Google
        if path == "youtube/connect" and method == "POST":
            if not youtube_configured():
                raise ApiError(409, "Falta configurar la llave de Google en el servidor (ver la guía)", "youtube_sin_llave")
            status, data = http_json(f"{GOOGLE_OAUTH}/device/code", {"client_id": GOOGLE_CLIENT_ID, "scope": YT_SCOPE})
            if status != 200:
                raise ApiError(502, f"Google no inició la conexión: {data.get('error_description') or data.get('error')}", "youtube")
            DEVICE_FLOWS[user] = {"device_code": data["device_code"], "interval": int(data.get("interval", 5)),
                                  "expires": time.time() + int(data.get("expires_in", 1800))}
            return self.send_json({"code": data["user_code"],
                                   "url": data.get("verification_url") or data.get("verification_uri"),
                                   "interval": int(data.get("interval", 5)), "expiresIn": int(data.get("expires_in", 1800))})

        if path == "youtube/connect/poll" and method == "POST":
            flow = DEVICE_FLOWS.get(user)
            if not flow or time.time() > flow["expires"]:
                return self.send_json({"status": "vencido"})
            status, data = http_json(f"{GOOGLE_OAUTH}/token", {
                "client_id": GOOGLE_CLIENT_ID, "client_secret": GOOGLE_CLIENT_SECRET,
                "device_code": flow["device_code"], "grant_type": "urn:ietf:params:oauth:grant-type:device_code"})
            if status == 200 and data.get("access_token"):
                DEVICE_FLOWS.pop(user, None)
                ACCESS_TOKENS[user] = (data["access_token"], time.time() + int(data.get("expires_in", 3600)))
                with LOCK:
                    u = USERS.data.setdefault(user, {})
                    if data.get("refresh_token"):
                        u["yt_refresh"] = data["refresh_token"]
                    USERS.save()
                try:
                    ch = yt(user, "channels", {"part": "snippet", "mine": "true"}).get("items", [])
                    name = ch[0]["snippet"]["title"] if ch else ""
                except ApiError:
                    name = ""
                with LOCK:
                    USERS.data[user]["yt_channel"] = name
                    USERS.save()
                return self.send_json({"status": "conectado", "channel": name})
            err = data.get("error")
            if err in ("authorization_pending", "slow_down"):
                return self.send_json({"status": "pendiente"})
            DEVICE_FLOWS.pop(user, None)
            return self.send_json({"status": "rechazado" if err == "access_denied" else "vencido"})

        if path == "youtube/disconnect" and method == "POST":
            with LOCK:
                USERS.data.get(user, {}).pop("yt_refresh", None)
                USERS.data.get(user, {}).pop("yt_channel", None)
                USERS.save()
            ACCESS_TOKENS.pop(user, None)
            return self.send_json({"ok": True})

        if path == "youtube/search":
            qq = (q.get("q") or "").strip()
            if not qq:
                return self.send_json({"items": []})
            return self.send_json({"items": yt_search(user, qq, int(q.get("limit", 15)))})

        if path == "youtube/find":  # mejor video para "artista - titulo" (sugerencias)
            items = yt_search(user, f"{q.get('artist', '')} {q.get('title', '')}".strip(), 5)
            return self.send_json({"items": items})

        if path == "youtube/playlists":
            return self.send_json({"items": yt_playlists(user), "last": info.get("last_playlist", "")})

        if path == "youtube/add" and method == "POST":
            b = self.body_json()
            if not b.get("playlistId") or not b.get("videoId"):
                raise ApiError(400, "Falta la playlist o el video")
            return self.send_json({"status": yt_add(user, b["playlistId"], b["videoId"])})

        # ---- sugerencias
        if path == "similar":
            artist, title = q.get("artist", ""), q.get("title", "")
            if not artist:
                return self.send_json({"items": []})
            items = similar_tracks(artist, title) if title else []
            return self.send_json({"items": mark_library(sess, items[:20])})

        if path == "discover":
            return self.send_json({"items": discover(sess)})

        raise ApiError(404, "Ruta no encontrada", "404")


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    def handle_error(self, request, client_address):
        import sys
        if not isinstance(sys.exc_info()[1], ConnectionError):  # cerrar la app a mitad de una cancion es normal
            super().handle_error(request, client_address)

    request_queue_size = 128  # varias personas a la vez, con muchas portadas


if __name__ == "__main__":
    print(f"animmusic escuchando en el puerto {PORT} — Navidrome: {NAVIDROME} — "
          f"YouTube: {'listo' if youtube_configured() else 'sin llave'} — "
          "Sugerencias: ListenBrainz + Deezer", flush=True)
    Server(("0.0.0.0", PORT), Handler).serve_forever()
